import {existsSync} from 'node:fs'
import {mkdir, readFile, rename, rm, writeFile} from 'node:fs/promises'
import {join, sep} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it, spyOn} from 'bun:test'

import {compile, COMPILE_SUPPORT, COMPILER_VERSION, DEFER_STRATEGIES, UNPRICED_BUDGET} from '@domain/compile'
import type {PluginConfig} from '@domain/plugins'
import {pluginManifest} from '@e2e/fixtures/plugin-packages'
import {writeSourceTree} from '@e2e/fixtures/sources'

import {CommandError} from '../types'
import type {PluginPlan} from './plugins'
import {planPlugins, renderPluginReport, validatePluginScopes} from './plugins'

const entry = (scope?: 'project' | 'user'): PluginConfig => ({
  name: 'hello',
  source: {type: 'local', path: '/x'},
  ...(scope ? {scope} : {}),
})

describe('validatePluginScopes (spec 0003 §4)', () => {
  it('lets matching and defaulted scopes pass', () => {
    expect(() => validatePluginScopes([entry(), entry('project')], 'project')).not.toThrow()
    expect(() => validatePluginScopes([entry(), entry('user')], 'user')).not.toThrow()
    expect(() => validatePluginScopes([], 'project')).not.toThrow()
  })

  it('rejects a user entry in the project config, naming where it belongs and the command', () => {
    try {
      validatePluginScopes([entry('user')], 'project')
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(CommandError)
      const commandError = error as CommandError
      expect(commandError.message).toContain('"hello" has scope: user')
      expect(commandError.message).toContain('project config')
      expect(commandError.suggestion).toContain('~/.crucible/forge.config.yaml')
      expect(commandError.suggestion).toContain('forge sync --global')
    }
  })

  it('rejects a project entry in the user config, naming where it belongs and the command', () => {
    try {
      validatePluginScopes([entry('project')], 'user')
      expect.unreachable()
    } catch (error) {
      expect(error).toBeInstanceOf(CommandError)
      const commandError = error as CommandError
      expect(commandError.message).toContain('"hello" has scope: project')
      expect(commandError.message).toContain('user config')
      expect(commandError.suggestion).toContain('.crucible/forge.config.yaml')
      expect(commandError.suggestion).toContain('forge sync')
    }
  })
})

/** The managed files of a plan, for content assertions. */
const files = (plan: PluginPlan) => plan.files

describe('planPlugins compile discipline (spec 0005 §5)', () => {
  const dir = useTmpDir('plugin-plan-compile')
  const helloPlugin: PluginConfig = {name: 'hello', source: {type: 'local', path: 'plugins/hello'}}
  // Complete frontmatter, so compile's normalize pass leaves the skill byte-identical.
  const writeHello = (body = '---\nname: hello\ndescription: Says hello.\n---\nHello\n') =>
    writeSourceTree(dir(), {
      'plugins/hello/plugin.json': pluginManifest('hello', '1.0.0'),
      'plugins/hello/skills/hello/SKILL.md': body,
    })
  const plan = (over: Partial<Parameters<typeof planPlugins>[0]> = {}) =>
    planPlugins({
      root: dir(),
      home: dir(),
      scope: 'project',
      plugins: [helloPlugin],
      enabled: new Set(['droid', 'claude-code']),
      hasExecutable: () => true,
      ...over,
    })
  /** Applies a plan to disk: writes the managed files, removes the pruned ones. */
  const commit = async ({files: managed, prune}: PluginPlan) => {
    for (const file of managed) {
      await mkdir(join(dir(), file.path, '..'), {recursive: true})
      await writeFile(join(dir(), file.path), file.content)
    }
    for (const path of prune) await rm(join(dir(), path), {force: true})
  }
  const lockPath = () => join(dir(), '.crucible', 'forge.lock')
  const readLock = async () => JSON.parse(await readFile(lockPath(), 'utf8'))
  const cacheFiles = (plan: PluginPlan) =>
    new Map(
      files(plan)
        .filter((file) => file.path.startsWith(join('.crucible', 'plugins')))
        .map((file) => [file.path, file.content]),
    )

  it('writes manifests and fresh compile entries on the first sync, then stays silent and idempotent', async () => {
    await writeHello()
    const first = await plan()
    expect(first.report?.compile).toEqual([])
    const paths = files(first)
      .map((file) => file.path)
      .sort()
    expect(paths).toContain(join('.crucible', 'compile', 'droid.json'))
    expect(paths).toContain(join('.crucible', 'compile', 'claude-code.json'))
    expect(paths).toContain(join('.crucible', 'compile', '.gitignore'))
    const manifest = JSON.parse(
      files(first)
        .find((file) => file.path.endsWith(`droid.json`))!
        .content.toString(),
    )
    expect(manifest).toMatchObject({
      schema: 1,
      harness: 'droid',
      scope: 'project',
      enabled: true,
      compiler: COMPILER_VERSION,
    })
    expect(manifest.components.every((row: {status: string}) => row.status === 'listed')).toBe(true)
    const lock = JSON.parse(
      files(first)
        .find((file) => file.path.endsWith('forge.lock'))!
        .content.toString(),
    )
    expect(lock.version).toBe(2)
    expect(lock.compile.droid).toMatchObject({enabled: true, compiler: COMPILER_VERSION})
    expect(lock.compile.droid.inputs).toMatch(/^sha256:[a-f0-9]{64}$/)

    await commit(first)
    const second = await plan()
    expect(second.report?.compile).toEqual([])
    expect(second.prune).toEqual([])
    expect(
      files(second)
        .find((file) => file.path.endsWith('forge.lock'))!
        .content.toString(),
    ).toBe(await readFile(lockPath(), 'utf8'))
  })

  it('shows the v0.8 upgrade line once, with the unit status counts', async () => {
    await writeHello()
    await commit(await plan())
    // Downgrade the committed lock to v0.8: version 1, no compile block.
    const v1 = await readLock()
    delete v1.compile
    v1.version = 1
    await writeFile(lockPath(), JSON.stringify(v1, null, 2) + '\n')

    const upgraded = await plan()
    const notes = upgraded.report?.compile ?? []
    expect(notes.map((note) => note.harness).sort()).toEqual(['claude-code', 'droid'])
    for (const note of notes) expect(note.upgrade?.listed).toBeGreaterThan(0)
    expect(notes.every((note) => note.upgrade?.deferred === 0)).toBe(true)

    await commit(upgraded)
    expect((await plan()).report?.compile).toEqual([])
  })

  it('AC-13 says stored skills are not user-invocable and names compile.keep in the upgrade and sync lines', async () => {
    await writeHello()
    const enabled = new Set(['droid'])
    const droid = COMPILE_SUPPORT.droid!
    const compileSupport = {
      droid: {
        ...droid,
        strategy: DEFER_STRATEGIES.STORE,
        listings: {...droid.listings, skills: {...droid.listings.skills, budget: 1}},
      },
    }
    await commit(await plan({enabled, compileSupport}))
    const v1 = await readLock()
    delete v1.compile
    v1.version = 1
    await writeFile(lockPath(), JSON.stringify(v1, null, 2) + '\n')

    const upgraded = await plan({enabled, compileSupport})
    expect(upgraded.report?.compile).toEqual([{harness: 'droid', upgrade: {listed: 0, deferred: 1, stored: 1}}])
    // `store` leaves the skill out of its plugin entirely.
    expect(files(upgraded).some((file) => /droid[\\/]skills[\\/]hello/.test(file.path))).toBe(false)

    const lines: string[] = []
    const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => void lines.push(args.join(' ')))
    try {
      renderPluginReport(upgraded.report!, false)
    } finally {
      log.mockRestore()
    }
    const text = lines.join('\n')
    const note = '1 deferred (not user-invocable on droid; add to `compile.keep` to restore)'
    expect(text).toContain(`forge 0.9 compiles plugins for droid: 0 listed, ${note}.`)
    expect(text).toContain(`droid: 0 listed, ${note} (0/1 chars), guardian off`)
    expect(text).toContain(
      'droid: most deferred skills come from hello (1). To list a plugin first, add it to compile.priority',
    )
    expect(text).toContain('priority: [hello]   # under compile:')
  })
  it('names the changed input when a relock recompiles', async () => {
    await writeHello()
    await commit(await plan())
    const config = await plan({compile: {defer: ['hello']}})
    expect(config.report?.compile).toEqual([
      {harness: 'claude-code', recompiled: 'the compile config changed'},
      {harness: 'droid', recompiled: 'the compile config changed'},
    ])
    await commit(config)
    await writeHello('Hello again\n')
    const content = await plan()
    expect(content.report?.compile).toEqual([
      {harness: 'claude-code', recompiled: 'the plugin set changed'},
      {harness: 'droid', recompiled: 'the plugin set changed'},
    ])
  })

  it('AC-18 (spec 0006), 0007 AC-10: recompiles a lock entry from the previous compiler and says so', async () => {
    expect(COMPILER_VERSION).toBe(10)
    await writeHello()
    await commit(await plan())
    const lock = await readLock()
    for (const harness of ['claude-code', 'droid']) lock.compile[harness].compiler = COMPILER_VERSION - 1
    await writeFile(lockPath(), JSON.stringify(lock, null, 2) + '\n')
    const recompiled = await plan()
    const reason = `the compiler version changed (${COMPILER_VERSION - 1} -> ${COMPILER_VERSION})`
    expect(recompiled.report?.compile).toEqual([
      {harness: 'claude-code', recompiled: reason},
      {harness: 'droid', recompiled: reason},
    ])
    await commit(recompiled)
    expect((await readLock()).compile.droid.compiler).toBe(COMPILER_VERSION)
    expect((await plan()).report?.compile).toEqual([])
  })

  it('0008-AC-26: a compiler 9 tree that still carries com.openai/ is recompiled without it', async () => {
    await writeHello()
    await writeSourceTree(dir(), {'plugins/hello/com.openai/skills/only/SKILL.md': 'Codex only\n'})
    await commit(await plan())
    // Compiler 9 delivered the folder to Claude Code and Droid as an ordinary asset.
    const lock = await readLock()
    const trees = ['claude-code', 'droid'].map((harness) =>
      join(dir(), '.crucible', 'plugins', 'hello', '1.0.0', harness),
    )
    for (const tree of trees) await writeSourceTree(tree, {'com.openai/skills/only/SKILL.md': 'Codex only\n'})
    for (const harness of ['claude-code', 'droid']) lock.compile[harness].compiler = 9
    await writeFile(lockPath(), JSON.stringify(lock, null, 2) + '\n')

    const recompiled = await plan()
    const reason = `the compiler version changed (9 -> ${COMPILER_VERSION})`
    expect(recompiled.report?.compile).toEqual([
      {harness: 'claude-code', recompiled: reason},
      {harness: 'droid', recompiled: reason},
    ])
    const delivered = files(recompiled).filter((file) => trees.some((tree) => join(dir(), file.path).startsWith(tree)))
    expect(delivered.length).toBeGreaterThan(0)
    expect(delivered.filter((file) => file.path.includes('com.openai'))).toEqual([])
    expect(recompiled.prune).toEqual(
      ['claude-code', 'droid'].map((harness) =>
        join('.crucible', 'plugins', 'hello', '1.0.0', harness, 'com.openai', 'skills', 'only', 'SKILL.md'),
      ),
    )
    await commit(recompiled)
    for (const tree of trees) expect(existsSync(join(tree, 'com.openai/skills/only/SKILL.md'))).toBe(false)
  })

  it('reads a lock holding a forge 0.8.0 emitted version that is not SemVer and replaces it on the recompile', async () => {
    // Every package changed, so each harness gets an emitted version.
    const compileRun: typeof compile = (input) => ({
      packages: input.packages.map((pkg) => ({pkg, changed: true})),
      links: {},
      components: [],
      diagnostics: [],
      budget: UNPRICED_BUDGET,
      stored: [],
    })
    await writeHello()
    await commit(await plan({compileRun}))
    const lock = await readLock()
    const valid = lock.plugins[0].emitted['claude-code']
    expect(valid).toMatch(/^1\.0\.0-c-[0-9a-f]{8}$/)
    // forge 0.8.0 (compiler 6) wrote `c.<hex>`, invalid SemVer for an all-digit hash with a leading zero.
    const legacy = '1.0.0-c.01234567'
    const cacheDir = join(dir(), '.crucible', 'plugins', 'hello')
    await rename(join(cacheDir, valid), join(cacheDir, legacy))
    lock.plugins[0].emitted['claude-code'] = legacy
    for (const harness of ['claude-code', 'droid']) lock.compile[harness].compiler = 6
    await writeFile(lockPath(), JSON.stringify(lock, null, 2) + '\n')

    const recompiled = await plan({compileRun})
    const reason = `the compiler version changed (6 -> ${COMPILER_VERSION})`
    expect(recompiled.report?.compile).toEqual([
      {harness: 'claude-code', recompiled: reason},
      {harness: 'droid', recompiled: reason},
    ])
    const legacyPrefix = join('.crucible', 'plugins', 'hello', legacy) + sep
    expect(recompiled.prune.some((path) => path.startsWith(legacyPrefix))).toBe(true)
    expect(files(recompiled).some((file) => file.path.startsWith(legacyPrefix))).toBe(false)
    await commit(recompiled)
    expect((await readLock()).plugins[0].emitted['claude-code']).toBe(valid)
    expect((await plan({compileRun})).report?.compile).toEqual([])
  })

  it('refuses a lock written by a newer compiler before any write', async () => {
    await writeHello()
    await commit(await plan())
    const lock = await readLock()
    lock.compile.droid = {enabled: true, inputs: 'sha256:' + '0'.repeat(64), compiler: COMPILER_VERSION + 1}
    await writeFile(lockPath(), JSON.stringify(lock, null, 2) + '\n')
    const error = await plan().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CommandError)
    expect((error as Error).message).toContain('compiler')
    expect((error as Error).message).toContain('upgrade forge')
  })

  it('AC-3 installs the locked outputs verbatim on a warm cache with unchanged inputs, without compiling', async () => {
    await writeHello()
    const first = await plan()
    await commit(first)
    const warm = await plan({
      compileRun: () => {
        throw new Error('compile must not run when the inputs are unchanged and the cache is warm')
      },
    })
    expect(warm.report?.compile).toEqual([])
    expect(warm.prune).toEqual([])
    // Lock, manifests and emitted trees are byte-identical to what the first sync wrote.
    const contents = (p: PluginPlan) =>
      new Map(files(p).map((file) => [file.path, Buffer.from(file.content).toString()]))
    expect(contents(warm)).toEqual(contents(first))
  })

  it('AC-3 fails with CompileMismatch when the inputs are unchanged but a recompile of a damaged cache differs', async () => {
    await writeHello()
    await commit(await plan())
    // A cached tree that no longer hashes to its locked output is a cache miss, not a reusable tree.
    await writeFile(join(dir(), '.crucible', 'plugins', 'hello', '1.0.0', 'droid', 'skills', 'hello', 'SKILL.md'), 'x')
    const changed = await plan({
      compileRun: (input) => ({
        packages: input.packages.map((pkg) => ({pkg, changed: true})),
        links: {},
        components: [],
        diagnostics: [],
        budget: UNPRICED_BUDGET,
        stored: [],
      }),
    }).catch((e: unknown) => e)
    expect(changed).toBeInstanceOf(CommandError)
    expect((changed as Error).message).toContain('does not match the locked outputs')
    expect((changed as Error).message).toContain('"hello"')
  })

  it('AC-5 recompiles and rewrites a schema-invalid manifest instead of reusing it', async () => {
    await writeHello()
    const first = await plan()
    await commit(first)
    const manifestPath = join(dir(), '.crucible', 'compile', 'droid.json')
    const damaged = {...JSON.parse(await readFile(manifestPath, 'utf8')), components: [null]}
    await writeFile(manifestPath, JSON.stringify(damaged))
    let runs = 0
    const repaired = await plan({
      compileRun: (input) => {
        runs++
        return compile(input)
      },
    })
    // Only the damaged harness compiles; the healthy one still reuses its locked output.
    expect(runs).toBe(1)
    const rewritten = files(repaired).find((file) => file.path === join('.crucible', 'compile', 'droid.json'))!
    expect(rewritten.content).toBe(files(first).find((file) => file.path === rewritten.path)!.content)
  })

  it('AC-3 names the plugin change when a harness disabled across a plugin change is re-enabled', async () => {
    await writeHello()
    await commit(await plan())
    await writeHello('Hello again\n')
    // Droid is disabled while the plugin changes: its compile entry and manifest stay frozen with the old inputs.
    const disabled = await plan({enabled: new Set(['claude-code'])})
    expect(disabled.report?.compile).toEqual([{harness: 'claude-code', recompiled: 'the plugin set changed'}])
    expect(disabled.prune).not.toContain(join('.crucible', 'compile', 'droid.json'))
    await commit(disabled)
    const reenabled = await plan()
    expect(reenabled.report?.compile).toEqual([{harness: 'droid', recompiled: 'the plugin set changed'}])
  })

  it('recompiles on a cache miss and must reproduce the locked outputs, else CompileMismatch', async () => {
    await writeHello()
    await commit(await plan())
    await rm(join(dir(), '.crucible', 'plugins'), {recursive: true, force: true})
    // Cache miss, healthy compiler: the recompile reproduces the locked outputs and the sync proceeds silently.
    const reproduced = await plan()
    expect(reproduced.report?.compile).toEqual([])
    // Cache miss, broken compiler: the mismatch against the locked outputs is caught before any write.
    const broken = await plan({
      compileRun: (input) => ({
        packages: input.packages.map((pkg) => ({pkg, changed: true})),
        links: {},
        components: [],
        diagnostics: [],
        budget: UNPRICED_BUDGET,
        stored: [],
      }),
    }).catch((e: unknown) => e)
    expect(broken).toBeInstanceOf(CommandError)
    expect((broken as Error).message).toContain('does not match the locked outputs')
  })

  it('refuses a lock written by a newer compiler even when there is nothing else to do', async () => {
    const lock = {
      version: 2,
      plugins: [],
      variants: {},
      compile: {droid: {enabled: true, inputs: 'sha256:' + '0'.repeat(64), compiler: COMPILER_VERSION + 1}},
    }
    await mkdir(join(dir(), '.crucible'), {recursive: true})
    await writeFile(lockPath(), JSON.stringify(lock, null, 2) + '\n')
    const error = await plan({plugins: []}).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(CommandError)
    expect((error as Error).message).toContain('upgrade forge')
  })

  it('does not repeat the upgrade line when a v2 lock gains a harness unit it never had', async () => {
    await writeHello()
    // First sync compiles droid only: the lock is v2 with no claude-code compile entry.
    await commit(await plan({compileSupport: {droid: COMPILE_SUPPORT.droid}}))
    const gained = await plan()
    expect(gained.report?.compile).toEqual([])
    const lock = JSON.parse(
      files(gained)
        .find((file) => file.path.endsWith('forge.lock'))!
        .content.toString(),
    )
    expect(lock.compile['claude-code']).toMatchObject({enabled: true, compiler: COMPILER_VERSION})
  })

  it('drops the compile entries and prunes the manifests when the last plugin is removed', async () => {
    await writeHello()
    await commit(await plan())
    const emptied = await plan({plugins: []})
    const lock = JSON.parse(
      files(emptied)
        .find((file) => file.path.endsWith('forge.lock'))!
        .content.toString(),
    )
    expect(lock.compile).toBeUndefined()
    expect(emptied.prune).toContain(join('.crucible', 'compile', 'droid.json'))
    expect(emptied.prune).toContain(join('.crucible', 'compile', 'claude-code.json'))
    expect(emptied.prune).toContain(join('.crucible', 'compile', '.gitignore'))
  })

  it('reports harnesses without compile support and still delivers the v0.8 bytes', async () => {
    await writeHello()
    const unsupported = await plan({compileSupport: {}})
    expect(unsupported.report?.compile).toEqual([
      {harness: 'claude-code', unsupported: true},
      {harness: 'droid', unsupported: true},
    ])
    const supported = await plan()
    // No manifests without compile support, and the delivered bytes are the same.
    expect(files(unsupported).some((file) => file.path.includes('compile'))).toBe(false)
    expect([...cacheFiles(unsupported).keys()].sort()).toEqual([...cacheFiles(supported).keys()].sort())
    for (const [path, content] of cacheFiles(unsupported)) expect(content).toEqual(cacheFiles(supported).get(path)!)
  })

  it('compile.enabled: false locks enabled: false and delivers byte-identical output', async () => {
    await writeHello()
    const disabled = await plan({compile: {enabled: false}})
    const lock = JSON.parse(
      files(disabled)
        .find((file) => file.path.endsWith('forge.lock'))!
        .content.toString(),
    )
    expect(lock.compile).toEqual({
      'claude-code': {enabled: false, compiler: COMPILER_VERSION},
      droid: {enabled: false, compiler: COMPILER_VERSION},
    })
    expect(files(disabled).some((file) => file.path.includes(join('compile')))).toBe(false)
    const enabled = await plan()
    expect([...cacheFiles(disabled).keys()].sort()).toEqual([...cacheFiles(enabled).keys()].sort())
    for (const [path, content] of cacheFiles(disabled)) expect(content).toEqual(cacheFiles(enabled).get(path)!)
  })

  it('prunes the manifest of a harness no longer compiled', async () => {
    await writeHello()
    await commit(await plan())
    const droidOnly = await plan({compileSupport: {droid: COMPILE_SUPPORT.droid}})
    expect(droidOnly.report?.compile).toEqual([{harness: 'claude-code', unsupported: true}])
    expect(droidOnly.prune).toEqual([join('.crucible', 'compile', 'claude-code.json')])
  })

  it('AC-2 produces identical manifests and locks across roots and a reordered plugins list', async () => {
    // planPlugins takes no telemetry input at all, so differing telemetry settings cannot enter the output.
    const zetaPlugin: PluginConfig = {name: 'zeta', source: {type: 'local', path: 'plugins/zeta'}}
    const write = (root: string) =>
      writeSourceTree(root, {
        'plugins/hello/plugin.json': pluginManifest('hello', '1.0.0'),
        'plugins/hello/skills/hello/SKILL.md': 'Hello\n',
        'plugins/zeta/plugin.json': pluginManifest('zeta', '2.0.0'),
        'plugins/zeta/skills/zeta/SKILL.md': 'Zeta\n',
      })
    const roots = [join(dir(), 'root-a'), join(dir(), 'root-b')]
    for (const root of roots) await write(root)
    const planIn = (root: string, plugins: PluginConfig[]) =>
      planPlugins({
        root,
        home: root,
        scope: 'project',
        plugins,
        enabled: new Set(['droid', 'claude-code']),
        hasExecutable: () => true,
      })
    const a = await planIn(roots[0], [helloPlugin, zetaPlugin])
    const b = await planIn(roots[1], [zetaPlugin, helloPlugin])
    const pick = (plan: PluginPlan, suffix: string) =>
      files(plan)
        .find((file) => file.path.endsWith(suffix))!
        .content.toString()
    for (const suffix of ['forge.lock', join('compile', 'droid.json'), join('compile', 'claude-code.json')])
      expect(pick(b, suffix)).toBe(pick(a, suffix))
  })
})

describe('planPlugins Droid install check', () => {
  const dir = useTmpDir('plugin-plan-install-check')
  const home = () => join(dir(), 'home')
  const plan = (scope: 'project' | 'user' = 'project') =>
    planPlugins({
      root: dir(),
      home: home(),
      scope,
      plugins: [{name: 'hello', source: {type: 'local', path: 'plugins/hello'}, scope}],
      enabled: new Set(['droid', 'claude-code']),
      hasExecutable: () => true,
    })
  const writeRecord = async (pluginId: string) => {
    const records = join(home(), '.factory', 'plugins', 'installed_plugins')
    await mkdir(records, {recursive: true})
    await writeFile(join(records, `${pluginId.replace('@', '-')}.json`), JSON.stringify({schemaVersion: 1, pluginId}))
  }
  const rendered = (result: PluginPlan) => {
    const lines: string[] = []
    const log = spyOn(console, 'log').mockImplementation((...args: unknown[]) => void lines.push(args.join(' ')))
    try {
      renderPluginReport(result.report!, false)
    } finally {
      log.mockRestore()
    }
    return lines.join('\n')
  }

  it('warns when Droid has not started under this home yet, and checks only Droid', async () => {
    await writeSourceTree(dir(), {'plugins/hello/plugin.json': pluginManifest('hello', '1.0.0')})
    const result = await plan()
    expect(result.report?.harnessInstalled).toEqual({droid: []})
    const text = rendered(result)
    const marketplace = result.report!.marketplace
    expect(text).toContain(`hello@${marketplace} is declared in Droid's settings but not installed yet`)
    expect(text).toContain('Start Droid, then run `forge sync --dry-run` to check again.')
    expect(text).not.toContain('Droid has installed it')
  })

  it('warns when Droid installed other plugins but not this one', async () => {
    await writeSourceTree(dir(), {'plugins/hello/plugin.json': pluginManifest('hello', '1.0.0')})
    const marketplace = (await plan()).report!.marketplace
    await writeRecord(`other@${marketplace}`)
    await writeRecord('hello@another-marketplace')
    const result = await plan()
    expect(result.report?.harnessInstalled).toEqual({droid: []})
    expect(rendered(result)).toContain(`hello@${marketplace} is declared in Droid's settings but not installed yet`)
  })

  it('confirms the install when Droid recorded it, and names --global in the user scope hint', async () => {
    await writeSourceTree(dir(), {'plugins/hello/plugin.json': pluginManifest('hello', '1.0.0')})
    expect(rendered(await plan('user'))).toContain('Start Droid, then run `forge sync --global --dry-run`')
    await writeRecord('hello@crucible-forge-user')
    const result = await plan('user')
    expect(result.report?.harnessInstalled).toEqual({droid: ['hello']})
    const text = rendered(result)
    expect(text).toContain('Droid has installed it')
    expect(text).not.toContain('not installed yet')
  })
})
