/**
 * E2E tests for native plugin sources in `forge plugin validate` and `forge sync` (spec 0006 part 1, same harness).
 *
 * Covers the e2e halves of AC-4, AC-15 and AC-17, and the part 1 refusal to deliver a native plugin to the other
 * harness.
 */

import {existsSync, readdirSync} from 'node:fs'
import {mkdir, readFile} from 'node:fs/promises'
import {join, relative} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import {describe, expect, it} from 'bun:test'

import {buildConfigYaml, writeConfig} from '@e2e/fixtures'
import {NATIVE_CLAUDE_DIR, NATIVE_DROID_DIR} from '@e2e/fixtures/plugin-packages'
import {runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-sync-native')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
const files = (root: string) =>
  readdirSync(root, {recursive: true, withFileTypes: true})
    .filter((entry) => entry.isFile())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).replaceAll('\\', '/'))
    .sort()
const CATALOGS = {droid: '.factory-plugin', 'claude-code': '.claude-plugin'} as const
const SETTINGS = {droid: '.factory/settings.local.json', 'claude-code': '.claude/settings.local.json'} as const
type Harness = keyof typeof CATALOGS

/** A project syncing one fixture plugin with `harnesses`, configured for both assistants, with a HOME of its own. */
async function setup(name: 'native-droid' | 'native-claude', harnesses: Harness[], extra = '') {
  const dir = join(getDir(), `${name}-${harnesses.join('-')}${extra ? '-extra' : ''}`)
  const proj = join(dir, 'proj')
  const home = join(dir, 'home')
  await mkdir(home, {recursive: true})
  const source = name === 'native-droid' ? NATIVE_DROID_DIR : NATIVE_CLAUDE_DIR
  await writeConfig(
    proj,
    buildConfigYaml({assistants: ['droid', 'claude-code']}) +
      `plugins:\n  - name: ${name}\n    source: {type: local, path: ${JSON.stringify(source)}}\n` +
      `    harnesses: [${harnesses.join(', ')}]\n` +
      extra,
  )
  const cache = join(proj, '.crucible', 'plugins')
  /** The tree a harness installs, from the catalog forge wrote for it. */
  const tree = async (harness: Harness) => {
    const {plugins} = await readJson(join(cache, CATALOGS[harness], 'marketplace.json'))
    expect(plugins.map((plugin: {name: string}) => plugin.name)).toEqual([name])
    return join(cache, plugins[0].source)
  }
  return {proj, source, cache, tree, sync: (...args: string[]) => runCommand(proj, 'sync', args, {HOME: home})}
}
/** Every file under `from` in `source` is byte-identical under `to` in `tree`, and nothing else is there. */
async function sameFiles(source: string, from: string, tree: string, to: string) {
  expect(files(join(tree, to))).toEqual(files(join(source, from)))
  for (const path of files(join(source, from)))
    expect([path, await readFile(join(tree, to, path))]).toEqual([path, await readFile(join(source, from, path))])
}

describe('forge plugin validate on native layouts (AC-15)', () => {
  it('accepts native-droid with the droid layout lines and never asks for plugin.json', async () => {
    const result = await runCommand(getDir(), 'plugin', ['validate', NATIVE_DROID_DIR])
    expect(result.exitCode).toBe(0)
    const lines = result.output.split('\n')
    const at = lines.indexOf('  ✓ Plugin native-droid@1.0.0 is valid')
    expect(lines.slice(at + 1, at + 6)).toEqual([
      '  layout: droid (.factory-plugin/plugin.json), read in place',
      '    droids/ → Droid droids',
      '    mcp.json → .mcp.json',
      '    Claude Code: not delivered from a droid plugin; cross-harness conversion is coming in the next release step',
      '  Portability for droid:',
    ])
    expect(result.output).not.toContain('Portability for claude-code')
    expect(result.output).not.toContain('plugin.json: missing')
    const json = JSON.parse((await runCommand(getDir(), 'plugin', ['validate', NATIVE_DROID_DIR, '--json'])).stdout)
    expect(json).toMatchObject({valid: true, layout: 'droid', manifestPath: '.factory-plugin/plugin.json'})
    expect(Object.keys(json.portability)).toEqual(['droid'])
  })

  it('prints the claude-code layout for native-claude', async () => {
    const result = await runCommand(getDir(), 'plugin', ['validate', NATIVE_CLAUDE_DIR])
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(
      [
        '  layout: claude-code (.claude-plugin/plugin.json), read in place',
        '    Droid: not delivered from a claude-code plugin; cross-harness conversion is coming in the next release step',
        '  Portability for claude-code:',
      ].join('\n'),
    )
  })
})

describe('forge sync installs a native plugin into its own harness', () => {
  it('native-droid into Droid: droids byte-identical (AC-17); a second sync changes nothing (AC-4)', async () => {
    const {proj, source, cache, tree, sync} = await setup('native-droid', ['droid'])
    const first = await sync()
    expect(first.exitCode).toBe(0)
    expect(first.output).toContain('native-droid (droid layout) 1.0.0: resolved and locked')
    const droid = await readJson(join(proj, SETTINGS.droid))
    const [marketplace] = Object.keys(droid.extraKnownMarketplaces)
    expect(droid.enabledPlugins).toEqual({[`native-droid@${marketplace}`]: true})
    expect(existsSync(join(proj, SETTINGS['claude-code']))).toBe(false)
    const droidTree = await tree('droid')
    await sameFiles(source, 'droids', droidTree, 'agents')
    expect(await readFile(join(droidTree, '.mcp.json'))).toEqual(await readFile(join(source, 'mcp.json')))
    expect(await readFile(join(droidTree, 'hooks/hooks.json'))).toEqual(
      await readFile(join(source, 'hooks/hooks.json')),
    )

    const lock = await readFile(join(proj, '.crucible/forge.lock'), 'utf8')
    const cached = await snapshot(cache)
    const second = await sync()
    expect(second.exitCode).toBe(0)
    expect(second.output).not.toContain('resolved and locked')
    expect(await readFile(join(proj, '.crucible/forge.lock'), 'utf8')).toBe(lock)
    expect(await snapshot(cache)).toEqual(cached)
  })

  it('native-droid with compile.enabled: false: skills and droids are the source bytes', async () => {
    const {source, tree, sync} = await setup('native-droid', ['droid'], 'compile:\n  enabled: false\n')
    expect((await sync()).exitCode).toBe(0)
    const droidTree = await tree('droid')
    await sameFiles(source, 'skills', droidTree, 'skills')
    await sameFiles(source, 'droids', droidTree, 'agents')
  })

  it('native-claude into Claude Code: agents, hooks, MCP and LSP config reach it as written', async () => {
    const {proj, source, tree, sync} = await setup('native-claude', ['claude-code'])
    const result = await sync()
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('native-claude (claude-code layout) 1.0.0: resolved and locked')
    expect(existsSync(join(proj, SETTINGS.droid))).toBe(false)
    const claudeTree = await tree('claude-code')
    expect(await readFile(join(claudeTree, 'agents/reviewer.md'))).toEqual(
      await readFile(join(source, 'agents/reviewer.md')),
    )
    for (const path of ['.mcp.json', '.lsp.json', 'hooks/hooks.json', 'commands/greet.md'])
      expect([path, await readFile(join(claudeTree, path))]).toEqual([path, await readFile(join(source, path))])
  })

  it('fails a native plugin aimed at the other harness before writing anything, naming the next step', async () => {
    const {proj, sync} = await setup('native-droid', ['droid', 'claude-code'])
    const result = await sync()
    expect(result.exitCode).not.toBe(0)
    expect(result.output).toContain('Plugin "native-droid" failed validation:')
    expect(result.output.replace(/\s+/g, ' ')).toContain(
      'a droid plugin is delivered only to Droid in this release; delivering it to Claude Code needs ' +
        'cross-harness conversion, which is coming in the next release step.',
    )
    expect(existsSync(join(proj, SETTINGS.droid))).toBe(false)
    expect(existsSync(join(proj, '.crucible/forge.lock'))).toBe(false)
  })
})

describe('docs/plugins.md native plugin sources (AC-15)', () => {
  it('has the section, the detection and path tables, and the same-harness rule of this release', async () => {
    const doc = (await readFile(join(import.meta.dir, '../../../docs/plugins.md'), 'utf8')).replace(/\s+/g, ' ')
    for (const text of [
      '## Native plugin sources',
      '### Detection',
      '### Path mapping',
      '| Root contains | Layout | Manifest |',
      '| Native path | `droid` layout | `claude-code` layout |',
      'In this release forge delivers a native plugin only to the harness its layout is written for',
    ])
      expect(doc.replace(/ +\|/g, ' |').replace(/\| +/g, '| ')).toContain(text)
  })
})
