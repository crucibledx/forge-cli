import {existsSync} from 'node:fs'
import {chmod, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {
  meetsDroidMinimum,
  parseDroidVersion,
  resolveDroid,
  runDroid,
  windowsDescendants,
  windowsKillTargets,
  windowsProcesses,
} from './droid-cli'

const getDir = useTmpDir('droid-cli')
const posix = process.platform !== 'win32'

const script = async (dir: string, body: string) => {
  const path = join(dir, 'droid')
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
  return path
}

describe('0003 AC-32 finding droid', () => {
  it('prefers droid on PATH, falls back to the recorded executable and treats neither as missing', async () => {
    expect(resolveDroid('/recorded/droid', () => '/usr/bin/droid')).toEqual({path: '/usr/bin/droid'})
    expect(resolveDroid('/no/such/droid', () => null)).toEqual({missing: true})
    expect(resolveDroid(undefined, () => null)).toEqual({missing: true})
    if (posix) {
      const recorded = await script(getDir(), 'exit 0')
      expect(resolveDroid(recorded, () => null)).toEqual({path: recorded})
      await chmod(recorded, 0o644)
      expect(resolveDroid(recorded, () => null)).toEqual({missing: true})
    }
  })

  it.skipIf(posix)('treats a .cmd resolution on Windows as missing, naming the path', () => {
    expect(resolveDroid(undefined, () => 'C:\\tools\\droid.cmd')).toEqual({
      missing: true,
      shellScript: 'C:\\tools\\droid.cmd',
    })
  })

  it('reads the version from droid --version output and compares it with 1.27.0', () => {
    expect(parseDroidVersion('droid 1.27.3\n')).toBe('1.27.3')
    expect(parseDroidVersion('unknown')).toBeNull()
    expect(['1.27.0', '1.27.1', '1.30.0', '2.0.0'].every(meetsDroidMinimum)).toBe(true)
    expect(['1.26.9', '1.20.0', '0.99.99'].some(meetsDroidMinimum)).toBe(false)
  })
})

// A process that is gone answers signal 0 with an error.
const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const waitGone = async (pid: number) => {
  for (let i = 0; i < 250 && alive(pid); i++) await Bun.sleep(20)
  return !alive(pid)
}

// Native lanes run this file (spec 0001 AC-26 pipe smoke): Windows has no process groups to fall back on.
describe('0003 AC-32 droid process tree on Windows (AC-26)', () => {
  it.skipIf(posix)(
    'times out when the leader exits first but a child started with start /b holds the output pipe, and kills the child',
    async () => {
      const dir = getDir()
      const pidFile = join(dir, 'child.pid')
      const child = join(dir, 'child.ts')
      await writeFile(
        child,
        `await Bun.write(${JSON.stringify(pidFile)}, String(process.pid))\nawait Bun.sleep(30000)\n`,
      )
      // cmd's `start /b` creates the child with handle inheritance, so the child keeps the leader's stdout open after
      // cmd exits: the Windows form of a wrapper that leaves a helper behind.
      const cmd = process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe'
      const started = Date.now()
      const result = await runDroid(
        cmd,
        ['/d', '/s', '/c', `start /b ${process.execPath} ${child} & echo started`],
        4000,
      )
      expect(result).toMatchObject({outcome: 'timed-out', exitCode: null})
      // The listing runs through PowerShell before the kill, which takes a few seconds on hosted runners.
      expect(Date.now() - started).toBeLessThan(25000)
      expect(existsSync(pidFile)).toBe(true)
      expect(await waitGone(Number(await readFile(pidFile, 'utf8')))).toBe(true)
    },
    40000,
  )

  it('returns an empty process list when the listing cannot start or prints nothing usable', async () => {
    expect(await windowsProcesses(['forge-test-no-such-listing-command'])).toEqual([])
    expect(await windowsProcesses([process.execPath, '-e', 'console.log("not a listing")'])).toEqual([])
    expect(await windowsProcesses([process.execPath, '-e', 'console.log("7 4 133000000000000000")'])).toEqual([
      {pid: 7, parent: 4, created: 133000000000000000 / 10_000 - 11_644_473_600_000},
    ])
  })

  it('finds descendants of the given roots, skipping processes older than the run', () => {
    const since = 1_000
    const processes = [
      {pid: 10, parent: 1, created: 1_001}, // child of root 1
      {pid: 11, parent: 10, created: 1_002}, // grandchild
      {pid: 12, parent: 1, created: 999}, // older process whose parent PID 1 was reused
      {pid: 13, parent: 12, created: 1_003}, // child of that older process
      {pid: 14, parent: 2, created: 1_004}, // unrelated
    ]
    expect(windowsDescendants(processes, [1], since).map(({pid}) => pid)).toEqual([10, 11])
    expect(windowsDescendants(processes, [3], since)).toEqual([])
  })

  it('follows only the running leader and recorded processes that still have their creation time', () => {
    const since = 1_000
    const recorded = [
      {pid: 20, parent: 1, created: 1_001}, // still running
      {pid: 30, parent: 1, created: 1_002}, // exited; PID 30 now belongs to unrelated work
    ]
    const now = [
      {pid: 20, parent: 1, created: 1_001},
      {pid: 21, parent: 20, created: 1_010}, // started by 20 after the recording
      {pid: 30, parent: 5, created: 1_500}, // the reused PID
      {pid: 31, parent: 30, created: 1_501}, // its child
      {pid: 40, parent: 1, created: 1_600}, // child of whatever now has the exited leader's PID 1
    ]
    expect(windowsKillTargets(now, recorded, {pid: 1, running: false}, since).sort()).toEqual([20, 21])
    // A running leader is a root of its own, and its direct children count.
    expect(windowsKillTargets(now, recorded, {pid: 1, running: true}, since).sort()).toEqual([1, 20, 21, 40])
    // Without a listing only a running leader is left, for taskkill /T to walk.
    expect(windowsKillTargets([], recorded, {pid: 1, running: true}, since)).toEqual([1])
    expect(windowsKillTargets([], recorded, {pid: 1, running: false}, since)).toEqual([])
  })
})

describe.skipIf(!posix)('0003 AC-30 AC-32 running droid', () => {
  it('passes an argument list without a shell and closes stdin', async () => {
    const droid = await script(
      getDir(),
      'for arg in "$@"; do printf "[%s]" "$arg"; done; if read -r line; then echo " stdin-open"; else echo " stdin-closed"; fi',
    )
    const result = await runDroid(droid, ['plugin', 'install', 'a b; echo injected'], 5000)
    expect(result).toMatchObject({outcome: 'succeeded', exitCode: 0})
    expect(result.stdout).toBe('[plugin][install][a b; echo injected] stdin-closed\n')
  })

  it('reports a non-zero exit with its code and stderr', async () => {
    const droid = await script(getDir(), 'echo "Add the marketplace first" >&2; echo more >&2; exit 3')
    expect(await runDroid(droid, ['plugin', 'install', 'x'], 5000)).toMatchObject({
      outcome: 'failed',
      exitCode: 3,
      stderr: 'Add the marketplace first\nmore\n',
    })
  })

  it('kills a command that outlives its timeout', async () => {
    const droid = await script(getDir(), 'exec sleep 30')
    const started = Date.now()
    expect(await runDroid(droid, [], 300)).toMatchObject({outcome: 'timed-out', exitCode: null})
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('times out when the leader exits first but a descendant holds its output pipe, and kills the descendant', async () => {
    const dir = getDir()
    const pidFile = join(dir, 'child.pid')
    const droid = await script(dir, `sleep 30 & echo $! > "${pidFile}"; echo started; exit 0`)
    const started = Date.now()
    expect(await runDroid(droid, [], 500)).toMatchObject({outcome: 'timed-out', exitCode: null})
    expect(Date.now() - started).toBeLessThan(5000)
    expect(await waitGone(Number(await readFile(pidFile, 'utf8')))).toBe(true)
  })

  it('kills the descendants of a command that outlives its timeout, not only the leader', async () => {
    const dir = getDir()
    const pidFile = join(dir, 'child.pid')
    const droid = await script(dir, `sleep 30 & echo $! > "${pidFile}"; wait`)
    expect(await runDroid(droid, [], 500)).toMatchObject({outcome: 'timed-out'})
    expect(await waitGone(Number(await readFile(pidFile, 'utf8')))).toBe(true)
  })
})
