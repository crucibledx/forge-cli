import {describe, expect, it} from 'bun:test'

import {fixtureFiles, NATIVE_CLAUDE_DIR, NATIVE_DROID_DIR} from '@e2e/fixtures/plugin-packages'

import {emitClaude} from './emit'
import {emitFactory} from './emit/factory'
import {layoutLines, NATIVE_MESSAGES as M, readPluginLayout} from './native'
import {buildPluginPackage} from './package'
import type {PluginFile, PluginLayout, PluginPackage} from './types'

const file = (path: string, text = '{}'): PluginFile => ({path, content: new TextEncoder().encode(text)})
const paths = (files: PluginFile[]) => files.map((f) => f.path)
const manifest = {name: 'demo', version: '1.0.0', forge: {}}
const build = (files: PluginFile[], layout: PluginLayout) => buildPluginPackage(manifest, files, layout)
/** Each harness's view as `kind name origin dialect root`, the shape spec 0006 §3's table is written in. */
const views = (pkg: PluginPackage) =>
  Object.fromEntries(
    Object.entries(pkg.components).map(([harness, list]) => [
      harness,
      list.map((c) => [c.kind, c.name, c.origin || '-', c.dialect ?? '-', c.root].join(' ')),
    ]),
  )
const SCHEMA_MCP = JSON.stringify({$schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: {}})

describe('AC-1 layout detection (spec 0006 §1)', () => {
  const cases: Array<[string, string[], ReturnType<typeof readPluginLayout>]> = [
    [
      'plugin.json',
      ['plugin.json', 'skills/a/SKILL.md'],
      {layout: 'agent-plugins', manifestPath: 'plugin.json', warnings: []},
    ],
    [
      'Droid',
      ['.factory-plugin/plugin.json'],
      {layout: 'droid', manifestPath: '.factory-plugin/plugin.json', warnings: []},
    ],
    [
      'Claude Code',
      ['.claude-plugin/plugin.json'],
      {layout: 'claude-code', manifestPath: '.claude-plugin/plugin.json', warnings: []},
    ],
    [
      'both native manifests',
      ['.claude-plugin/plugin.json', '.factory-plugin/plugin.json'],
      {layout: 'droid', manifestPath: '.factory-plugin/plugin.json', warnings: []},
    ],
    ['Codex only', ['.codex-plugin/plugin.json', 'skills/a/SKILL.md'], {error: M.codexLayout}],
    ['no manifest', ['skills/a/SKILL.md'], {error: M.noManifest}],
    ['.claude-plugin/ without plugin.json', ['.claude-plugin/marketplace.json'], {error: M.noManifest}],
    [
      'plugin.json next to both native manifests',
      ['.claude-plugin/plugin.json', '.factory-plugin/plugin.json', 'plugin.json'],
      {
        layout: 'agent-plugins',
        manifestPath: 'plugin.json',
        warnings: [M.ignoredManifest('.factory-plugin/plugin.json'), M.ignoredManifest('.claude-plugin/plugin.json')],
      },
    ],
    [
      'Codex files next to a manifest',
      ['.app.json', '.codex-plugin/plugin.json', '.codex-plugin/icon.png', '.factory-plugin/plugin.json'],
      {
        layout: 'droid',
        manifestPath: '.factory-plugin/plugin.json',
        warnings: ['.codex-plugin/: Codex files are not delivered', '.app.json: Codex files are not delivered'],
      },
    ],
  ]
  it.each(cases)('%s', (_name, input, expected) => expect(readPluginLayout(input)).toEqual(expected))

  it('uses the spec texts for the detection errors', () => {
    expect(M.noManifest).toBe(
      'no plugin manifest at the package root: expected plugin.json, .factory-plugin/plugin.json or .claude-plugin/plugin.json (plugins without a manifest are not read yet, forge-cli#136)',
    )
    expect(M.codexLayout).toBe(
      '.codex-plugin/plugin.json: Codex plugin layouts are not read yet (forge-cli#138). A root plugin.json with extensions["com.openai"] is read today.',
    )
  })

  it('never ships Codex files', () => {
    const pkg = build(
      [file('.factory-plugin/plugin.json'), file('.app.json'), file('.codex-plugin/plugin.json')],
      'droid',
    )
    expect(paths(emitClaude(pkg).plugin)).toEqual(['.claude-plugin/plugin.json'])
    expect(paths(emitFactory(pkg).plugin)).toEqual(['.claude-plugin/plugin.json'])
    expect(pkg.warnings).toEqual([])
  })
})

describe('AC-3 path mapping (spec 0006 §3)', () => {
  it('maps every native-claude path: droids/ win a name clash for Droid only', () => {
    const pkg = build(fixtureFiles(NATIVE_CLAUDE_DIR), 'claude-code')
    expect(views(pkg)).toEqual({
      'claude-code': [
        'agent reviewer dev.crucibledx.forge claude-code agents/reviewer.md',
        'command greet dev.crucibledx.forge claude-code commands/greet.md',
        'hook hooks dev.crucibledx.forge claude-code hooks',
        'lsp lsp dev.crucibledx.forge claude-code .lsp.json',
        'mcp mcp dev.crucibledx.forge claude-code .mcp.json',
        'output-style terse dev.crucibledx.forge claude-code output-styles/terse.md',
        'skill hello - - skills/hello',
      ],
      droid: [
        'agent reviewer ai.factory droid droids/reviewer.md',
        'command greet dev.crucibledx.forge claude-code commands/greet.md',
        'hook hooks dev.crucibledx.forge claude-code hooks',
        'lsp lsp dev.crucibledx.forge claude-code .lsp.json',
        'mcp mcp ai.factory droid mcp.json',
        'output-style terse dev.crucibledx.forge claude-code output-styles/terse.md',
        'skill hello - - skills/hello',
      ],
    })
    expect(pkg.warnings).toEqual([
      'agents/nested/deep.md: not read from a claude-code plugin (not delivered)',
      'commands/notes.txt: not read from a claude-code plugin (not delivered)',
      'monitors/watch.json: not read from a claude-code plugin (not delivered)',
    ])
    expect(pkg.manifestPath).toBe('.claude-plugin/plugin.json')
  })

  it('maps every native-droid path: agents/ reach Claude Code only', () => {
    const pkg = build(fixtureFiles(NATIVE_DROID_DIR), 'droid')
    expect(views(pkg)).toEqual({
      'claude-code': [
        'agent helper com.anthropic claude-code agents/helper.md',
        'agent reviewer dev.crucibledx.forge droid droids/reviewer.md',
        'agent worker dev.crucibledx.forge droid droids/worker.md',
        'command greet dev.crucibledx.forge droid commands/greet.md',
        'hook hooks dev.crucibledx.forge droid hooks',
        'lsp lsp com.anthropic claude-code .lsp.json',
        'mcp mcp dev.crucibledx.forge droid mcp.json',
        'output-style terse dev.crucibledx.forge droid output-styles/terse.md',
        'skill hello - - skills/hello',
      ],
      droid: [
        'agent reviewer dev.crucibledx.forge droid droids/reviewer.md',
        'agent worker dev.crucibledx.forge droid droids/worker.md',
        'command greet dev.crucibledx.forge droid commands/greet.md',
        'hook hooks dev.crucibledx.forge droid hooks',
        'mcp mcp dev.crucibledx.forge droid mcp.json',
        'output-style terse dev.crucibledx.forge droid output-styles/terse.md',
        'skill hello - - skills/hello',
      ],
    })
    expect(pkg.warnings).toEqual([])
    expect(layoutLines(pkg)).toEqual([
      'layout: droid (.factory-plugin/plugin.json), read in place',
      'droids/ → Droid droids, Claude Code agents',
      'agents/ → Claude Code agents only',
      'mcp.json → .mcp.json',
      '.lsp.json → Claude Code only',
    ])
  })

  it('emits native files under the harness paths, keeping skills, droids and bundled files byte for byte', () => {
    const files = fixtureFiles(NATIVE_DROID_DIR)
    const source = Object.fromEntries(files.map((f) => [f.path, f.content]))
    const droid = Object.fromEntries(emitFactory(build(files, 'droid')).plugin.map((f) => [f.path, f.content]))
    expect(Object.keys(droid)).toEqual([
      '.claude-plugin/plugin.json',
      '.mcp.json',
      'README.md',
      'agents/reviewer.md',
      'agents/worker.md',
      'bin/notes',
      'commands/greet.md',
      'hooks/guard.sh',
      'hooks/hooks.json',
      'output-styles/terse.md',
      'skills/hello/SKILL.md',
      'skills/hello/reference.md',
    ])
    for (const [emitted, original] of [
      ['agents/reviewer.md', 'droids/reviewer.md'],
      ['.mcp.json', 'mcp.json'],
      ['hooks/hooks.json', 'hooks/hooks.json'],
      ['skills/hello/reference.md', 'skills/hello/reference.md'],
    ])
      expect(droid[emitted]).toEqual(source[original])
  })

  it.each(['droid', 'claude-code'] as const)(
    'in a %s package, paths named like inherited Object properties are assets, not components',
    (layout) => {
      const files = [file('constructor'), file('constructor/x.md'), file('toString/y.md')]
      for (const pkg of [build(files, layout), buildPluginPackage(manifest, files)]) {
        expect(Object.values(views(pkg)).flat()).toEqual([])
        expect(pkg.warnings).toEqual([])
      }
    },
  )

  it("reads Droid's root hooks.json when hooks/hooks.json is absent and emits it as hooks/hooks.json", () => {
    const hooks = '{"SessionStart": []}'
    const pkg = build([file('.factory-plugin/plugin.json'), file('hooks.json', hooks)], 'droid')
    const emitted = emitFactory(pkg).plugin
    expect(paths(emitted)).toEqual(['.claude-plugin/plugin.json', 'hooks/hooks.json'])
    expect(new TextDecoder().decode(emitted[1].content)).toBe(hooks)
    expect(layoutLines(pkg)).toContain('hooks.json → hooks/hooks.json')
    const both = build([file('.factory-plugin/plugin.json'), file('hooks.json'), file('hooks/hooks.json')], 'droid')
    expect(both.warnings).toEqual(['hooks.json: not read from a droid plugin (not delivered)'])
    expect(paths(emitFactory(both).plugin)).toEqual(['.claude-plugin/plugin.json', 'hooks/hooks.json'])
  })

  it.each(['droid', 'claude-code'] as const)(
    'in a %s package, a schema-qualified mcp.json next to .mcp.json is not delivered; both trees get .mcp.json',
    (layout) => {
      const manifestFile = file(layout === 'droid' ? '.factory-plugin/plugin.json' : '.claude-plugin/plugin.json')
      const pkg = build([manifestFile, file('mcp.json', SCHEMA_MCP), file('.mcp.json', '{"mcpServers": {}}')], layout)
      expect(pkg.warnings).toEqual([M.schemaMcp])
      for (const list of Object.values(views(pkg)))
        expect(list).toEqual(['mcp mcp dev.crucibledx.forge claude-code .mcp.json'])
      const alone = build([manifestFile, file('mcp.json', SCHEMA_MCP)], layout)
      for (const list of Object.values(views(alone))) expect(list).toEqual(['mcp mcp dev.crucibledx.forge - mcp.json'])
      // The layout lines name the harnesses the resolved components reach, not the layout's usual recipients.
      const layoutLine = `layout: ${layout} (${manifestFile.path}), read in place`
      expect(layoutLines(pkg)).toEqual(
        layout === 'droid' ? [layoutLine, '.mcp.json → Droid and Claude Code'] : [layoutLine],
      )
      expect(layoutLines(alone)).toEqual([layoutLine, 'mcp.json → .mcp.json'])
      // Agent Plugins MCP: the emitter drops the $schema the Claude Code .mcp.json does not describe.
      const text = new TextDecoder().decode(emitClaude(alone).plugin.find((f) => f.path === '.mcp.json')!.content)
      expect(JSON.parse(text)).toEqual({mcpServers: {}})
    },
  )
})
