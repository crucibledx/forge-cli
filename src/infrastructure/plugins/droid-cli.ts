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

/**
 * Ends the command and everything it started. On POSIX it leads its own process group, so the group signal also
 * reaches a descendant whose parent already exited; Windows has no groups, so `taskkill /T` ends the tree.
 */
function killTree(proc: Bun.Subprocess): void {
  try {
    if (process.platform !== 'win32') process.kill(-proc.pid, 'SIGKILL')
    else Bun.spawnSync(['taskkill', '/pid', String(proc.pid), '/T', '/F'], {stdout: 'ignore', stderr: 'ignore'})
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
  const proc = Bun.spawn([path, ...args], {
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    detached: process.platform !== 'win32',
  })
  const stdout = drain(proc.stdout)
  const stderr = drain(proc.stderr)
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'timeout'>((resolve) => (timer = setTimeout(() => resolve('timeout'), timeoutMs)))
  const finished = Promise.all([proc.exited, stdout.done, stderr.done])
  const winner = await Promise.race([finished, expired])
  clearTimeout(timer)
  if (winner === 'timeout') {
    killTree(proc)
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
