/**
 * E2E tests for Codex as a plugin delivery target in `forge sync` and `forge status` (spec 0008, part A1).
 *
 * Covers the CLI halves of AC-2 (scope gate), AC-8 (outputs.codex and the cache hit), AC-9 (no Codex, no change) and
 * AC-24 (the interim activation line is gone).
 */

import {existsSync} from 'node:fs'
import {appendFile, mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import {describe, expect, it} from 'bun:test'

import {hashDelivered} from '@domain/plugins'
import {buildConfigYaml, writeConfig} from '@e2e/fixtures'
import {CODEX_TARGET_DIR, fixtureFiles, NATIVE_CODEX_DIR} from '@e2e/fixtures/plugin-packages'
import {runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-sync-codex')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
const count = (text: string, part: string) => text.split(part).length - 1

const PER_PLUGIN =
  '    Codex: plugins are delivered at user scope only; move codex-target to ~/.crucible/forge.config.yaml'
const DEFAULTED = 'Codex: project plugins are not delivered (user scope only)'
const INTERIM = 'Codex activation arrives in a later release'

const plugin = (extra = '') =>
  `plugins:\n  - name: codex-target\n    source: {type: local, path: ${JSON.stringify(CODEX_TARGET_DIR)}}\n${extra}`

/** A project or user config for `harnesses` with codex-target, and a HOME of its own. */
async function setup(harnesses: string[], extra = '') {
  const dir = getDir()
  const home = join(dir, 'home')
  const proj = join(dir, 'proj')
  await mkdir(home, {recursive: true})
  const yaml = buildConfigYaml({assistants: harnesses}) + plugin(extra)
  await writeConfig(proj, yaml)
  await writeConfig(home, yaml)
  return {
    home,
    proj,
    project: (command: string, ...args: string[]) => runCommand(proj, command, args, {HOME: home}),
    user: (command: string, ...args: string[]) =>
      runCommand(home, '--global', [command, ...args], {HOME: home, CODEX_HOME: join(home, '.codex')}),
    userEnv: (env: Record<string, string>, command: string, ...args: string[]) =>
      runCommand(home, '--global', [command, ...args], {HOME: home, CODEX_HOME: join(home, '.codex'), ...env}),
  }
}

describe('0008-AC-2 scope gate', () => {
  it('a project plugin listing codex gets the per-plugin line, no Codex tree and no Codex lock output', async () => {
    const {home, proj, project} = await setup(['droid', 'codex'], '    harnesses: [droid, codex]\n')
    for (const args of [['--dry-run'], []]) {
      const result = await project('sync', ...args)
      expect(result.exitCode).toBe(0)
      expect(count(result.output, PER_PLUGIN)).toBe(1)
      expect(result.output).not.toContain(DEFAULTED)
      expect(result.output).not.toContain(INTERIM)
    }
    const lockText = await readFile(join(proj, '.crucible/forge.lock'), 'utf8')
    expect(Object.keys(JSON.parse(lockText).plugins[0].outputs)).toEqual(['droid'])
    expect(lockText).not.toContain('user-scope-only')
    expect(existsSync(join(proj, '.crucible/plugins/codex-target/1.0.0/codex'))).toBe(false)
    expect(existsSync(join(home, '.crucible/forge/marketplaces/codex'))).toBe(false)
  })

  it('a defaulted project plugin prints the default-target line once in the plan and status, never in the report', async () => {
    const {proj, project} = await setup(['droid', 'codex'])
    const plan = await project('sync', '--dry-run')
    expect(plan.exitCode).toBe(0)
    expect(count(plan.output, DEFAULTED)).toBe(1)
    expect(plan.output).not.toContain(PER_PLUGIN)
    const report = await project('sync')
    expect(report.exitCode).toBe(0)
    expect(report.output).not.toContain(DEFAULTED)
    expect(report.output).not.toContain(PER_PLUGIN)
    expect(await readFile(join(proj, '.crucible/forge.lock'), 'utf8')).not.toContain('codex/')
    const status = await project('status')
    expect(status.exitCode).toBe(0)
    expect(count(status.output, DEFAULTED)).toBe(1)
  })
})

describe('0008-AC-8, AC-24 user-scope delivery to Codex', () => {
  it('locks outputs.codex as the hash of the cached Codex tree, reproduces it on a cache hit, and has no interim line', async () => {
    const {home, user} = await setup(['droid', 'codex'])
    const first = await user('sync')
    expect(first.exitCode).toBe(0)
    expect(first.output).not.toContain(INTERIM)
    expect(first.output).toContain('compile is not supported for codex yet')
    const lockPath = join(home, '.crucible/forge/forge.lock')
    const lockText = await readFile(lockPath, 'utf8')
    const [entry] = JSON.parse(lockText).plugins
    const tree = join(home, '.crucible/forge/plugins/codex-target/1.0.0/codex')
    const files = fixtureFiles(tree)
    expect(files.map((file) => file.path)).toContain('.codex-plugin/plugin.json')
    expect(entry.outputs.codex).toBe(hashDelivered({plugin: files}))
    expect(entry.emitted?.codex).toBeUndefined()

    const cached = await snapshot(join(home, '.crucible/forge/plugins'))
    const second = await user('sync')
    expect(second.exitCode).toBe(0)
    expect(second.output).not.toContain('resolved and locked')
    expect(second.output).not.toContain(INTERIM)
    expect(await readFile(lockPath, 'utf8')).toBe(lockText)
    expect(await snapshot(join(home, '.crucible/forge/plugins'))).toEqual(cached)
  })

  it('0008-AC-9 a user config without codex prints only the com.openai/ line and writes no Codex tree', async () => {
    const {home, user} = await setup(['droid'])
    const result = await user('sync')
    expect(result.exitCode).toBe(0)
    expect(result.output.split('\n').filter((line) => line.includes('Codex'))).toEqual([
      '        dropped file com.openai/: Codex extension folder, delivered to Codex only',
    ])
    expect(existsSync(join(home, '.crucible/forge/plugins/codex-target/1.0.0/codex'))).toBe(false)
    expect(Object.keys((await readJson(join(home, '.crucible/forge/forge.lock'))).plugins[0].outputs)).toEqual([
      'droid',
    ])
  })
})

describe('0008-AC-7 the Codex-only root in a sync', () => {
  const ROOT = '.crucible/forge/marketplaces/codex'

  it('copies each Codex tree, survives a forced rollback, and forge status checks it', async () => {
    const {home, user, userEnv} = await setup(['droid', 'codex'])
    expect((await user('sync')).exitCode).toBe(0)
    const root = join(home, ROOT)
    expect(fixtureFiles(join(root, 'codex-target/1.0.0'))).toEqual(
      fixtureFiles(join(home, '.crucible/forge/plugins/codex-target/1.0.0/codex')),
    )
    expect(existsSync(join(home, '.crucible/forge/plugins/.agents'))).toBe(false)
    const before = await snapshot(root)

    const second = `  - name: native-codex\n    source: {type: local, path: ${JSON.stringify(NATIVE_CODEX_DIR)}}\n`
    await writeConfig(home, buildConfigYaml({assistants: ['droid', 'codex']}) + plugin() + second)
    const failed = await userEnv({FORGE_TEST_FAIL_COMMIT: '.crucible/sync-state.json'}, 'sync')
    expect(failed.exitCode).toBe(1)
    expect(failed.output).toContain(`${ROOT}/native-codex/1.2.0/.codex-plugin/plugin.json`)
    expect(failed.output).toContain('Rollback complete')
    expect(await snapshot(root)).toEqual(before)

    expect((await user('sync')).exitCode).toBe(0)
    expect((await readJson(join(root, '.agents/plugins/marketplace.json'))).plugins).toEqual([
      {name: 'codex-target', source: {source: 'local', path: './codex-target/1.0.0'}},
      {name: 'native-codex', source: {source: 'local', path: './native-codex/1.2.0'}},
    ])
    const clean = await user('status')
    expect(clean.exitCode).toBe(0)
    expect(clean.output).not.toContain(ROOT)

    const catalogPath = join(root, '.agents/plugins/marketplace.json')
    const catalog = await readFile(catalogPath, 'utf8')
    const catalogDrift = `~/${ROOT}/.agents/plugins/marketplace.json does not match the lock`
    const parsed = JSON.parse(catalog)
    const extra = {name: 'unlocked', source: {source: 'local', path: './unlocked/1.0.0'}}
    for (const edited of [
      {...parsed, name: 'renamed'},
      {...parsed, plugins: [...parsed.plugins, extra]},
      {...parsed, plugins: [...parsed.plugins, parsed.plugins[0]]},
      {...parsed, plugins: [...parsed.plugins, 'malformed']},
    ]) {
      await writeFile(catalogPath, JSON.stringify(edited, null, 2) + '\n')
      expect(count((await user('status')).output, catalogDrift)).toBe(1)
    }
    // Neither entry order nor key order carries meaning.
    const [first, ...rest] = parsed.plugins
    for (const plugins of [parsed.plugins.toReversed(), [{source: first.source, name: first.name}, ...rest]]) {
      await writeFile(catalogPath, JSON.stringify({...parsed, plugins}, null, 2) + '\n')
      expect((await user('status')).output).not.toContain(catalogDrift)
    }
    await writeFile(catalogPath, catalog)

    await appendFile(join(root, 'codex-target/1.0.0/skills/review/SKILL.md'), 'edited\n')
    const drifted = await user('status')
    expect(drifted.output).toContain(`~/${ROOT}/codex-target/1.0.0 does not match the lock`)
    expect(drifted.output).not.toContain(catalogDrift)
  })
})

describe('docs/plugins.md Known differences for Codex (spec 0008 §4, §7)', () => {
  it('has a row for each hook line text', async () => {
    const doc = await readFile(join(import.meta.dir, '../../../docs/plugins.md'), 'utf8')
    const section = doc.slice(doc.indexOf('### Known differences for Codex'))
    expect(doc).toContain('## Deliver to Codex')
    for (const text of [
      'commandRegex not carried; the hook runs for every command',
      'Codex does not run <event> hooks',
      'Codex does not run hook handlers of type "<type>"',
      `mcp_tool calls server "<server>"; check that Codex names the plugin's server that way`,
      '<name> is not a known Codex tool name; check that it matches',
    ])
      expect(section).toContain(text)
  })

  it('has a row for each MCP line text', async () => {
    const doc = await readFile(join(import.meta.dir, '../../../docs/plugins.md'), 'utf8')
    const section = doc.slice(doc.indexOf('### Known differences for Codex'), doc.indexOf('### What forge runs'))
    for (const text of [
      'Codex does not support SSE servers',
      "env <key> holds a path relative to the server's working directory",
      "env <key>: Codex does not expand ${…}; set it in Codex's environment",
      'url: Codex does not expand ${…}',
      'header <header>: Codex does not expand ${…}',
      'OAuth <key> not carried; Codex registers its own client',
      'Codex does not set CLAUDE_PLUGIN_DATA for MCP servers',
      '<key> not carried',
    ])
      expect(section).toContain(text)
  })
})

describe('0008-AC-23 docs for Codex delivery', () => {
  const read = async (path: string) =>
    (await readFile(join(import.meta.dir, '../../../', path), 'utf8')).replace(/\s+/g, ' ')

  it('docs/plugins.md has the five Deliver to Codex subsections, the skill-listing row and the downgrade text', async () => {
    const doc = await read('docs/plugins.md')
    const section = doc.slice(doc.indexOf('## Deliver to Codex'))
    const headings = [
      '### Enable Codex',
      '### What Codex receives',
      '### Known differences for Codex',
      '### What forge runs',
      '### Leave Codex',
    ]
    const at = headings.map((heading) => section.indexOf(heading))
    expect(at.every((index) => index > 0)).toBe(true)
    expect(at).toEqual([...at].sort((a, b) => a - b))
    expect(section).toContain('codex.exe')
    expect(section).toContain("npm's `codex.cmd`")
    expect(section).toContain('runs the `codex.exe` the npm package bundles directly')
    expect(section).toContain('Other `.cmd` or `.bat` shims are unsupported')
    expect(section).toMatch(/\| Skill listing over Codex's budget \| May list plugin skills after project skills/)
    for (const text of ['CODEX_HOME', 'IDE extension', 'desktop app', 'again after a hook script changes', 'retries'])
      expect(section).toContain(text)
    expect(section).toContain(
      "Before downgrading below v0.10.0, remove `codex` from the plugins' harnesses and run `forge sync --global` until it runs no Codex command.",
    )
  })

  it("README's harness table has the Codex row and specs 0003 and 0005 carry the user-scope note", async () => {
    expect(await read('README.md')).toMatch(/\| \*\*Codex\*\* \| plugins, user scope \|/)
    const note = 'Amended by 0008: Codex plugins are delivered at user scope under $CODEX_HOME.'
    for (const spec of ['specs/0003-plugin-packages-and-delivery.md', 'specs/0005-compile-and-guardian.md'])
      expect(await read(spec)).toContain(note)
  })
})
