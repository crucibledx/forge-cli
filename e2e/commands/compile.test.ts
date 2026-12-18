/**
 * E2E tests for `forge compile`, the per-harness sync line and the compile health warnings (spec 0005 §10, §4).
 *
 * Covers AC-7 and AC-8, and the budget report lines of AC-12, AC-13 and AC-15.
 */

import {chmod, mkdir, readFile, symlink, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import Ajv2020 from 'ajv/dist/2020'
import {describe, expect, it} from 'bun:test'

import {buildConfigYaml, writeConfig, writeSourceTree} from '@e2e/fixtures'
import {HELLO_PLUGIN_V1, pluginManifest} from '@e2e/fixtures/plugin-packages'
import {createBareRepo, runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-compile')

const PLAN_ONLY = 'Plan only; nothing written. Run `forge sync` to apply.'
const SCHEMA = join(import.meta.dir, '..', '..', 'docs', 'schemas', 'compile-manifest.v1.json')

const skill = (name: string, description: string) => ({
  'SKILL.md': `---\nname: ${name}\ndescription: ${description}\n---\n\nBody of ${name}.\n`,
})

const helloPlugin = (body = 'Hello') => ({
  'plugin.json': pluginManifest('hello', '1.0.0'),
  skills: {hello: {'SKILL.md': `---\nname: hello\ndescription: Say hello.\n---\n\n${body}\n`}},
})

const pluginEntry = (source: string) => `plugins:\n  - name: hello\n    source: ${source}\n`

/** A project with one local plugin for the given harnesses; HOME is a directory of the test's own. */
async function setup(harnesses = ['droid'], extraConfig = '') {
  const dir = getDir()
  const proj = join(dir, 'proj')
  const home = join(dir, 'home')
  const plugin = join(dir, 'plugin')
  await mkdir(home, {recursive: true})
  await writeSourceTree(plugin, helloPlugin())
  await writeConfig(
    proj,
    buildConfigYaml({assistants: harnesses}) +
      pluginEntry(`{type: local, path: ${JSON.stringify(plugin)}}`) +
      extraConfig,
  )
  const run = (command: string, args: string[] = [], env: Record<string, string> = {}) =>
    runCommand(proj, command, args, {HOME: home, ...env})
  return {dir, proj, home, plugin, run, compile: (...args: string[]) => run('compile', args)}
}

/** Seeds loose skills in a harness's own directory: what the foreign-listing scan reads. */
async function seedSkills(base: string, entries: Record<string, string>) {
  for (const [name, description] of Object.entries(entries))
    await writeSourceTree(join(base, name), skill(name, description))
}

describe('forge compile writes nothing (AC-7)', () => {
  it('plans an uncached local plugin, then a changed one, without touching the project or home', async () => {
    const {dir, plugin, run, compile} = await setup(['droid', 'claude-code'])
    const before = await snapshot(dir)
    for (const args of [[], ['--check'], ['--json', '--harness', 'droid'], ['--explain', 'hello/skill/hello']])
      await compile(...args)
    expect(await snapshot(dir)).toEqual(before)

    expect((await run('sync')).exitCode).toBe(0)
    await writeFile(join(plugin, 'skills', 'hello', 'SKILL.md'), '---\nname: hello\ndescription: Changed.\n---\n')
    const synced = await snapshot(dir)
    const changed = await compile('--check')
    expect(changed.exitCode).toBe(1)
    expect(changed.output).toContain('hello: would relock (local content changed)')
    expect(await snapshot(dir)).toEqual(synced)
  })

  it('reports a plugin another marketplace already enables instead of refusing, as only sync enables it', async () => {
    const {dir, home, compile} = await setup(['droid'])
    await mkdir(join(home, '.factory'), {recursive: true})
    await writeFile(join(home, '.factory/settings.json'), '{"enabledPlugins": {"hello@factory-loop": true}}\n')
    const before = await snapshot(dir)
    const refusal = 'would make Droid load two copies'
    for (const args of [[], ['--json'], ['--explain', 'hello/skill/hello']]) {
      const {exitCode, output} = await compile(...args)
      expect([args, exitCode, output]).toEqual([args, 0, expect.not.stringContaining(refusal)])
    }
    // Nothing is locked yet, so --check fails for that reason alone.
    const check = await compile('--check')
    expect(check.output).toContain('hello: not in the lock yet')
    expect(check.output).not.toContain(refusal)
    expect(await snapshot(dir)).toEqual(before)
  })

  it('resolves an uncached git source into temporary storage only', async () => {
    const dir = getDir()
    const proj = join(dir, 'proj')
    const home = join(dir, 'home')
    await mkdir(home, {recursive: true})
    const repo = await createBareRepo(dir, HELLO_PLUGIN_V1)
    await writeConfig(
      proj,
      buildConfigYaml({assistants: ['droid']}) +
        pluginEntry(`{type: git, url: ${JSON.stringify(repo)}, path: plugins/hello, ref: main}`),
    )
    const before = await snapshot(dir)
    const result = await runCommand(proj, 'compile', [], {HOME: home})
    expect(result.exitCode).toBe(0)
    expect(result.stdout).toContain('components: 1 listed, 0 deferred, 0 pruned, 0 invalid')
    expect(await snapshot(dir)).toEqual(before)
  })
})

describe('forge compile report (AC-7)', () => {
  it('starts with the plan-only line and reports each harness', async () => {
    const {compile} = await setup(['droid', 'claude-code'])
    const result = await compile()
    expect(result.exitCode).toBe(0)
    const lines = result.stdout.split('\n')
    expect(lines[0]).toBe(PLAN_ONLY)
    expect(lines.slice(1, 8).map((line) => line.trim())).toEqual([
      'droid (project scope):',
      'components: 1 listed, 0 deferred, 0 pruned, 0 invalid',
      'skills listing: forge 18 chars (1 entry), budget 9,500',
      "outside forge's plugins: 0 chars (0 entries, read-only scan of the harness's own directories)",
      'total 18 of the measured cap of about 15,000 chars',
      'droids listing: forge 0 chars (0 entries), budget 9,000',
      "outside forge's plugins: 0 chars (0 entries, read-only scan of the harness's own directories)",
    ])
    expect(result.stdout).toContain('claude-code (project scope):')
    expect(result.stdout).toContain('skills and commands listing: forge 25 chars (1 entry), budget off')
    expect(result.stdout).toContain('measured cap: unknown; run /context in Claude Code to see the whole listing')
    expect(result.stdout).toContain('diagnostics: none')
  })

  it('--json puts the plan-only line on stderr and a schema-valid manifest on stdout', async () => {
    const {compile, run, proj} = await setup(['droid', 'claude-code'])
    const result = await compile('--json', '--harness', 'claude-code')
    expect(result.exitCode).toBe(0)
    expect(result.stderr.split('\n')[0]).toBe(PLAN_ONLY)
    const manifest: unknown = JSON.parse(result.stdout)
    const validate = new Ajv2020({allErrors: true, strict: false}).compile(JSON.parse(await readFile(SCHEMA, 'utf8')))
    expect(validate(manifest)).toBe(true)
    expect(manifest).toMatchObject({harness: 'claude-code', scope: 'project'})

    // The document is the manifest sync then writes, byte for byte.
    expect((await run('sync')).exitCode).toBe(0)
    expect(await readFile(join(proj, '.crucible', 'compile', 'claude-code.json'), 'utf8')).toBe(result.stdout)

    const both = await compile('--json')
    expect(both.exitCode).toBe(1)
    expect(both.stdout).toBe('')
    expect(both.stderr).toContain('--json prints one manifest document')
  })

  it('--explain prints the status, reason chain and remedy', async () => {
    const {compile} = await setup()
    const result = await compile('--explain', 'hello/skill/hello')
    expect(result.exitCode).toBe(0)
    expect(result.stdout.split('\n')[0]).toBe(PLAN_ONLY)
    expect(result.output).toContain('hello/skill/hello (droid, project scope): listed')
    expect(result.output).toContain('reasons: none; no compile pass changed this component')
    expect(result.output).toContain('remedy: nothing to do; the harness lists it')
  })

  it('--scope user plans the user config from any directory', async () => {
    const dir = getDir()
    const home = join(dir, 'home')
    await writeSourceTree(join(dir, 'plugin'), helloPlugin())
    await writeConfig(
      home,
      buildConfigYaml({assistants: ['droid']}) +
        pluginEntry(`{type: local, path: ${JSON.stringify(join(dir, 'plugin'))}}`),
    )
    await mkdir(join(dir, 'elsewhere'), {recursive: true})
    const result = await runCommand(join(dir, 'elsewhere'), 'compile', ['--scope', 'user'], {HOME: home})
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('droid (user scope):')
  })
})

describe('forge compile --check (AC-7)', () => {
  it('exits 1 before the first sync and on config drift, 0 when the plan matches the lock', async () => {
    const {proj, plugin, run, compile} = await setup()
    const fresh = await compile('--check')
    expect(fresh.exitCode).toBe(1)
    expect(fresh.output).toContain('the plan differs from the lock (.crucible/forge.lock)')
    expect(fresh.output).toContain('hello: not in the lock yet')

    expect((await run('sync')).exitCode).toBe(0)
    const clean = await compile('--check')
    expect(clean.exitCode).toBe(0)
    expect(clean.output).toContain('Check passed')

    await writeConfig(
      proj,
      buildConfigYaml({assistants: ['droid']}) +
        pluginEntry(`{type: local, path: ${JSON.stringify(plugin)}}`) +
        'compile:\n  priority: [hello]\n',
    )
    const drifted = await compile('--check')
    expect(drifted.exitCode).toBe(1)
    expect(drifted.output).toContain('droid: would recompile: the compile config changed')
  })

  it('fails a measured-cap overrun only with --strict-cap; health warns about it', async () => {
    const {home, run, compile} = await setup()
    expect((await run('sync')).exitCode).toBe(0)
    // 16 loose skills of about 1,000 chars each push Droid's skills listing past its measured cap of 15,000.
    await seedSkills(
      join(home, '.factory', 'skills'),
      Object.fromEntries(Array.from({length: 16}, (_, index) => [`loose-${index}`, 'x'.repeat(1_000)])),
    )
    const report = await compile('--check')
    expect(report.exitCode).toBe(0)
    expect(report.output).toContain('exceeds the measured cap of about 15,000')
    const strict = await compile('--check', '--strict-cap')
    expect(strict.exitCode).toBe(1)
    expect(strict.output).toContain('droid skills listing exceeds its measured cap (--strict-cap)')
    const health = await run('health')
    expect(health.output).toContain('droid skills listing is 16,')
    expect(health.output).toContain('over the measured cap of about 15,000')
  })
})

describe('foreign listing (AC-8)', () => {
  it('reports the cost of seeded ~/.factory/skills and .claude/skills next to forge share', async () => {
    const {home, proj, compile} = await setup(['droid', 'claude-code'])
    await seedSkills(join(home, '.factory', 'skills'), {mine: 'My own loose skill.'})
    await seedSkills(join(proj, '.claude', 'skills'), {team: 'A team skill.', docs: 'Docs.'})
    const result = await compile()
    expect(result.exitCode).toBe(0)
    // droid: mine (4) + 3 + 19; claude-code: team (4) + 4 + 13 and docs (4) + 4 + 5.
    expect(result.output).toContain("outside forge's plugins: 26 chars (1 entry,")
    expect(result.output).toContain('total 44 of the measured cap of about 15,000 chars')
    expect(result.output).toContain("outside forge's plugins: 34 chars (2 entries,")
  })

  it('compiles identical output with and without foreign skills present', async () => {
    const {dir, home, proj, run, compile} = await setup(['droid', 'claude-code'])
    // --strict-cap makes --json run the foreign scan too, so the comparison covers it.
    const manifests = async () => [
      (await compile('--json', '--harness', 'droid', '--check', '--strict-cap')).stdout,
      (await compile('--json', '--harness', 'claude-code', '--check', '--strict-cap')).stdout,
    ]
    const clean = await manifests()
    await seedSkills(join(home, '.factory', 'skills'), {mine: 'Mine.'})
    await seedSkills(join(proj, '.claude', 'skills'), {team: 'Team.'})
    await seedSkills(join(home, '.claude', 'skills'), {own: 'Own.'})
    expect(await manifests()).toEqual(clean)

    expect((await run('sync')).exitCode).toBe(0)
    const other = await setup(['droid', 'claude-code'])
    await writeConfig(
      other.proj,
      buildConfigYaml({assistants: ['droid', 'claude-code']}) +
        pluginEntry(`{type: local, path: ${JSON.stringify(join(dir, 'plugin'))}}`),
    )
    expect((await other.run('sync')).exitCode).toBe(0)
    const read = (root: string, path: string) => readFile(join(root, '.crucible', path), 'utf8')
    for (const path of ['compile/droid.json', 'compile/claude-code.json'])
      expect(await read(proj, path)).toBe(await read(other.proj, path))
    const lock = JSON.parse(await read(proj, 'forge.lock'))
    const otherLock = JSON.parse(await read(other.proj, 'forge.lock'))
    expect(lock.variants).toEqual(otherLock.variants)
    expect(lock.plugins[0].outputs).toEqual(otherLock.plugins[0].outputs)
  })
})

describe('forge sync per-harness line (AC-7)', () => {
  it('prints counts, forge listing share and the guardian state per compiled harness', async () => {
    const {run} = await setup(['droid', 'claude-code'])
    const result = await run('sync')
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('droid: 1 listed, 0 deferred (18/9,500 chars), guardian off')
    expect(result.output).toContain('claude-code: 1 listed, 0 deferred (25 chars), guardian off')
  })
})

describe('budget and defer through the CLI (AC-12, AC-13, AC-15)', () => {
  const tight = 'compile:\n  harnesses:\n    droid: {skills: 10}\n  defer: [missing/**]\n'

  it('forge compile reports the deferral, the priority hint and unmatched config entries', async () => {
    const {compile} = await setup(['droid'], tight)
    const result = await compile()
    expect(result.exitCode).toBe(0)
    const lines = result.stdout.split('\n').map((line) => line.trim())
    expect(lines).toContain('components: 0 listed, 1 deferred, 0 pruned, 0 invalid')
    expect(lines).toContain('skills listing: forge 0 chars (0 entries), budget 10')
    expect(lines).toContain(
      'droid: most deferred skills come from hello (1). To list a plugin first, add it to compile.priority, for example:',
    )
    expect(lines).toContain('priority: [hello]   # under compile:')
    expect(lines).toContain('warning config-unmatched: compile.defer entry `missing/**` matches nothing in this unit')

    const explained = await compile('--explain', 'hello/skill/hello')
    expect(explained.output).toContain('1. over budget: costs 18 characters, 10 of the 10-character skills budget left')
  })

  it('forge sync installs the deferred skill with disable-model-invocation and prints the hint', async () => {
    const {proj, run} = await setup(['droid'], tight)
    const result = await run('sync')
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('droid: 0 listed, 1 deferred (0/10 chars), guardian off')
    expect(result.output).toContain('droid: most deferred skills come from hello (1).')
    const [installed] = await Array.fromAsync(
      new Bun.Glob('.crucible/plugins/hello/*/droid/skills/hello/SKILL.md').scan({cwd: proj, dot: true}),
    )
    expect(installed).toBeDefined()
    const content = await readFile(join(proj, installed), 'utf8')
    expect(content).toContain('disable-model-invocation: true')
    expect(content).toContain('Hello')
  })
})
/** A PATH holding only what the test plants, plus the ps the framework's cleanup probe spawns on POSIX. */
async function pathFixture(dir: string, forge: boolean): Promise<string> {
  await mkdir(dir, {recursive: true})
  if (forge) {
    if (process.platform === 'win32') await writeFile(join(dir, 'forge.exe'), '')
    else {
      await writeFile(join(dir, 'forge'), '#!/bin/sh\nexit 0\n')
      await chmod(join(dir, 'forge'), 0o755)
    }
  }
  if (process.platform !== 'win32') {
    const ps = Bun.which('ps')
    if (ps === null) throw new Error('ps is not on the test PATH; the framework cleanup probe needs it')
    await symlink(ps, join(dir, 'ps'))
  }
  return dir
}

describe('forge health compile warnings (AC-7)', () => {
  it('warns about a listing over its cap with compile disabled, without the PATH warning', async () => {
    const {home, run} = await setup(['droid'], 'compile:\n  enabled: false\n')
    await seedSkills(
      join(home, '.factory', 'skills'),
      Object.fromEntries(Array.from({length: 16}, (_, index) => [`loose-${index}`, 'x'.repeat(1_000)])),
    )
    expect((await run('sync')).exitCode).toBe(0)
    const result = await run('health', [], {PATH: await pathFixture(join(home, '..', 'no-forge'), false)})
    expect(result.output).toContain('droid skills listing is 16,')
    expect(result.output).not.toContain('is not on PATH')
  })

  it('warns when forge is not on PATH only once a compile guardian is installed (spec 0005 §10)', async () => {
    const {dir, proj, run} = await setup()
    const missing = await pathFixture(join(dir, 'no-forge'), false)
    const present = await pathFixture(join(dir, 'with-forge'), true)
    expect((await run('health', [], {PATH: missing})).output).not.toContain('is not on PATH')

    // A compiled plugin alone installs no guardian: the sync report says "guardian off".
    expect((await run('sync')).exitCode).toBe(0)
    expect((await run('health', [], {PATH: missing})).output).not.toContain('is not on PATH')

    // The guardian is the lock's generated package, delivered to a harness.
    const lockPath = join(proj, '.crucible', 'forge.lock')
    const lock = JSON.parse(await readFile(lockPath, 'utf8'))
    lock.plugins.push({
      name: 'crucible-guardian-project',
      version: '1.0.0',
      source: {type: 'generated'},
      contentHash: '0'.repeat(64),
      outputs: {droid: '0'.repeat(64)},
    })
    await writeFile(lockPath, JSON.stringify(lock, null, 2) + '\n')
    const warned = await run('health', [], {PATH: missing})
    expect(warned.exitCode).toBe(0)
    expect(warned.output).toContain('`forge` is not on PATH: a compile guardian runs `forge` from harness hooks')
    expect((await run('health', [], {PATH: present})).output).not.toContain('is not on PATH')
  })
})
