import {existsSync} from 'node:fs'
import {chmod, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {DROID_OUTPUT_LIMIT, meetsDroidMinimum, parseDroidVersion, resolveDroid, runDroid} from './droid-cli'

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
      // cmd exits: the Windows form of a wrapper that leaves a helper behind. It starts the child at once, before a
      // leader assigned to a job after it starts could join. The batch file keeps cmd's quoting out of the argument
      // list, where Bun would escape the inner quotes in a way cmd does not read.
      const leader = join(dir, 'leader.cmd')
      await writeFile(leader, `@start "" /b "${process.execPath}" "${child}"\r\n@echo started\r\n`)
      const cmd = process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe'
      const started = Date.now()
      const result = await runDroid(cmd, ['/d', '/c', leader], 4000)
      expect(result).toMatchObject({outcome: 'timed-out', exitCode: null})
      expect(Date.now() - started).toBeLessThan(10000)
      expect(existsSync(pidFile)).toBe(true)
      const childPid = Number(await readFile(pidFile, 'utf8'))
      try {
        expect(await waitGone(childPid)).toBe(true)
      } finally {
        if (alive(childPid)) process.kill(childPid)
      }
      // This test process joined the job as forge does, and the kill spares it: it is still here, and a later run
      // nests a new job and succeeds.
      expect(alive(process.pid)).toBe(true)
      expect(await runDroid(cmd, ['/d', '/c', 'echo again'], 10000)).toMatchObject({
        outcome: 'succeeded',
        stdout: expect.stringContaining('again'),
      })
    },
    40000,
  )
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

  it('keeps a bounded part of a long output while reading it to the end', async () => {
    const droid = await script(getDir(), `yes forge | head -c ${4 * DROID_OUTPUT_LIMIT}; echo done >&2`)
    const result = await runDroid(droid, [], 10000)
    expect(result).toMatchObject({outcome: 'succeeded', exitCode: 0, stderr: 'done\n'})
    expect(result.stdout).toBe('forge\n'.repeat(DROID_OUTPUT_LIMIT).slice(0, DROID_OUTPUT_LIMIT))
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
    // The deadline leaves the script time to record the child's PID on a loaded machine.
    expect(await runDroid(droid, [], 2000)).toMatchObject({outcome: 'timed-out', exitCode: null})
    expect(Date.now() - started).toBeLessThan(5000)
    expect(await waitGone(Number(await readFile(pidFile, 'utf8')))).toBe(true)
  })

  it('kills the descendants of a command that outlives its timeout, not only the leader', async () => {
    const dir = getDir()
    const pidFile = join(dir, 'child.pid')
    const droid = await script(dir, `sleep 30 & echo $! > "${pidFile}"; wait`)
    expect(await runDroid(droid, [], 2000)).toMatchObject({outcome: 'timed-out'})
    expect(await waitGone(Number(await readFile(pidFile, 'utf8')))).toBe(true)
  })
})
