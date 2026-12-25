import {existsSync} from 'node:fs'
import {chmod, mkdir, readFile, rm, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import type {CodexResolution, HarnessRun} from '@infrastructure/plugins'
import {CODEX_ACTIVATION_RECORD_PATH, resolveCodex} from '@infrastructure/plugins'

import type {CodexActivationStep} from './codex-activation'
import {movedHomeCommands, previewCodexActivation, runCodexActivation} from './codex-activation'

const getDir = useTmpDir('codex-activation')
const A = {name: 'alpha', hash: 'sha256:a1'}
const B = {name: 'beta', hash: 'sha256:b1'}
const CODEX = '/fake/bin/codex'

type Outcome = Partial<HarnessRun>

/**
 * An in-process codex that edits the sandbox `config.toml` and cache the way the probe recorded, logging each argument
 * list. `answer` overrides the result of a command, matched on its joined arguments.
 */
function fakeCodex(codexHome: string, answer: (args: string) => Outcome | undefined = () => undefined) {
  const log: string[] = []
  let marketplace: string | null = null
  const plugins = new Map<string, boolean>()
  const cache = (name: string) => join(codexHome, 'plugins', 'cache', 'crucible-forge-user', name)
  const write = async () => {
    const tables = [
      marketplace === null
        ? ''
        : `[marketplaces.crucible-forge-user]\nsource_type = "local"\nsource = ${JSON.stringify(marketplace)}\n`,
      ...[...plugins].map(([name, enabled]) => `[plugins."${name}@crucible-forge-user"]\nenabled = ${enabled}\n`),
    ]
    await writeFile(join(codexHome, 'config.toml'), `# user comment\n${tables.join('\n')}`)
  }
  const ok = (stdout = ''): HarnessRun => ({outcome: 'succeeded', exitCode: 0, stdout, stderr: ''})
  const run = async (path: string, args: readonly string[]): Promise<HarnessRun> => {
    expect(path).toBe(CODEX)
    const joined = args.join(' ')
    log.push(joined)
    const override = answer(joined)
    if (override) return {outcome: 'failed', exitCode: 1, stdout: '', stderr: '', ...override}
    if (joined === '--version') return ok('codex-cli 0.179.0\n')
    const [, verb, target, arg] = args
    if (verb === 'marketplace') marketplace = target === 'add' ? arg : null
    const name = target?.split('@')[0]
    if (verb === 'add') {
      plugins.set(name, true)
      await mkdir(join(cache(name), 'local'), {recursive: true})
    }
    if (verb === 'remove') {
      plugins.delete(name)
      await rm(cache(name), {recursive: true, force: true})
    }
    await write()
    return ok()
  }
  return {
    log,
    run,
    /** Puts Codex in a state before the step runs. */
    async seed(state: {marketplace?: string; plugins?: Record<string, boolean>; uncached?: string[]}) {
      marketplace = state.marketplace ?? null
      for (const [name, enabled] of Object.entries(state.plugins ?? {})) {
        plugins.set(name, enabled)
        if (!state.uncached?.includes(name)) await mkdir(join(cache(name), 'local'), {recursive: true})
      }
      await write()
    },
  }
}

async function setup() {
  const home = join(getDir(), 'home')
  const codexHome = join(getDir(), 'codex-home')
  const root = join(home, '.crucible', 'forge', 'marketplaces', 'codex')
  await mkdir(codexHome, {recursive: true})
  await mkdir(root, {recursive: true})
  const step = (overrides: Partial<CodexActivationStep> = {}): CodexActivationStep => ({
    run: 'sync',
    delivered: [A, B],
    root,
    codexHome,
    codexHomeSet: true,
    ...overrides,
  })
  const recordFile = join(home, CODEX_ACTIVATION_RECORD_PATH)
  const record = async () =>
    existsSync(recordFile) ? (JSON.parse(await readFile(recordFile, 'utf8')) as Record<string, unknown>) : null
  const putRecord = async (text: string) => {
    await mkdir(dirname(recordFile), {recursive: true})
    await writeFile(recordFile, text)
  }
  return {home, codexHome, root, step, record, putRecord}
}

const deps = (fake: ReturnType<typeof fakeCodex>) => ({
  resolve: () => ({path: CODEX}),
  run: fake.run,
  timeoutMs: 120_000,
})

const WINDOWS = process.platform === 'win32'
/** A moved-home recovery line as printed: POSIX shells take an inline assignment; PowerShell sets and restores it. */
const movedLine = (quotedHome: string, args: string) =>
  WINDOWS
    ? `  & { $h = $env:CODEX_HOME; $env:CODEX_HOME = ${quotedHome}; codex ${args}; $env:CODEX_HOME = $h }`
    : `  CODEX_HOME=${quotedHome} codex ${args}`

describe('0008 AC-12 Codex activation step', () => {
  it('adds the marketplace and each plugin, records them, and runs nothing on an unchanged second run', async () => {
    const {home, codexHome, root, step, record} = await setup()
    const fake = fakeCodex(codexHome)
    const first = step()
    await runCodexActivation(first, home, deps(fake))
    expect(fake.log).toEqual([
      '--version',
      `plugin marketplace add ${root}`,
      'plugin add alpha@crucible-forge-user',
      'plugin add beta@crucible-forge-user',
    ])
    expect(first.warnings).toEqual([])
    expect(first.unfinished).toEqual([])
    expect(first.lines).toEqual([
      `ran codex plugin marketplace add ${root}`,
      'ran codex plugin add alpha@crucible-forge-user',
      'ran codex plugin add beta@crucible-forge-user',
    ])
    expect(await record()).toEqual({version: 1, codex: CODEX, codexHome, plugins: {alpha: A.hash, beta: B.hash}})
    fake.log.length = 0
    await runCodexActivation(step(), home, deps(fake))
    expect(fake.log).toEqual([])
  })

  it('0008-AC-14: notes the hook review for each successful add of a plugin with hooks, and only then', async () => {
    const {home, codexHome, step} = await setup()
    const fake = fakeCodex(codexHome, (args) => (args === 'plugin add beta@crucible-forge-user' ? {} : undefined))
    const run = step({hooks: ['alpha', 'beta']})
    await runCodexActivation(run, home, deps(fake))
    expect(run.notes).toEqual(["Codex will ask you to review alpha's hooks (/hooks, or Settings > Hooks in the app)"])
    const again = step({hooks: ['alpha', 'beta']})
    await runCodexActivation(again, home, deps(fakeCodex(codexHome)))
    expect(again.notes).toEqual(["Codex will ask you to review beta's hooks (/hooks, or Settings > Hooks in the app)"])
  })

  it('a timeout skips every later command with one warning and leaves them unfinished', async () => {
    const {home, codexHome, root, step, record} = await setup()
    const fake = fakeCodex(codexHome, (args) =>
      args.startsWith('plugin add alpha') ? {outcome: 'timed-out', exitCode: null} : undefined,
    )
    const run = step({delivered: [A, B]})
    await runCodexActivation(run, home, deps(fake))
    expect(fake.log).toEqual(['--version', `plugin marketplace add ${root}`, 'plugin add alpha@crucible-forge-user'])
    expect(run.warnings).toEqual([
      '`codex plugin add alpha@crucible-forge-user` timed out after 120s. The next `forge sync --global` retries it.',
      'Not run, left for the next `forge sync --global`: `codex plugin add beta@crucible-forge-user`.',
    ])
    expect(run.unfinished).toEqual([
      'codex plugin add alpha@crucible-forge-user',
      'codex plugin add beta@crucible-forge-user',
    ])
    // The marketplace entry now exists, so the record stays (empty) to keep the step planned.
    expect(await record()).toEqual({version: 1, codex: CODEX, codexHome, plugins: {}})
  })

  it('a failing command warns with its exit code and first stderr line', async () => {
    const {home, codexHome, step} = await setup()
    const fake = fakeCodex(codexHome, (args) =>
      args.startsWith('plugin add beta') ? {exitCode: 2, stderr: '\nboom\nmore'} : undefined,
    )
    const run = step()
    await runCodexActivation(run, home, deps(fake))
    expect(run.warnings).toEqual([
      '`codex plugin add beta@crucible-forge-user` failed (exit 2): boom. The next `forge sync --global` retries it.',
    ])
  })

  it('tears down X3 and deletes the record once Codex has no entry left', async () => {
    const {home, codexHome, root, step, record, putRecord} = await setup()
    const fake = fakeCodex(codexHome)
    await fake.seed({marketplace: root, plugins: {alpha: true}})
    await putRecord(JSON.stringify({version: 1, codex: CODEX, codexHome, plugins: {alpha: A.hash, lost: 'x'}}))
    const run = step({delivered: []})
    await runCodexActivation(run, home, deps(fake))
    expect(fake.log).toEqual([
      '--version',
      'plugin remove alpha@crucible-forge-user',
      'plugin marketplace remove crucible-forge-user',
    ])
    expect(await record()).toBeNull()
  })

  it('keeps the record while a failed remove leaves the teardown pending', async () => {
    const {home, codexHome, root, step, record} = await setup()
    const fake = fakeCodex(codexHome, (args) => (args.startsWith('plugin remove') ? {exitCode: 1} : undefined))
    await fake.seed({marketplace: root, plugins: {alpha: true}})
    const run = step({delivered: []})
    await runCodexActivation(run, home, deps(fake))
    expect(run.unfinished).toEqual([
      'codex plugin remove alpha@crucible-forge-user',
      'codex plugin marketplace remove crucible-forge-user',
    ])
    expect(await record()).toEqual({version: 1, codex: CODEX, codexHome, plugins: {alpha: ''}})
  })

  it('an uninstall removes the record even when a command failed', async () => {
    const {home, codexHome, root, step, record, putRecord} = await setup()
    const fake = fakeCodex(codexHome, (args) => (args.startsWith('plugin remove') ? {exitCode: 1} : undefined))
    await fake.seed({marketplace: root, plugins: {alpha: true}})
    await putRecord(JSON.stringify({version: 1, codex: CODEX, codexHome, plugins: {alpha: A.hash}}))
    const run = step({run: 'uninstall', delivered: []})
    await runCodexActivation(run, home, deps(fake))
    expect(run.warnings?.[0]).toBe('`codex plugin remove alpha@crucible-forge-user` failed (exit 1).')
    expect(run.warnings?.[1]).toBe('Not run: `codex plugin marketplace remove crucible-forge-user`.')
    expect(await record()).toBeNull()
  })

  it('an unreadable record warns and reads as empty, so installed plugins are added again', async () => {
    const {home, codexHome, root, step, record, putRecord} = await setup()
    const fake = fakeCodex(codexHome)
    await fake.seed({marketplace: root, plugins: {alpha: true}})
    await putRecord('{not json')
    const run = step({delivered: [A]})
    await runCodexActivation(run, home, deps(fake))
    expect(run.warnings).toEqual([
      'The Codex activation record ~/.crucible/forge/marketplaces/codex-activation.json is unreadable; forge reads it as empty.',
    ])
    expect(fake.log).toEqual(['--version', 'plugin add alpha@crucible-forge-user'])
    expect(await record()).toEqual({version: 1, codex: CODEX, codexHome, plugins: {alpha: A.hash}})
  })

  it('a codexHome mismatch with forge plugins left there skips with the commands to run', async () => {
    const {home, codexHome, step, record, putRecord} = await setup()
    const old = join(getDir(), 'old codex')
    await mkdir(old, {recursive: true})
    await writeFile(join(old, 'config.toml'), '[plugins."alpha@crucible-forge-user"]\nenabled = true\n')
    const content = {version: 1, codex: CODEX, codexHome: old, plugins: {alpha: A.hash, beta: B.hash}}
    await putRecord(JSON.stringify(content))
    const fake = fakeCodex(codexHome)
    const run = step()
    await runCodexActivation(run, home, deps(fake))
    expect(fake.log).toEqual([])
    expect(run.warnings).toEqual([
      [
        `Codex activation skipped: forge installed plugins under CODEX_HOME ${old}, but CODEX_HOME is now ${codexHome}. Remove them from ${old} first:`,
        movedLine(`'${old}'`, 'plugin remove alpha@crucible-forge-user'),
        movedLine(`'${old}'`, 'plugin remove beta@crucible-forge-user'),
        movedLine(`'${old}'`, 'plugin marketplace remove crucible-forge-user'),
      ].join('\n'),
    ])
    expect(await record()).toEqual(content)
  })

  it('a codexHome mismatch whose recorded home has nothing of forge drops the record and runs the step', async () => {
    const {home, codexHome, root, step, record, putRecord} = await setup()
    const old = join(getDir(), 'old')
    await mkdir(old, {recursive: true})
    await writeFile(
      join(old, 'config.toml'),
      '# nothing of forge\n[marketplaces.other]\nsource_type = "local"\nsource = "/x"\n',
    )
    await putRecord(JSON.stringify({version: 1, codex: CODEX, codexHome: old, plugins: {alpha: A.hash}}))
    const fake = fakeCodex(codexHome)
    const run = step({delivered: [A]})
    await runCodexActivation(run, home, deps(fake))
    expect(fake.log).toEqual(['--version', `plugin marketplace add ${root}`, 'plugin add alpha@crucible-forge-user'])
    expect(await record()).toEqual({version: 1, codex: CODEX, codexHome, plugins: {alpha: A.hash}})
  })

  it('skips with one warning for a missing CODEX_HOME or an unparseable config.toml', async () => {
    const {home, codexHome, step} = await setup()
    const fake = fakeCodex(codexHome)
    const missing = join(getDir(), 'nowhere')
    const gone = step({codexHome: missing})
    await runCodexActivation(gone, home, deps(fake))
    expect(gone.warnings).toEqual([
      `Codex activation skipped: CODEX_HOME is ${missing}, which does not exist (Codex fails too: failed to resolve CODEX_HOME). Create it or unset CODEX_HOME, then run \`forge sync --global\` again.`,
    ])
    await writeFile(join(codexHome, 'config.toml'), '[plugins\n')
    const broken = step()
    await runCodexActivation(broken, home, deps(fake))
    expect(broken.warnings).toEqual([
      `Codex activation skipped: ${join(codexHome, 'config.toml')} cannot be parsed. Fix it, then run \`forge sync --global\` again.`,
    ])
    expect(fake.log).toEqual([])
  })

  it('warns for a disabled delivered plugin only when the record hash differs, and runs nothing for it', async () => {
    const {home, codexHome, root, step, putRecord} = await setup()
    const fake = fakeCodex(codexHome)
    await fake.seed({marketplace: root, plugins: {alpha: false}})
    await putRecord(JSON.stringify({version: 1, codex: CODEX, codexHome, plugins: {alpha: A.hash}}))
    const current = step({delivered: [A]})
    await runCodexActivation(current, home, deps(fake))
    expect([current.notes, current.warnings, fake.log]).toEqual([
      ['alpha is disabled in Codex; forge does not update it'],
      [],
      [],
    ])
    const stale = step({delivered: [{name: 'alpha', hash: 'sha256:a2'}]})
    await runCodexActivation(stale, home, deps(fake))
    expect([stale.notes, stale.warnings, fake.log]).toEqual([
      [],
      ['alpha is disabled in Codex and out of date; enable it in Codex and run forge sync --global'],
      [],
    ])
  })

  it('re-adds a configured plugin whose cache copy is gone (recovery)', async () => {
    const {home, codexHome, root, step, putRecord} = await setup()
    const fake = fakeCodex(codexHome)
    await fake.seed({marketplace: root, plugins: {alpha: true}, uncached: ['alpha']})
    await putRecord(JSON.stringify({version: 1, codex: CODEX, codexHome, plugins: {alpha: A.hash}}))
    await runCodexActivation(step({delivered: [A]}), home, deps(fake))
    expect(fake.log).toEqual(['--version', 'plugin add alpha@crucible-forge-user'])
  })

  it('renders recovery commands that keep $ and backticks in a recorded home literal', async () => {
    const {home, codexHome, step, putRecord} = await setup()
    const old = join(getDir(), "codex-$USER-`id`-it's")
    await mkdir(old, {recursive: true})
    await writeFile(join(old, 'config.toml'), '[plugins."alpha@crucible-forge-user"]\nenabled = true\n')
    await putRecord(JSON.stringify({version: 1, codex: CODEX, codexHome: old, plugins: {alpha: A.hash}}))
    const run = step()
    await runCodexActivation(run, home, deps(fakeCodex(codexHome)))
    const quoted = WINDOWS ? `'${old.replaceAll("'", "''")}'` : `'${old.replaceAll("'", `'\\''`)}'`
    expect(run.warnings?.[0].split('\n').slice(1)).toEqual([
      movedLine(quoted, 'plugin remove alpha@crucible-forge-user'),
      movedLine(quoted, 'plugin marketplace remove crucible-forge-user'),
    ])
    expect(quoted).toEndWith(WINDOWS ? "-it''s'" : "-it'\\''s'")
  })

  it('renders PowerShell recovery commands on Windows that put CODEX_HOME back', () => {
    expect(movedHomeCommands("C:\\Users\\o'neil\\.codex", {alpha: A.hash}, 'win32')).toEqual([
      "& { $h = $env:CODEX_HOME; $env:CODEX_HOME = 'C:\\Users\\o''neil\\.codex'; codex plugin remove alpha@crucible-forge-user; $env:CODEX_HOME = $h }",
      "& { $h = $env:CODEX_HOME; $env:CODEX_HOME = 'C:\\Users\\o''neil\\.codex'; codex plugin marketplace remove crucible-forge-user; $env:CODEX_HOME = $h }",
    ])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'keeps the record and skips when the recorded home cannot be read',
    async () => {
      const {home, codexHome, step, record, putRecord} = await setup()
      const locked = join(getDir(), 'locked')
      const old = join(locked, 'codex')
      await mkdir(old, {recursive: true})
      const content = {version: 1, codex: CODEX, codexHome: old, plugins: {alpha: A.hash}}
      await putRecord(JSON.stringify(content))
      const codex = fakeCodex(codexHome)
      const run = step()
      await chmod(locked, 0o000)
      try {
        await runCodexActivation(run, home, deps(codex))
      } finally {
        await chmod(locked, 0o755)
      }
      expect(codex.log).toEqual([])
      expect(run.warnings?.[0]).toStartWith(`Codex activation skipped: forge installed plugins under CODEX_HOME ${old}`)
      expect(await record()).toEqual(content)
    },
  )

  it('an uninstall that skips deletes the record and leaves the recorded teardown to run by hand', async () => {
    const {home, codexHome, step, record, putRecord} = await setup()
    const content = {version: 1, codex: CODEX, codexHome, plugins: {alpha: A.hash, beta: B.hash}}
    const teardown = [
      'codex plugin remove alpha@crucible-forge-user',
      'codex plugin remove beta@crucible-forge-user',
      'codex plugin marketplace remove crucible-forge-user',
    ]
    await writeFile(join(codexHome, 'config.toml'), '[plugins\n')
    await putRecord(JSON.stringify(content))
    const broken = step({run: 'uninstall', delivered: []})
    await runCodexActivation(broken, home, deps(fakeCodex(codexHome)))
    expect(broken.warnings).toEqual([
      `Codex activation skipped: ${join(codexHome, 'config.toml')} cannot be parsed. Fix it.`,
    ])
    expect([broken.unfinished, await record()]).toEqual([teardown, null])

    const missing = join(getDir(), 'nowhere')
    await putRecord(JSON.stringify({...content, codexHome: missing}))
    const gone = step({run: 'uninstall', delivered: [], codexHome: missing})
    await runCodexActivation(gone, home, deps(fakeCodex(codexHome)))
    expect(gone.warnings?.[0]).toStartWith(`Codex activation skipped: CODEX_HOME is ${missing}, which does not exist`)
    expect([gone.unfinished, await record()]).toEqual([teardown, null])

    const old = join(getDir(), 'old')
    await mkdir(old, {recursive: true})
    await writeFile(join(old, 'config.toml'), '[plugins."alpha@crucible-forge-user"]\nenabled = true\n')
    await rm(join(codexHome, 'config.toml'))
    await putRecord(JSON.stringify({...content, codexHome: old}))
    const moved = step({run: 'uninstall', delivered: []})
    await runCodexActivation(moved, home, deps(fakeCodex(codexHome)))
    expect([moved.unfinished, await record()]).toEqual([movedHomeCommands(old, content.plugins), null])
  })

  it('keeps disabled-plugin diagnostics when codex cannot run the other commands', async () => {
    const {home, codexHome, root, step, putRecord} = await setup()
    const codex = fakeCodex(codexHome)
    await codex.seed({marketplace: root, plugins: {alpha: false}})
    await putRecord(JSON.stringify({version: 1, codex: CODEX, codexHome, plugins: {alpha: 'sha256:a0'}}))
    const missing = step()
    await runCodexActivation(missing, home, {...deps(codex), resolve: () => ({missing: true})})
    expect(missing.warnings?.[1]).toBe(
      'alpha is disabled in Codex and out of date; enable it in Codex and run forge sync --global',
    )
    await putRecord(JSON.stringify({version: 1, codex: CODEX, codexHome, plugins: {alpha: A.hash}}))
    const old = step()
    const tooOld = fakeCodex(codexHome, (args) =>
      args === '--version' ? {outcome: 'succeeded', exitCode: 0, stdout: 'codex-cli 0.178.0\n'} : undefined,
    )
    await runCodexActivation(old, home, deps(tooOld))
    expect(old.warnings).toEqual([
      'Codex activation skipped: found codex 0.178.0, needs 0.179.0 or later. Update Codex, then run `forge sync --global` again.',
    ])
    expect(old.notes).toEqual(['alpha is disabled in Codex; forge does not update it'])
  })
})

describe('0008 AC-13 finding codex in the step', () => {
  const runWith = async (resolve: () => CodexResolution, version?: string) => {
    const {home, codexHome, step} = await setup()
    const fake = fakeCodex(codexHome, (args) =>
      args === '--version' && version !== undefined ? {outcome: 'succeeded', exitCode: 0, stdout: version} : undefined,
    )
    const run = step()
    await runCodexActivation(run, home, {resolve, run: fake.run, timeoutMs: 120_000})
    return {run, log: fake.log}
  }

  it('skips with one warning when codex is missing or is a .cmd', async () => {
    const missing = await runWith(() => ({missing: true}))
    expect(missing.run.warnings).toEqual([
      'Codex activation skipped: no codex on PATH. Install Codex 0.179.0 or later or put it on PATH, then run `forge sync --global` again; see docs/plugins.md#enable-codex.',
    ])
    const cmd = await runWith(() => ({missing: true, shellScript: 'C:\\npm\\codex.cmd'}))
    expect(cmd.run.warnings).toEqual([
      'Codex activation needs codex.exe on PATH (found C:\\npm\\codex.cmd); see docs/plugins.md#enable-codex',
    ])
    expect(cmd.run.unfinished).toHaveLength(3)
    const shim = await runWith(() => ({missing: true, npmShim: 'C:\\npm\\prefix\\codex.cmd'}))
    expect(shim.run.warnings).toEqual([
      "Codex activation found npm's codex.cmd (C:\\npm\\prefix\\codex.cmd) but not the codex.exe its package bundles; reinstall Codex with npm or put codex.exe on PATH; see docs/plugins.md#enable-codex",
    ])
    expect(shim.run.unfinished).toHaveLength(3)
    expect([...missing.log, ...cmd.log, ...shim.log]).toEqual([])
  })

  it("runs only the codex.exe npm's codex.cmd bundles, records it and falls back to it without codex on PATH", async () => {
    const {home, codexHome, root, step, record} = await setup()
    const prefix = join(getDir(), 'npm-prefix')
    const exe = join(
      prefix,
      ...['node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64'],
      ...['vendor', 'x86_64-pc-windows-msvc', 'bin', 'codex.exe'],
    )
    await mkdir(dirname(exe), {recursive: true})
    await writeFile(exe, 'MZ')
    await chmod(exe, 0o755)
    const shim = join(prefix, 'codex.cmd')
    await writeFile(shim, '@ECHO off\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n')
    const fake = fakeCodex(codexHome)
    const started: string[] = []
    const run = (path: string, args: readonly string[]) => (started.push(path), fake.run(CODEX, args))
    let onPath: string | null = shim
    const resolve = (recorded?: string) => resolveCodex(recorded, () => onPath, 'win32')
    await runCodexActivation(step(), home, {resolve, run, timeoutMs: 120_000})
    expect(fake.log).toEqual([
      '--version',
      `plugin marketplace add ${root}`,
      'plugin add alpha@crucible-forge-user',
      'plugin add beta@crucible-forge-user',
    ])
    expect(new Set(started)).toEqual(new Set([exe]))
    expect((await record())?.codex).toBe(exe)
    onPath = null
    started.length = 0
    const again = step({delivered: [A]})
    await runCodexActivation(again, home, {resolve, run, timeoutMs: 120_000})
    expect(again.warnings).toEqual([])
    expect(fake.log.slice(4)).toEqual(['--version', 'plugin remove beta@crucible-forge-user'])
    expect(new Set(started)).toEqual(new Set([exe]))
  })

  it('skips with one warning naming found and minimum for an old or unreadable version', async () => {
    const old = await runWith(() => ({path: CODEX}), 'codex-cli 0.178.9\n')
    expect(old.run.warnings).toEqual([
      'Codex activation skipped: found codex 0.178.9, needs 0.179.0 or later. Update Codex, then run `forge sync --global` again.',
    ])
    const garbage = await runWith(() => ({path: CODEX}), 'nonsense\n')
    expect(garbage.run.warnings).toEqual([
      'Codex activation skipped: found codex with an unreadable version, needs 0.179.0 or later. Update Codex, then run `forge sync --global` again.',
    ])
    expect([...old.log, ...garbage.log]).toEqual(['--version', '--version'])
  })
})

describe('0008 §6 dry run', () => {
  it('lists the commands and the disabled note without running codex or writing the record', async () => {
    const {home, codexHome, root, step, record} = await setup()
    const fake = fakeCodex(codexHome)
    await fake.seed({marketplace: join(getDir(), 'elsewhere'), plugins: {beta: false, gone: true}})
    const preview = step()
    await previewCodexActivation(preview, home)
    expect(preview.lines).toEqual([
      'codex plugin marketplace remove crucible-forge-user',
      `codex plugin marketplace add ${root}`,
      'codex plugin add alpha@crucible-forge-user',
      'codex plugin remove gone@crucible-forge-user',
    ])
    expect(preview.notes).toEqual(['beta is disabled in Codex; forge does not update it'])
    expect(preview.warnings).toEqual([])
    expect(fake.log).toEqual([])
    expect(await record()).toBeNull()
  })
})
