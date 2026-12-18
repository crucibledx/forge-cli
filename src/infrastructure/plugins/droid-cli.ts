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

/** What a run keeps of each stream: enough for the version probe and the first stderr line of a failure. */
export const DROID_OUTPUT_LIMIT = 64 * 1024

/**
 * Reads a pipe to its end, keeping at most `DROID_OUTPUT_LIMIT` characters and discarding the rest unread, so a chatty
 * command neither blocks on a full pipe nor grows forge's memory. `cancel` stops waiting for a pipe a descendant still
 * holds open.
 */
function drain(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''
  const done = (async () => {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) return (text + decoder.decode()).slice(0, DROID_OUTPUT_LIMIT)
      if (text.length < DROID_OUTPUT_LIMIT) text += decoder.decode(chunk.value, {stream: true})
    }
  })()
  return {done, cancel: () => reader.cancel().catch(() => {})}
}

const PROCESS_TERMINATE = 0x0001
const PROCESS_SET_QUOTA = 0x0100
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
const JOB_OBJECT_BASIC_PROCESS_ID_LIST = 3
const JOB_PID_CAPACITY = 1024

interface WindowsJob {
  /** Puts a running process in the job; false when Windows refuses or the process is gone. */
  assign(pid: number): boolean
  /** Ends every process in the job except forge itself; a member's PID cannot be reused while it is listed. */
  terminateOthers(): Promise<void>
  close(): void
}

async function kernel32() {
  const {dlopen} = await import('bun:ffi')
  return dlopen('kernel32.dll', {
    CreateJobObjectW: {args: ['ptr', 'ptr'], returns: 'ptr'},
    AssignProcessToJobObject: {args: ['ptr', 'ptr'], returns: 'bool'},
    QueryInformationJobObject: {args: ['ptr', 'i32', 'ptr', 'u32', 'ptr'], returns: 'bool'},
    IsProcessInJob: {args: ['ptr', 'ptr', 'ptr'], returns: 'bool'},
    OpenProcess: {args: ['u32', 'bool', 'u32'], returns: 'ptr'},
    TerminateProcess: {args: ['ptr', 'u32'], returns: 'bool'},
    CloseHandle: {args: ['ptr'], returns: 'bool'},
  }).symbols
}
let bindings: ReturnType<typeof kernel32> | undefined

/**
 * An unnamed job object for one run, or null when kernel32 cannot be reached. Every process a job member starts joins
 * the job too, so ending its members reaches a descendant whose parent already exited: Windows has no process groups,
 * and `taskkill /T` walks the tree from a live process only.
 */
async function openWindowsJob(): Promise<WindowsJob | null> {
  try {
    const native = await (bindings ??= kernel32())
    const handle = native.CreateJobObjectW(null, null)
    if (!handle) return null
    const members = () => {
      // JOBOBJECT_BASIC_PROCESS_ID_LIST: two DWORD counts, then ULONG_PTR process ids from offset 8.
      const list = new BigUint64Array(1 + JOB_PID_CAPACITY)
      native.QueryInformationJobObject(handle, JOB_OBJECT_BASIC_PROCESS_ID_LIST, list, list.byteLength, null)
      const listed = Math.min(new Uint32Array(list.buffer)[1], JOB_PID_CAPACITY)
      return [...list.subarray(1, 1 + listed)].map(Number)
    }
    return {
      assign(pid) {
        const target = native.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, false, pid)
        if (!target) return false
        try {
          return native.AssignProcessToJobObject(handle, target)
        } finally {
          native.CloseHandle(target)
        }
      },
      async terminateOthers() {
        // A member can start another process while the others are ending; a member that is still exiting stays
        // listed for a moment.
        for (let round = 0; round < 50; round++) {
          const others = members().filter((pid) => pid !== process.pid)
          if (!others.length) return
          for (const pid of others) {
            const target = native.OpenProcess(PROCESS_TERMINATE | PROCESS_QUERY_LIMITED_INFORMATION, false, pid)
            if (!target) continue
            try {
              const inJob = new Int32Array(1)
              if (native.IsProcessInJob(target, handle, inJob) && inJob[0]) native.TerminateProcess(target, 1)
            } finally {
              native.CloseHandle(target)
            }
          }
          await Bun.sleep(10)
        }
      },
      close: () => void native.CloseHandle(handle),
    }
  } catch {
    return null
  }
}

/**
 * Ends the command and everything it started. On POSIX it leads its own process group, so the group signal also
 * reaches a descendant whose parent already exited; on Windows its job does the same. Without a job, `taskkill /T`
 * ends the leader's tree while the leader still runs.
 */
async function killTree(proc: Bun.Subprocess, job: WindowsJob | null): Promise<void> {
  try {
    if (process.platform !== 'win32') process.kill(-proc.pid, 'SIGKILL')
    else if (job) await job.terminateOthers()
    else if (proc.exitCode === null)
      Bun.spawnSync(['taskkill', '/F', '/T', '/pid', String(proc.pid)], {stdout: 'ignore', stderr: 'ignore'})
  } catch {
    // The group is already gone.
  }
  proc.kill('SIGKILL')
}

function spawnContained(path: string, args: readonly string[], job: WindowsJob | null) {
  const born = job?.assign(process.pid) ?? false
  const proc = Bun.spawn([path, ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: process.platform !== 'win32',
  })
  return {proc, contained: born || job?.assign(proc.pid) ? job : null}
}

/**
 * Runs `droid` with an argument list, no shell and stdin closed. The deadline covers the whole run, output included:
 * a wrapper or helper that leaves a descendant holding an inherited pipe after the leader exits must not hang the
 * sync. Once `timeoutMs` passes, the process tree is killed and its pipes abandoned.
 *
 * On Windows, Bun cannot start a process suspended, so there are three paths, best first:
 * - Forge joins the run's job before spawning, so the leader and everything it starts are born inside it; the kill
 *   ends every member but forge. This covers a helper started at once by a leader that exits at once. Membership is
 *   permanent and harmless, since the job sets no limits: each later run nests its own job inside.
 * - When Windows refuses that (an enclosing job that forbids nesting), the leader joins just after it starts. A helper
 *   it started before that moment is outside the job and survives the kill.
 * - Without a job (kernel32 unreachable), `taskkill /T` ends the tree while the leader still runs; once the leader has
 *   exited, its tree survives.
 */
export async function runDroid(path: string, args: readonly string[], timeoutMs: number): Promise<DroidRun> {
  const job = process.platform === 'win32' ? await openWindowsJob() : null
  const {proc, contained} = spawnContained(path, args, job)
  try {
    const stdout = drain(proc.stdout)
    const stderr = drain(proc.stderr)
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), timeoutMs)))
    const finished = Promise.all([proc.exited, stdout.done, stderr.done])
    const winner = await Promise.race([finished, expired])
    clearTimeout(timer)
    if (winner === 'timeout') {
      await killTree(proc, contained)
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
  } finally {
    job?.close()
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
