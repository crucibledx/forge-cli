import {accessSync, constants, statSync} from 'node:fs'

import type {CommandOutcome} from '@domain/plugins'
import {COMMAND_OUTCOMES} from '@domain/plugins'

import {resolveExecutable} from '../fs/executable'

/** The Droid CLI version the activation commands were probed with (spec 0003 §11). */
export const DROID_MIN_VERSION = '1.27.0'
export const DROID_COMMAND_TIMEOUT_MS = 120_000

export type DroidResolution = {path: string} | {missing: true; shellScript?: string}

const needsShell = (path: string) => process.platform === 'win32' && /\.(cmd|bat)$/i.test(path)

const isExecutableFile = (path: string) => {
  try {
    accessSync(path, constants.X_OK)
    return statSync(path).isFile()
  } catch {
    return false
  }
}

/**
 * `droid` on PATH, else the one the activation record names while it is still an executable file: a scheduled run's
 * PATH often lacks the user's shell setup. A `.cmd` or `.bat` resolution counts as missing, since running it takes a
 * shell and forge spawns without one.
 */
export function resolveDroid(recorded?: string, which = resolveExecutable): DroidResolution {
  const found = which('droid') ?? (recorded && isExecutableFile(recorded) ? recorded : null)
  if (found === null) return {missing: true}
  if (needsShell(found)) return {missing: true, shellScript: found}
  return {path: found}
}

export interface DroidRun {
  outcome: Extract<CommandOutcome, 'succeeded' | 'failed' | 'timed-out'>
  exitCode: number | null
  stdout: string
  stderr: string
}

/** Reads a pipe to its end; `cancel` stops waiting for a pipe a descendant still holds open. */
function drain(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''
  const done = (async () => {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return text + decoder.decode()
      text += decoder.decode(chunk.value, {stream: true})
    }
  })()
  return {done, cancel: () => reader.cancel().catch(() => {})}
}

export interface WindowsProcess {
  pid: number
  parent: number
  /** Creation time, epoch milliseconds. */
  created: number
}

const WINDOWS_PROCESS_LISTING = [
  'powershell.exe',
  '-NoProfile',
  '-NonInteractive',
  '-Command',
  'Get-CimInstance Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.ParentProcessId) $($_.CreationDate.ToFileTimeUtc())" }',
]
const WINDOWS_LISTING_TIMEOUT_MS = 15_000

/**
 * Every process on a Windows machine, with its parent and creation time. Never rejects: a listing that cannot start
 * (no PowerShell on a scheduled run's PATH), fails or times out yields an empty list.
 */
export async function windowsProcesses(
  command: readonly string[] = WINDOWS_PROCESS_LISTING,
): Promise<WindowsProcess[]> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const listing = Bun.spawn([...command], {stdin: 'ignore', stdout: 'pipe', stderr: 'ignore'})
    timer = setTimeout(() => listing.kill(), WINDOWS_LISTING_TIMEOUT_MS)
    const text = await new Response(listing.stdout).text()
    return text.split(/\r?\n/).flatMap((line) => {
      const [pid, parent, fileTime] = line.trim().split(' ').map(Number)
      // FILETIME counts 100 ns intervals since 1601-01-01.
      return Number.isInteger(pid) && Number.isInteger(parent) && Number.isFinite(fileTime)
        ? [{pid, parent, created: fileTime / 10_000 - 11_644_473_600_000}]
        : []
    })
  } catch {
    return []
  } finally {
    clearTimeout(timer)
  }
}

/**
 * The processes descended from `roots` that started at or after `since`. Each root must be a process known to be
 * the run's own: a PID alone may have been reused by unrelated work since.
 */
export function windowsDescendants(
  processes: readonly WindowsProcess[],
  roots: readonly number[],
  since: number,
): WindowsProcess[] {
  const candidates = processes.filter((each) => each.created >= since)
  const parents = new Set(roots)
  const found = new Map<number, WindowsProcess>()
  for (let grew = true; grew;) {
    grew = false
    for (const each of candidates)
      if (!found.has(each.pid) && parents.has(each.parent)) {
        found.set(each.pid, each)
        parents.add(each.pid)
        grew = true
      }
  }
  return [...found.values()]
}

/**
 * The PIDs to kill at the deadline. Roots are only processes proven to be the run's: the leader while it still runs,
 * and each recorded process still running with its recorded creation time. A recorded PID that now belongs to another
 * process, and an exited leader's PID, are never followed, so a reused PID's children are never killed.
 */
export function windowsKillTargets(
  now: readonly WindowsProcess[],
  recorded: readonly WindowsProcess[],
  leader: {pid: number; running: boolean},
  since: number,
): number[] {
  const still = now.filter((each) => recorded.some((old) => old.pid === each.pid && old.created === each.created))
  const roots = [...(leader.running ? [leader.pid] : []), ...still.map((each) => each.pid)]
  return [...new Set([...roots, ...windowsDescendants(now, roots, since).map((each) => each.pid)])]
}

/**
 * Windows has no process groups, and `taskkill /T` walks the tree from a live process only. When the leader exits while
 * a descendant still holds its pipes, the leader's descendants are recorded right then, while the tree is most intact
 * (children created after the exit cannot be the leader's: its PID was reused). At the deadline `windowsKillTargets`
 * decides what `taskkill /F /T` ends; without a process listing that is the leader alone, while it runs. A descendant
 * whose parent exited before the leader did is out of reach.
 */
function windowsTree(proc: Bun.Subprocess, since: number, drained: Promise<unknown>) {
  let recorded: Promise<WindowsProcess[]> = Promise.resolve([])
  void proc.exited.then(async () => {
    const exitedAt = Date.now()
    const open = await Promise.race([drained.then(() => false), Bun.sleep(100).then(() => true)])
    if (open)
      recorded = windowsProcesses().then((list) =>
        windowsDescendants(
          list.filter((each) => !(each.parent === proc.pid && each.created > exitedAt)),
          [proc.pid],
          since,
        ),
      )
  })
  return async () => {
    const targets = windowsKillTargets(
      await windowsProcesses(),
      await recorded,
      {pid: proc.pid, running: proc.exitCode === null},
      since,
    )
    if (targets.length)
      Bun.spawnSync(['taskkill', '/F', '/T', ...targets.flatMap((pid) => ['/pid', String(pid)])], {
        stdout: 'ignore',
        stderr: 'ignore',
      })
  }
}

/**
 * Ends the command and everything it started. On POSIX it leads its own process group, so the group signal also
 * reaches a descendant whose parent already exited; on Windows `killWindowsTree` does the same from its records.
 */
async function killTree(proc: Bun.Subprocess, killWindowsTree?: () => Promise<void>): Promise<void> {
  try {
    if (process.platform !== 'win32') process.kill(-proc.pid, 'SIGKILL')
    else await killWindowsTree?.()
  } catch {
    // The group is already gone.
  }
  proc.kill('SIGKILL')
}

/**
 * Runs `droid` with an argument list, no shell and stdin closed. The deadline covers the whole run, output included:
 * a wrapper or helper that leaves a descendant holding an inherited pipe after the leader exits must not hang the
 * sync. Once `timeoutMs` passes, the process tree is killed and its pipes abandoned.
 */
export async function runDroid(path: string, args: readonly string[], timeoutMs: number): Promise<DroidRun> {
  const since = Date.now()
  const proc = Bun.spawn([path, ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: process.platform !== 'win32',
  })
  const stdout = drain(proc.stdout)
  const stderr = drain(proc.stderr)
  const killWindowsTree =
    process.platform === 'win32' ? windowsTree(proc, since, Promise.all([stdout.done, stderr.done])) : undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), timeoutMs)))
  const finished = Promise.all([proc.exited, stdout.done, stderr.done])
  const winner = await Promise.race([finished, expired])
  clearTimeout(timer)
  if (winner === 'timeout') {
    await killTree(proc, killWindowsTree)
    finished.catch(() => {})
    await Promise.all([stdout.cancel(), stderr.cancel()])
    return {outcome: COMMAND_OUTCOMES.TIMED_OUT, exitCode: null, stdout: '', stderr: ''}
  }
  const [exitCode, out, err] = winner
  return {
    outcome: exitCode === 0 ? COMMAND_OUTCOMES.SUCCEEDED : COMMAND_OUTCOMES.FAILED,
    exitCode,
    stdout: out,
    stderr: err,
  }
}

/** The first `x.y.z` in `droid --version` output, or null when there is none. */
export function parseDroidVersion(output: string): string | null {
  return /(\d+)\.(\d+)\.(\d+)/.exec(output)?.[0] ?? null
}

export function meetsDroidMinimum(version: string): boolean {
  const parts = (text: string) => text.split('.').map(Number)
  const [found, minimum] = [parts(version), parts(DROID_MIN_VERSION)]
  for (let i = 0; i < 3; i++) if (found[i] !== minimum[i]) return found[i] > minimum[i]
  return true
}
