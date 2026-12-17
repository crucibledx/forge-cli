/**
 * E2E tests for native plugin sources in `forge plugin validate` and `forge sync` (spec 0006).
 *
 * Covers AC-7 (#108), the e2e halves of AC-4, AC-15, AC-17 and AC-21.
 */

import {readdirSync} from 'node:fs'
import {mkdir, readFile} from 'node:fs/promises'
import {join, relative} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import {describe, expect, it} from 'bun:test'

import {buildConfigYaml, writeConfig} from '@e2e/fixtures'
import {CRUCIBLE_LOOP_DIR, CRUCIBLE_LOOP_GIT, NATIVE_CLAUDE_DIR} from '@e2e/fixtures/plugin-packages'
import {createBareRepo, runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-sync-native')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
const files = (root: string) =>
  readdirSync(root, {recursive: true, withFileTypes: true})
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort()
/** Frontmatter and body of a Markdown file; the body is everything after the closing `---` line. */
const split = (text: string) => {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text)
  return match ? {frontmatter: match[1], body: text.slice(match[0].length)} : {frontmatter: '', body: text}
}

const LAYOUT_LINES = [
  '  layout: droid (.factory-plugin/plugin.json), read in place',
  '    droids/ → Droid droids, Claude Code agents',
  '  Portability for claude-code:',
]
const INTERIM_LINES = [
  'approximated agent verifier: tool names not mapped: Read, Grep, Glob, LS, Execute',
  'dropped hook PreToolUse/Execute: tool-name mapping arrives with forge-cli#115 part 2',
]

/** A project syncing crucible-loop to Droid and Claude Code from `source`, with a HOME of its own. */
async function setup(source: string, extra = '', name = 'project') {
  const dir = join(getDir(), name)
  const proj = join(dir, 'proj')
  const home = join(dir, 'home')
  await mkdir(home, {recursive: true})
  await writeConfig(
    proj,
    buildConfigYaml({assistants: ['droid', 'claude-code']}) +
      `plugins:\n  - name: crucible-loop\n    source: ${source}\n` +
      extra,
  )
  const cache = join(proj, '.crucible', 'plugins')
  /** The tree a harness installs, from the catalog forge wrote for it. */
  const tree = async (catalog: '.factory-plugin' | '.claude-plugin') => {
    const {plugins} = await readJson(join(cache, catalog, 'marketplace.json'))
    expect(plugins.map((plugin: {name: string}) => plugin.name)).toEqual(['crucible-loop'])
    return join(cache, plugins[0].source)
  }
  return {dir, proj, home, cache, tree, sync: (...args: string[]) => runCommand(proj, 'sync', args, {HOME: home})}
}
const local = (path: string) => `{type: local, path: ${JSON.stringify(path)}}`

describe('forge plugin validate on native layouts (AC-7, AC-15)', () => {
  it('accepts crucible-loop with the droid layout lines and never asks for plugin.json', async () => {
    const result = await runCommand(getDir(), 'plugin', ['validate', CRUCIBLE_LOOP_DIR])
    expect(result.exitCode).toBe(0)
    const lines = result.output.split('\n')
    const at = lines.indexOf('  ✓ Plugin crucible-loop@0.1.0 is valid')
    expect(lines.slice(at + 1, at + 1 + LAYOUT_LINES.length)).toEqual(LAYOUT_LINES)
    for (const line of INTERIM_LINES) expect(result.output).toContain(`    ${line}`)
    expect(result.output).not.toContain('plugin.json: missing')
    expect(
      JSON.parse((await runCommand(getDir(), 'plugin', ['validate', CRUCIBLE_LOOP_DIR, '--json'])).stdout),
    ).toMatchObject({valid: true, name: 'crucible-loop', layout: 'droid', manifestPath: '.factory-plugin/plugin.json'})
  })

  it('prints the claude-code layout and each remapped path for native-claude', async () => {
    const result = await runCommand(getDir(), 'plugin', ['validate', NATIVE_CLAUDE_DIR])
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(
      [
        '  layout: claude-code (.claude-plugin/plugin.json), read in place',
        '    droids/ → Droid droids only',
        '    mcp.json → .mcp.json, Droid only',
      ].join('\n'),
    )
  })
})

describe('forge sync installs crucible-loop (AC-7, #108)', () => {
  it('from a local path into both harnesses; a second sync with the cache kept changes nothing (AC-4)', async () => {
    const {proj, cache, tree, sync} = await setup(local(CRUCIBLE_LOOP_DIR))
    const first = await sync()
    expect(first.exitCode).toBe(0)
    expect(first.output).toContain('crucible-loop (droid layout) 0.1.0: resolved and locked')
    for (const line of INTERIM_LINES) expect(first.output).toContain(`        ${line}`)

    const droid = await readJson(join(proj, '.factory/settings.local.json'))
    const claude = await readJson(join(proj, '.claude/settings.local.json'))
    const [marketplace] = Object.keys(droid.extraKnownMarketplaces)
    expect(droid.enabledPlugins).toEqual({[`crucible-loop@${marketplace}`]: true})
    expect(claude.enabledPlugins).toEqual({[`crucible-loop@${marketplace}`]: true})
    expect(files(await tree('.claude-plugin'))).toContain('.claude-plugin/plugin.json')

    // Defaults: bodies, bundled files and droids byte-identical; frontmatter differs only by listed edits.
    const droidTree = await tree('.factory-plugin')
    const manifest = await readJson(join(proj, '.crucible/compile/droid.json'))
    const edited = new Set(
      manifest.components
        .filter((row: {diagnostics: unknown[]}) => row.diagnostics.length)
        .map((row: {id: string}) => row.id),
    )
    const skills = files(join(CRUCIBLE_LOOP_DIR, 'skills'))
    expect(files(join(droidTree, 'skills'))).toEqual(skills)
    for (const path of skills) {
      const [source, delivered] = await Promise.all(
        [CRUCIBLE_LOOP_DIR, droidTree].map((root) => readFile(join(root, 'skills', path), 'utf8')),
      )
      if (!path.endsWith('/SKILL.md')) expect([path, delivered]).toEqual([path, source])
      else {
        expect([path, split(delivered).body]).toEqual([path, split(source).body])
        if (delivered !== source) expect(edited).toContain(`crucible-loop/skill/${path.split('/')[0]}`)
      }
    }
    // AC-17: droids, the verifier with Droid tool names included, reach Droid byte-identical.
    for (const path of files(join(CRUCIBLE_LOOP_DIR, 'droids')))
      expect(await readFile(join(droidTree, 'agents', path), 'utf8')).toBe(
        await readFile(join(CRUCIBLE_LOOP_DIR, 'droids', path), 'utf8'),
      )

    const lock = await readFile(join(proj, '.crucible/forge.lock'), 'utf8')
    const cached = await snapshot(cache)
    const second = await sync()
    expect(second.exitCode).toBe(0)
    expect(second.output).not.toContain('resolved and locked')
    expect(await readFile(join(proj, '.crucible/forge.lock'), 'utf8')).toBe(lock)
    expect(await snapshot(cache)).toEqual(cached)
  })

  it('with compile.enabled: false, the Droid tree is the source skills and droids byte for byte', async () => {
    const {tree, sync} = await setup(local(CRUCIBLE_LOOP_DIR), 'compile:\n  enabled: false\n')
    expect((await sync()).exitCode).toBe(0)
    const droidTree = await tree('.factory-plugin')
    for (const [delivered, source] of [
      ['skills', 'skills'],
      ['agents', 'droids'],
    ]) {
      expect(files(join(droidTree, delivered))).toEqual(files(join(CRUCIBLE_LOOP_DIR, source)))
      for (const path of files(join(CRUCIBLE_LOOP_DIR, source)))
        expect(await readFile(join(droidTree, delivered, path))).toEqual(
          await readFile(join(CRUCIBLE_LOOP_DIR, source, path)),
        )
    }
  })

  it('from a git source with path: plugins/crucible-loop, locking the same content as the local copy', async () => {
    const localSetup = await setup(local(CRUCIBLE_LOOP_DIR), '', 'local')
    expect((await localSetup.sync()).exitCode).toBe(0)
    const localLock = await readJson(join(localSetup.proj, '.crucible/forge.lock'))

    const url = await createBareRepo(getDir(), CRUCIBLE_LOOP_GIT)
    const {proj, sync} = await setup(`{type: git, url: ${JSON.stringify(url)}, path: plugins/crucible-loop}`, '', 'git')
    const result = await sync()
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('crucible-loop (droid layout) 0.1.0: resolved and locked')
    const lock = await readJson(join(proj, '.crucible/forge.lock'))
    expect(lock.plugins[0]).toMatchObject({source: {type: 'git', path: 'plugins/crucible-loop'}})
    expect(lock.plugins[0].contentHash).toBe(localLock.plugins[0].contentHash)
    expect(lock.plugins[0].outputs).toEqual(localLock.plugins[0].outputs)
  })
})

describe('docs/plugins.md native plugin sources (AC-15)', () => {
  it('has the section, the path table, the promise, the migration how-to and Known differences', async () => {
    const doc = (await readFile(join(import.meta.dir, '../../../docs/plugins.md'), 'utf8')).replace(/\s+/g, ' ')
    for (const text of [
      '## Native plugin sources',
      '### Migrate a plugin',
      '### Known differences',
      '| Native path | `droid` layout | `claude-code` layout | Dialect |',
      'Forge delivers one plugin to Droid and Claude Code and lists every change it made per harness. With ' +
        '`compile.enabled: false`, skill, command, agent and output-style files are byte-identical. Under the ' +
        'defaults, only the edits listed in the compile manifest are allowed.',
      '| Feature | Droid | Claude Code | What forge does |',
      '| `commandRegex` |',
      '| `DROID_`/`FACTORY_` variables |',
    ])
      expect(doc.replace(/ +\|/g, ' |').replace(/\| +/g, '| ')).toContain(text)
  })
})
