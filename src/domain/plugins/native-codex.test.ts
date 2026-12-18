import {describe, expect, it} from 'bun:test'

import {fixtureFiles, NATIVE_CODEX_DIR} from '@e2e/fixtures/plugin-packages'

import {emitClaude} from './emit'
import {emitFactory} from './emit/factory'
import {layoutLines, NATIVE_MESSAGES as M, readPluginLayout} from './native'
import {buildPluginPackage, layerComponents} from './package'
import type {PluginFile, PluginPackage} from './types'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const file = (path: string, text = '{}'): PluginFile => ({path, content: encoder.encode(text)})
const MANIFEST = '.codex-plugin/plugin.json'
const manifest = {name: 'native-codex', version: '1.2.0', forge: {}}
const build = (files: PluginFile[]) => buildPluginPackage(manifest, files, 'codex')
const views = (pkg: PluginPackage) =>
  Object.fromEntries(
    Object.entries(pkg.components).map(([harness, list]) => [
      harness,
      list.map((c) => [c.kind, c.name, c.origin || '-', c.dialect ?? '-', c.root].join(' ')),
    ]),
  )
const trees = (pkg: PluginPackage) => ({droid: emitFactory(pkg).plugin, 'claude-code': emitClaude(pkg).plugin})

describe('0007 AC-1 Codex layout detection (spec 0007 §1)', () => {
  const ignored = (manifestPath: string) => `${MANIFEST}: ignored, ${manifestPath} is the manifest`
  it.each([
    ['the Codex manifest alone', [MANIFEST], {layout: 'codex', manifestPath: MANIFEST, warnings: []}],
    [
      'the Codex manifest with skills/, .app.json and interface assets',
      [MANIFEST, '.codex-plugin/logo.svg', '.app.json', 'skills/a/SKILL.md'],
      {layout: 'codex', manifestPath: MANIFEST, warnings: []},
    ],
    [
      'next to plugin.json',
      [MANIFEST, '.app.json', 'plugin.json'],
      {
        layout: 'agent-plugins',
        manifestPath: 'plugin.json',
        warnings: [ignored('plugin.json'), M.codexFiles('.app.json')],
      },
    ],
    [
      'next to .factory-plugin/plugin.json',
      [MANIFEST, '.codex-plugin/logo.svg', '.factory-plugin/plugin.json'],
      {
        layout: 'droid',
        manifestPath: '.factory-plugin/plugin.json',
        warnings: [ignored('.factory-plugin/plugin.json')],
      },
    ],
    [
      'next to .claude-plugin/plugin.json',
      [MANIFEST, '.app.json', '.claude-plugin/plugin.json'],
      {
        layout: 'claude-code',
        manifestPath: '.claude-plugin/plugin.json',
        warnings: [ignored('.claude-plugin/plugin.json'), M.codexFiles('.app.json')],
      },
    ],
    ['.codex-plugin/ without plugin.json', ['.codex-plugin/logo.svg'], {error: M.noManifest}],
    [
      '.codex-plugin/ without plugin.json next to skills/',
      ['.codex-plugin/x', 'skills/a/SKILL.md'],
      {error: M.noManifest},
    ],
  ] as Array<[string, string[], ReturnType<typeof readPluginLayout>]>)('%s', (_name, paths, expected) =>
    expect(readPluginLayout(paths)).toEqual(expected),
  )

  it('fails an empty .codex-plugin/ next to skills/, from the root directories', () => {
    expect(readPluginLayout(['skills/a/SKILL.md'], ['.codex-plugin', 'skills'])).toEqual({error: M.noManifest})
  })

  it('uses the spec text for NoPluginManifest, and no source string still says Codex is not read', async () => {
    expect(M.noManifest).toBe(
      'no plugin manifest at the package root: expected plugin.json, .factory-plugin/plugin.json, .claude-plugin/plugin.json or .codex-plugin/plugin.json, or, for a Claude Code plugin without a manifest, one of skills/, commands/, agents/ or output-styles/',
    )
    expect('codexLayout' in M).toBe(false)
    const stale = ['not read yet', '(forge-cli#138)'].join(' ')
    const hits: string[] = []
    for (const path of new Bun.Glob('src/**/*.ts').scanSync())
      if ((await Bun.file(path).text()).includes(stale)) hits.push(path)
    expect(hits).toEqual([])
  })

  it('never delivers or reports .codex-plugin/ in the codex layout', () => {
    const pkg = build([
      file(MANIFEST, JSON.stringify({name: 'native-codex', apps: './.app.json'})),
      file('.codex-plugin/assets/logo.svg'),
      file('.app.json'),
    ])
    expect(pkg.warnings).toEqual([])
    for (const tree of Object.values(trees(pkg)))
      expect(tree.map((f) => f.path)).toEqual(['.claude-plugin/plugin.json'])
  })
})

describe('0007 AC-3 Codex path mapping (spec 0007 §3)', () => {
  const files = fixtureFiles(NATIVE_CODEX_DIR)
  const pkg = build(files)
  const source = Object.fromEntries(files.map((f) => [f.path, f.content]))

  it('maps every native-codex path into the forge layer', () => {
    const view = [
      'command greet dev.crucibledx.forge - commands/greet.md',
      'hook hooks dev.crucibledx.forge codex hooks',
      'mcp mcp dev.crucibledx.forge codex .mcp.json',
      'skill hello - - skills/hello',
    ]
    expect(views(pkg)).toEqual({'claude-code': view, droid: view})
    expect(pkg.warnings).toEqual([
      'agents/: not read from a codex plugin (not delivered)',
      'hooks.json: not read from a codex plugin (not delivered)',
    ])
    expect(layoutLines(pkg)).toEqual([
      'layout: codex (.codex-plugin/plugin.json), read in place',
      '.mcp.json → .mcp.json (converted)',
    ])
  })

  it('ships skills (the nested SKILL.md inside its parent), commands, scripts and assets byte for byte', () => {
    for (const [harness, tree] of Object.entries(trees(pkg))) {
      expect([harness, tree.map((f) => f.path)]).toEqual([
        harness,
        [
          '.claude-plugin/plugin.json',
          '.mcp.json',
          'README.md',
          'assets/notes.txt',
          'commands/greet.md',
          'mcp/server.js',
          'scripts/start.sh',
          'skills/hello/SKILL.md',
          'skills/hello/deep/SKILL.md',
          'skills/hello/reference.md',
        ],
      ])
      for (const emitted of tree.filter((f) => !['.claude-plugin/plugin.json', '.mcp.json'].includes(f.path)))
        expect([emitted.path, emitted.content]).toEqual([emitted.path, source[emitted.path]])
      expect(tree.find((f) => f.path === 'scripts/start.sh')?.executable).toBe(process.platform !== 'win32')
    }
  })

  it('writes .mcp.json converted for each harness', () => {
    const ROOT = '${CLAUDE_PLUGIN_ROOT}'
    for (const [harness, tree] of Object.entries(trees(pkg))) {
      const text = decoder.decode(tree.find((f) => f.path === '.mcp.json')!.content)
      const {mcpServers} = JSON.parse(text) as {mcpServers: Record<string, Record<string, unknown>>}
      expect(text.endsWith('}\n')).toBe(true)
      expect(Object.keys(mcpServers)).toEqual([
        'local',
        'nested',
        'plain',
        'remote',
        'workspace',
        'envvars',
        'filtered',
        'slow',
        'described',
        'extra',
      ])
      expect(mcpServers.local).toEqual({
        type: 'stdio',
        command: `${ROOT}/scripts/start.sh`,
        args: [`${ROOT}/mcp/server.js`, '--data', '${CLAUDE_PLUGIN_DATA}/notes'],
        env: {NOTES_HOME: '$CLAUDE_PLUGIN_ROOT/mcp'},
        cwd: ROOT,
      })
      expect(mcpServers.nested).toEqual({
        type: 'stdio',
        command: 'node',
        args: [`${ROOT}/mcp/server.js`],
        cwd: `${ROOT}/mcp`,
      })
      expect(mcpServers.remote.headers).toEqual(
        harness === 'droid'
          ? {'X-Client': 'forge'}
          : {'X-Client': 'forge', Authorization: 'Bearer ${NOTES_TOKEN}', 'X-Org': '${NOTES_ORG}'},
      )
    }
  })

  it('drops all of hooks/ with one line when the manifest "hooks" is empty', () => {
    for (const hooks of [{}, []]) {
      const empty = build([
        file(MANIFEST, JSON.stringify({name: 'native-codex', hooks})),
        file('hooks/hooks.json'),
        file('hooks/check.sh'),
      ])
      expect(Object.values(views(empty)).flat()).toEqual([])
      expect(empty.warnings).toEqual([`hooks/: not delivered; the manifest's empty "hooks" replaces it`])
    }
  })

  it('reports .app.json without an "apps" key, each other harness folder once and each dropped file once', () => {
    const other = build([
      file(MANIFEST, JSON.stringify({name: 'native-codex'})),
      file('.app.json'),
      file('.claude-plugin/marketplace.json'),
      file('.claude-plugin/plugin.json'),
      file('.factory-plugin/x.json'),
      file('droids/a.md'),
      file('droids/b.md'),
      file('output-styles/terse.md'),
      file('mcp.json'),
      file('.lsp.json'),
    ])
    expect(other.warnings).toEqual([
      '.app.json: Codex apps (connectors) are not delivered',
      '.claude-plugin/: not read from a codex plugin (not delivered)',
      '.factory-plugin/: not read from a codex plugin (not delivered)',
      'droids/: not read from a codex plugin (not delivered)',
      'output-styles/: not read from a codex plugin (not delivered)',
      'mcp.json: not read from a codex plugin (not delivered)',
      '.lsp.json: not read from a codex plugin (not delivered)',
    ])
  })

  it('fails a skill group without its own SKILL.md with CodexSkillGroup', () => {
    const errors: string[] = []
    layerComponents(
      [file(MANIFEST), file('skills/group/a/SKILL.md', 'a'), file('skills/b/SKILL.md', 'b')],
      'codex',
      errors,
    )
    expect(errors).toEqual([M.codexSkillGroup('skills/group')])
    expect(M.codexSkillGroup('skills/group')).toBe(
      'skills/group/: has no SKILL.md, so Droid and Claude Code would not load the skills below it. Move each skill up to skills/<name>/ in a fork or local copy.',
    )
  })
})
