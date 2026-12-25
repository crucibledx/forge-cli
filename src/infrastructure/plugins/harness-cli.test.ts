import {chmod, mkdir, rm, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it, spyOn} from 'bun:test'

import {CODEX_MIN_VERSION, meetsCodexMinimum, parseCodexVersion, resolveCodex} from './codex-cli'
import {resolveDroid} from './droid-cli'
import {resolveHarnessCli, runHarnessCli} from './harness-cli'

const getDir = useTmpDir('harness-cli')
const posix = process.platform !== 'win32'

const script = async (dir: string, name: string, body: string) => {
  const path = join(dir, name)
  await writeFile(path, `#!/bin/sh\n${body}\n`)
  await chmod(path, 0o755)
  return path
}

const file = async (dir: string, name: string, body: string) => {
  await mkdir(dir, {recursive: true})
  const path = join(dir, name)
  await writeFile(path, body)
  await chmod(path, 0o755)
  return path
}

/** The `codex.cmd` npm's cmd-shim writes, with `dp0` as the folder prefix (`%dp0%` today, `%~dp0` in older npm). */
const npmShim = (dp0: string, entry = 'node_modules\\@openai\\codex\\bin\\codex.js') =>
  [
    '@ECHO off',
    'GOTO start',
    ':find_dp0',
    'SET dp0=%~dp0',
    'EXIT /b',
    ':start',
    'SETLOCAL',
    'CALL :find_dp0',
    '',
    `IF EXIST "${dp0}\\node.exe" (`,
    `  SET "_prog=${dp0}\\node.exe"`,
    ') ELSE (',
    '  SET "_prog=node"',
    '  SET PATHEXT=%PATHEXT:;.JS;=;%',
    ')',
    '',
    `endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "${dp0}\\${entry}" %*`,
    '',
  ].join('\r\n')

const TRIPLES = {x64: 'x86_64-pc-windows-msvc', arm64: 'aarch64-pc-windows-msvc'} as const
type Bundled = {arch: keyof typeof TRIPLES; layout: 'nested' | 'hoisted' | 'vendor'}
/** Spec 0008 §6's lookup order for the codex.exe npm's Codex package bundles. */
const BUNDLED_ORDER: readonly Bundled[] = (['x64', 'arm64'] as const).flatMap((arch) =>
  (['nested', 'hoisted', 'vendor'] as const).map((layout) => ({arch, layout})),
)

const bundledPath = (dir: string, {arch, layout}: Bundled) => {
  const platformPackage = ['node_modules', '@openai', `codex-win32-${arch}`]
  const binary = ['vendor', TRIPLES[arch], 'bin', 'codex.exe']
  const codexPackage = ['node_modules', '@openai', 'codex']
  if (layout === 'nested') return join(dir, ...codexPackage, ...platformPackage, ...binary)
  if (layout === 'hoisted') return join(dir, ...platformPackage, ...binary)
  return join(dir, ...codexPackage, ...binary)
}

const bundle = async (dir: string, bundled: Bundled) => {
  const path = bundledPath(dir, bundled)
  await file(dirname(path), 'codex.exe', 'MZ')
  return path
}

describe('0008-AC-13 finding codex', () => {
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

  it('treats a .cmd or .bat on Windows that is not npm Codex shim as missing, naming the path', async () => {
    const dir = getDir()
    for (const layout of BUNDLED_ORDER) await bundle(dir, layout)
    const other = [
      await file(dir, 'plain.cmd', '@echo off\r\n"C:\\tools\\codex.exe" %*\r\n'),
      await file(dir, 'other-package.cmd', npmShim('%dp0%', 'node_modules\\@openai\\codex-other\\bin\\codex.js')),
      await file(dir, 'other-name.cmd', npmShim('%dp0%', 'node_modules\\@other\\codex\\bin\\codex.js')),
      await file(dir, 'elsewhere.cmd', npmShim('C:\\npm\\prefix')),
      await file(dir, 'past-limit.cmd', `REM ${'x'.repeat(4096)}\r\n${npmShim('%dp0%')}`),
      await file(dir, 'npm-content.bat', npmShim('%dp0%')),
      join(dir, 'gone.cmd'),
    ]
    for (const found of other)
      expect(resolveCodex(undefined, () => found, 'win32')).toEqual({missing: true, shellScript: found})
    expect(resolveCodex(undefined, () => 'C:\\tools\\codex.BAT', 'win32')).toEqual({
      missing: true,
      shellScript: 'C:\\tools\\codex.BAT',
    })
    expect(resolveCodex(undefined, () => 'C:\\tools\\codex.exe', 'win32')).toEqual({path: 'C:\\tools\\codex.exe'})
  })

  it("follows npm's codex.cmd in both %dp0% forms, case-insensitively, to the bundled codex.exe", async () => {
    for (const [index, body] of [
      npmShim('%dp0%'),
      npmShim('%~dp0'),
      npmShim('%DP0%', 'NODE_MODULES\\@OpenAI\\Codex\\bin\\CODEX.JS'),
    ].entries()) {
      const dir = join(getDir(), `prefix-${index}`)
      const exe = await bundle(dir, BUNDLED_ORDER[0])
      const shim = await file(dir, index === 2 ? 'CODEX.CMD' : 'codex.cmd', body)
      expect(resolveCodex(undefined, () => shim, 'win32')).toEqual({path: exe})
    }
  })

  it('takes the first executable codex.exe: x64 before arm64, then nested, hoisted, vendor', async () => {
    const dir = getDir()
    const shim = await file(dir, 'codex.cmd', npmShim('%dp0%'))
    const exes = []
    for (const layout of BUNDLED_ORDER) exes.push(await bundle(dir, layout))
    for (const exe of exes) {
      expect(resolveCodex(undefined, () => shim, 'win32')).toEqual({path: exe})
      await rm(exe)
    }
    expect(resolveCodex(undefined, () => shim, 'win32')).toEqual({missing: true, npmShim: shim})
  })

  it('takes only an executable file at a bundled location', async () => {
    const dir = getDir()
    const shim = await file(dir, 'codex.cmd', npmShim('%dp0%'))
    await mkdir(bundledPath(dir, BUNDLED_ORDER[0]), {recursive: true})
    const arm64 = await bundle(dir, BUNDLED_ORDER[3])
    expect(resolveCodex(undefined, () => shim, 'win32')).toEqual({path: arm64})
    if (posix) {
      await chmod(arm64, 0o644)
      expect(resolveCodex(undefined, () => shim, 'win32')).toEqual({missing: true, npmShim: shim})
    }
  })

  it('follows a recorded npm codex.cmd the same way and falls back to a recorded codex.exe', async () => {
    const dir = getDir()
    const shim = await file(dir, 'codex.cmd', npmShim('%dp0%'))
    expect(resolveCodex(shim, () => null, 'win32')).toEqual({missing: true, npmShim: shim})
    const exe = await bundle(dir, BUNDLED_ORDER[1])
    expect(resolveCodex(shim, () => null, 'win32')).toEqual({path: exe})
    expect(resolveCodex(exe, () => null, 'win32')).toEqual({path: exe})
  })

  it("names npm's codex.cmd when none of the bundled locations holds codex.exe", async () => {
    const dir = getDir()
    const shim = await file(dir, 'codex.cmd', npmShim('%~dp0'))
    await bundle(join(dir, 'node_modules', 'elsewhere'), BUNDLED_ORDER[0])
    expect(resolveCodex(undefined, () => shim, 'win32')).toEqual({missing: true, npmShim: shim})
  })

  it("keeps a droid .cmd missing, even npm's codex shim, and follows no shim off Windows", async () => {
    const dir = getDir()
    await bundle(dir, BUNDLED_ORDER[0])
    const shim = await file(dir, 'codex.cmd', npmShim('%dp0%'))
    expect(resolveDroid(undefined, () => shim, 'win32')).toEqual({missing: true, shellScript: shim})
    expect(resolveHarnessCli('droid', undefined, () => 'C:\\npm\\droid.cmd', 'win32')).toEqual({
      missing: true,
      shellScript: 'C:\\npm\\droid.cmd',
    })
    for (const platform of ['linux', 'darwin'] as const)
      expect(resolveCodex(undefined, () => shim, platform)).toEqual({path: shim})
  })

  it('starts no process while resolving', async () => {
    const dir = getDir()
    const exe = await bundle(dir, BUNDLED_ORDER[0])
    const shim = await file(dir, 'codex.cmd', npmShim('%dp0%'))
    const started: unknown[] = []
    const spies = [
      spyOn(Bun, 'spawn').mockImplementation((...args: unknown[]) => {
        started.push(args)
        throw new Error('spawned')
      }),
      spyOn(Bun, 'spawnSync').mockImplementation((...args: unknown[]) => {
        started.push(args)
        throw new Error('spawned')
      }),
    ]
    try {
      expect(resolveCodex(undefined, () => shim, 'win32')).toEqual({path: exe})
      expect(resolveCodex(shim, () => null, 'win32')).toEqual({path: exe})
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
    expect(started).toEqual([])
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

describe('0008-AC-13 running a harness CLI', () => {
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
