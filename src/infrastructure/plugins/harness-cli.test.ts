import {chmod, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {CODEX_MIN_VERSION, meetsCodexMinimum, parseCodexVersion, resolveCodex} from './codex-cli'
import {resolveHarnessCli, runHarnessCli} from './harness-cli'

const getDir = useTmpDir('harness-cli')
const posix = process.platform !== 'win32'

const script = async (dir: string, name: string, body: string) => {
  const path = join(dir, name)
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
  return path
}

describe('0008 AC-13 finding codex', () => {
  it('prefers codex on PATH, falls back to the recorded executable and treats neither as missing', async () => {
    const asked: string[] = []
    const which = (name: string) => (asked.push(name), '/usr/local/bin/codex')
    expect(resolveCodex('/recorded/codex', which)).toEqual({path: '/usr/local/bin/codex'})
    expect(asked).toEqual(['codex'])
    expect(resolveCodex('/no/such/codex', () => null)).toEqual({missing: true})
    expect(resolveCodex(undefined, () => null)).toEqual({missing: true})
    if (posix) {
      const recorded = await script(getDir(), 'codex', 'exit 0')
      expect(resolveCodex(recorded, () => null)).toEqual({path: recorded})
      await chmod(recorded, 0o644)
      expect(resolveCodex(recorded, () => null)).toEqual({missing: true})
    }
  })

  it.skipIf(posix)('treats npm codex.cmd or a .bat on Windows as missing, naming the path', () => {
    for (const found of ['C:\\npm\\codex.cmd', 'C:\\tools\\codex.BAT'])
      expect(resolveHarnessCli('codex', undefined, () => found)).toEqual({missing: true, shellScript: found})
    expect(resolveHarnessCli('codex', undefined, () => 'C:\\tools\\codex.exe')).toEqual({path: 'C:\\tools\\codex.exe'})
  })

  it('reads codex-cli <semver> and compares it with the probed minimum', () => {
    expect(parseCodexVersion('codex-cli 0.179.0\n')).toBe('0.179.0')
    expect(parseCodexVersion('codex-cli 0.180.1-alpha.2')).toBe('0.180.1')
    expect(['garbage', 'codex 0.179.0', 'codex-cli v0.179.0', 'codex-cli 0.179', ''].map(parseCodexVersion)).toEqual([
      null,
      null,
      null,
      null,
      null,
    ])
    expect(CODEX_MIN_VERSION).toBe('0.179.0')
    expect(['0.179.0', '0.179.1', '0.200.0', '1.0.0'].every(meetsCodexMinimum)).toBe(true)
    expect(['0.178.9', '0.99.999', '0.0.1'].some(meetsCodexMinimum)).toBe(false)
  })
})

describe('0008 AC-13 running a harness CLI', () => {
  it.skipIf(!posix)('passes an argument list without a shell, closes stdin and passes the environment', async () => {
    const fake = await script(
      getDir(),
      'codex',
      [
        'printf "argc=%s\\n" "$#"',
        'for arg in "$@"; do printf "arg=%s\\n" "$arg"; done',
        'if read -r line; then echo "stdin=$line"; else echo "stdin=closed"; fi',
        'echo "env=$FORGE_TEST_HARNESS_ENV"',
        'echo oops >&2',
        'exit 3',
      ].join('\n'),
    )
    process.env.FORGE_TEST_HARNESS_ENV = 'from-forge'
    try {
      const run = await runHarnessCli(fake, ['plugin', 'add', 'a b@crucible-forge-user', '$(echo x); true'], 10_000)
      expect(run).toEqual({
        outcome: 'failed',
        exitCode: 3,
        stdout:
          'argc=4\narg=plugin\narg=add\narg=a b@crucible-forge-user\narg=$(echo x); true\nstdin=closed\nenv=from-forge\n',
        stderr: 'oops\n',
      })
    } finally {
      delete process.env.FORGE_TEST_HARNESS_ENV
    }
  })

  it.skipIf(!posix)('reports a run past its deadline as timed out', async () => {
    const fake = await script(getDir(), 'codex', 'sleep 30')
    expect(await runHarnessCli(fake, [], 200)).toEqual({outcome: 'timed-out', exitCode: null, stdout: '', stderr: ''})
  })
})
