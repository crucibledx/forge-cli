import {chmod, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {meetsDroidMinimum, parseDroidVersion, resolveDroid, runDroid, windowsDescendants} from './droid-cli'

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
describe('0003 AC-32 droid process tree on every platform (AC-26)', () => {
  it('times out when the leader exits first but its child holds the output pipe, and kills the child', async () => {
    const pidFile = join(getDir(), 'child.pid')
    // Bun itself stands in for droid: Windows needs an executable, not a script.
    const leader = [
      `const child = Bun.spawn([process.execPath, '-e', 'await Bun.sleep(30000)'], {stdin: 'ignore', stdout: 'inherit', stderr: 'inherit'})`,
      `await Bun.write(${JSON.stringify(pidFile)}, String(child.pid))`,
      "console.log('started')",
      'process.exit(0)',
    ].join('\n')
    const started = Date.now()
    expect(await runDroid(process.execPath, ['-e', leader], 1500)).toMatchObject({outcome: 'timed-out', exitCode: null})
    // Windows lists processes through PowerShell before killing, which takes a few seconds on hosted runners.
    expect(Date.now() - started).toBeLessThan(posix ? 5000 : 25000)
    expect(await waitGone(Number(await readFile(pidFile, 'utf8')))).toBe(true)
  })

  it('finds descendants of an exited leader on Windows, skipping processes older than the run', () => {
    const since = 1_000
    const processes = [
      {pid: 10, parent: 1, created: 1_001}, // child of the exited leader 1
      {pid: 11, parent: 10, created: 1_002}, // grandchild
      {pid: 12, parent: 1, created: 999}, // older process whose parent PID 1 was reused
      {pid: 13, parent: 12, created: 1_003}, // child of that older process
      {pid: 14, parent: 2, created: 1_004}, // unrelated
      {pid: 15, parent: 20, created: 1_005}, // child of a recorded process 20 that has exited since
    ]
    expect(windowsDescendants(processes, [1], since).map(({pid}) => pid)).toEqual([10, 11])
    expect(windowsDescendants(processes, [1, 20], since).map(({pid}) => pid)).toEqual([10, 11, 15])
    expect(windowsDescendants(processes, [3], since)).toEqual([])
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
