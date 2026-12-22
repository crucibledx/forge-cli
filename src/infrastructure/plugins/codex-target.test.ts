/**
 * The `codex` emitter and its report lines on real packages (spec 0008 §1, §2, §4): AC-3, AC-4, AC-6 (emitter half),
 * AC-25 and AC-26.
 */
import {describe, expect, it} from 'bun:test'

import type {PluginFile, PluginHarnessId, PluginPackage} from '@domain/plugins'
import {codexCommandSkips, PLUGIN_EMITTERS, portabilityReport} from '@domain/plugins'
import {
  CODEX_TARGET_DIR,
  fixtureFiles,
  NATIVE_CLAUDE_DIR,
  NATIVE_CODEX_DIR,
  NATIVE_DROID_DIR,
} from '@e2e/fixtures/plugin-packages'

import {checkPluginDirectory, checkPluginFiles} from './check'

const {codex: emitCodex, claude: emitClaude, factory: emitFactory} = PLUGIN_EMITTERS
const decoder = new TextDecoder()
const text = (files: PluginFile[], path: string) => decoder.decode(files.find((file) => file.path === path)!.content)
const lines = (pkg: PluginPackage, harness: PluginHarnessId = 'codex') =>
  portabilityReport(pkg)[harness].map((e) => `${e.status} ${e.kind} ${e.name}: ${e.detail}`)
async function load(dir: string): Promise<PluginPackage> {
  const check = await checkPluginDirectory(dir)
  expect(check.errors).toEqual([])
  return check.pkg!
}

const LONG = 'a'.repeat(50)
const COMMANDS = [
  'README',
  LONG,
  'arguments',
  'dup-name',
  'dup_name',
  'include',
  'large',
  'no-description',
  'plain',
  'positional',
  'shell',
  'shell-space',
  'template',
  'too-large',
]
const TEMPLATE = 'uses arguments, templates, shell or file includes'
const SKIPS: Array<[string, string]> = [
  ['README', 'README files are not migrated'],
  [LONG, 'name over 64 characters'],
  ['arguments', TEMPLATE],
  ['dup-name', 'duplicate name'],
  ['dup_name', 'duplicate name'],
  ['include', TEMPLATE],
  ['no-description', 'no description'],
  ['positional', TEMPLATE],
  ['shell', TEMPLATE],
  ['shell-space', TEMPLATE],
  ['template', TEMPLATE],
  ['too-large', 'migrated skill over 4,000 bytes'],
]

describe('0008-AC-3 codex emitter on codex-target (spec 0008 §2)', () => {
  it('writes the manifest with the carried fields in order, then interface and apps', async () => {
    const tree = emitCodex(await load(CODEX_TARGET_DIR)).plugin
    expect(text(tree, '.codex-plugin/plugin.json')).toBe(
      JSON.stringify(
        {
          name: 'codex-target',
          version: '1.0.0',
          description: 'Every component kind forge delivers to Codex (spec 0008)',
          author: {name: 'Crucible DX'},
          homepage: 'https://example.com/codex-target',
          repository: 'https://example.com/codex-target.git',
          license: 'MIT',
          keywords: ['fixture'],
          interface: {displayName: 'Codex Target', shortDescription: 'Fixture'},
          apps: './apps.json',
        },
        null,
        2,
      ) + '\n',
    )
  })

  it('writes skills, commands, assets and hook scripts byte-identical, and nothing Codex plugins do not load', async () => {
    const tree = emitCodex(await load(CODEX_TARGET_DIR)).plugin
    expect(tree.map((file) => file.path)).toEqual([
      '.codex-plugin/plugin.json',
      '.mcp.json',
      'apps.json',
      ...COMMANDS.map((name) => `commands/${name}.md`).sort(),
      'hooks/check.sh',
      'hooks/hooks.json',
      'servers/notes.js',
      'skills/codex-only/SKILL.md',
      'skills/review/SKILL.md',
      'skills/review/references/checklist.md',
    ])
    const source = new Map(fixtureFiles(CODEX_TARGET_DIR).map((file) => [file.path, file]))
    const origin = (path: string) =>
      source.get(path) ?? source.get(`dev.crucibledx.forge/${path}`) ?? source.get(`com.openai/${path}`)
    for (const file of tree.filter(
      (f) => !['.codex-plugin/plugin.json', '.mcp.json', 'hooks/hooks.json'].includes(f.path),
    ))
      expect({path: file.path, content: file.content}).toEqual({path: file.path, content: origin(file.path)!.content})
    expect(tree.find((file) => file.path === 'hooks/check.sh')?.executable).toBe(process.platform !== 'win32')
  })

  it('reports each dropped kind once, each skipped command with its reason, the extension key and the hooks', async () => {
    expect(lines(await load(CODEX_TARGET_DIR))).toEqual([
      'dropped manifest extensions.com.openai.policy: manifest field "extensions.com.openai.policy" is not delivered',
      'dropped agent reviewer: Codex plugins do not load agents',
      ...SKIPS.map(([name, reason]) => `warning command ${name}: Codex skips command ${name}: ${reason}`),
      'warning hook PreToolUse/Read|Bash: Read is not a known Codex tool name; check that it matches',
      'dropped hook PreToolUse/Write: Codex does not run hook handlers of type "prompt"',
      'dropped hook PreToolUse/Edit: Codex does not run hook handlers of type "prompt"',
      'approximated hook PreToolUse/mcp__fs__write: mcp_tool calls server "fs"; check that Codex names the plugin\'s server that way',
      'dropped hook Notification: Codex does not run Notification hooks',
      'dropped lsp lsp: Codex plugins do not load LSP servers',
      'warning mcp keyed: Codex does not set CLAUDE_PLUGIN_DATA for MCP servers',
      'dropped mcp legacy: Codex does not support SSE servers',
      'dropped output-style terse: Codex plugins do not load output styles',
      'dropped rule style: Codex plugins do not load rules',
      'dropped setting setting: Codex plugins do not load settings',
    ])
  })

  it('codexCommandSkips mirrors Codex: every reason and template variant, none for 4,000 bytes, {{ alone or a@b', async () => {
    const pkg = await load(CODEX_TARGET_DIR)
    const skips = codexCommandSkips(pkg.components.codex)
    expect(skips.map(({name, reason}) => [name, reason])).toEqual(SKIPS)
    for (const kept of ['large', 'plain']) expect(skips.map((skip) => skip.name)).not.toContain(kept)
  })

  it('0008-AC-5 delivers .mcp.json in Codex form: root paths from each cwd, env and header variables named, no SSE', async () => {
    const node = {type: 'stdio', command: 'node'}
    expect(text(emitCodex(await load(CODEX_TARGET_DIR)).plugin, '.mcp.json')).toBe(
      JSON.stringify(
        {
          mcpServers: {
            notes: {...node, args: ['./servers/notes.js'], cwd: '.'},
            'notes-in-dir': {...node, args: ['../servers/notes.js'], cwd: 'servers'},
            keyed: {
              ...node,
              args: ['./servers/notes.js'],
              env: {NOTES_DB: '${CLAUDE_PLUGIN_DATA}/notes.db'},
              env_vars: ['NOTES_KEY'],
              cwd: '.',
            },
            remote: {
              type: 'http',
              url: 'https://mcp.example.com/mcp',
              http_headers: {'X-Client': 'forge'},
              env_http_headers: {'X-Api-Key': 'NOTES_API_KEY'},
            },
          },
        },
        null,
        2,
      ) + '\n',
    )
  })

  it('0008-AC-6 delivers hooks.json wrapped, without Notification, prompt handlers or the emptied group', async () => {
    const hooks = JSON.parse(text(emitCodex(await load(CODEX_TARGET_DIR)).plugin, 'hooks/hooks.json'))
    const check = [{type: 'command', command: '${PLUGIN_ROOT}/hooks/check.sh'}]
    expect(hooks).toEqual({
      hooks: {
        PreToolUse: [
          {matcher: 'Read|Bash', hooks: check},
          {matcher: 'Bash|Edit|mcp__fs__read', hooks: check},
          {matcher: 'Edit', hooks: check},
          {matcher: 'mcp__fs__write', hooks: [{type: 'mcp_tool', server: 'fs', tool: 'audit'}]},
        ],
        SessionStart: [{matcher: 'startup', hooks: [{type: 'command', command: 'echo codex-target ready'}]}],
      },
    })
  })
})

describe('0008-AC-26 com.openai/ is the Codex layer (spec 0008 §1)', () => {
  it('reaches Codex only, and Droid and Claude Code each get one line', async () => {
    const pkg = await load(CODEX_TARGET_DIR)
    for (const tree of [emitClaude(pkg).plugin, emitFactory(pkg).plugin]) {
      expect(tree.filter((file) => file.path.includes('com.openai') || file.path.includes('codex-only'))).toEqual([])
    }
    expect(emitCodex(pkg).plugin.map((file) => file.path)).toContain('skills/codex-only/SKILL.md')
    const line = 'dropped file com.openai/: Codex extension folder, delivered to Codex only'
    for (const harness of ['claude-code', 'droid'] as const)
      expect(lines(pkg, harness).filter((entry) => entry.includes('com.openai'))).toEqual([line])
    expect(lines(pkg).filter((entry) => entry.includes('Codex extension folder'))).toEqual([])
  })
})

describe('0008-AC-4 Codex-layout sources reach Codex as they are (spec 0008 §2)', () => {
  const MANIFEST = '.codex-plugin/plugin.json'
  const source = fixtureFiles(NATIVE_CODEX_DIR)
  const original = decoder.decode(source.find((file) => file.path === MANIFEST)!.content)
  const withManifest = (manifest: string) => [
    ...source.filter((file) => file.path !== MANIFEST),
    {path: MANIFEST, content: new TextEncoder().encode(manifest)},
  ]
  const emitted = (files: PluginFile[]) => {
    const check = checkPluginFiles(files, {name: 'configured'})
    expect(check.errors).toEqual([])
    expect(lines(check.pkg!)).toEqual([])
    const tree = emitCodex(check.pkg!).plugin
    expect(tree.map((file) => file.path)).toEqual(files.map((file) => file.path).sort())
    for (const file of tree.filter((f) => f.path !== MANIFEST))
      expect(file.content).toEqual(files.find((f) => f.path === file.path)!.content)
    return {name: check.pkg!.manifest.name, version: check.pkg!.manifest.version, manifest: text(tree, MANIFEST)}
  }

  it('native-codex: every file byte-identical, the padded version trimmed in place, no line', () => {
    expect(original).toContain('"version": " 1.2.0 ",')
    expect(emitted(source).manifest).toBe(original.replace('"version": " 1.2.0 ",', '"version": "1.2.0",'))
  })

  it('a manifest without version gets the locked one after name', () => {
    const manifest = original.replace('  "version": " 1.2.0 ",\n', '')
    const {version, manifest: out} = emitted(withManifest(manifest))
    expect(version).toMatch(/^0\.0\.0\+content-[0-9a-f]{12}$/)
    expect(out).toBe(manifest.replace('"name": "native-codex",', `"name": "native-codex",\n  "version": "${version}",`))
  })

  it('a manifest without name, or with a blank one, gets the configured name and nothing else', () => {
    const fixed = original.replace('" 1.2.0 "', '"1.2.0"')
    const absent = fixed.replace('  "name": "native-codex",\n', '')
    const blank = fixed.replace('"name": "native-codex"', '"name": " "')
    expect(emitted(withManifest(absent))).toEqual({
      name: 'configured',
      version: '1.2.0',
      manifest: absent.replace('{\n', '{\n  "name": "configured",\n'),
    })
    expect(emitted(withManifest(blank))).toEqual({
      name: 'configured',
      version: '1.2.0',
      manifest: fixed.replace('"name": "native-codex"', '"name": "configured"'),
    })
  })

  it('compact and tab-indented manifests keep every other byte when name or version is inserted', () => {
    const without = (key: string, json: string) => {
      const fields = JSON.parse(json)
      delete fields[key]
      return fields
    }
    const fields = without('version', original)
    const compact = JSON.stringify(fields)
    const inserted = emitted(withManifest(compact))
    expect(inserted.manifest).toBe(
      compact.replace('"name":"native-codex",', `"name":"native-codex","version":"${inserted.version}",`),
    )
    const tabs = JSON.stringify(fields, null, '\t') + '\n'
    const tabbed = emitted(withManifest(tabs))
    expect(tabbed.manifest).toBe(
      tabs.replace('"name": "native-codex",', `"name": "native-codex",\n\t"version": "${tabbed.version}",`),
    )
    const nameless = without('name', original.replace('" 1.2.0 "', '"1.2.0"'))
    const tabsNameless = JSON.stringify(nameless, null, '\t') + '\n'
    expect(emitted(withManifest(tabsNameless)).manifest).toBe(
      tabsNameless.replace('{\n', '{\n\t"name": "configured",\n'),
    )
    const compactNameless = JSON.stringify(nameless)
    expect(emitted(withManifest(compactNameless)).manifest).toBe(compactNameless.replace('{', '{"name":"configured",'))
  })
})

describe('0008-AC-25 native Claude Code and Droid sources to Codex (spec 0008 §2)', () => {
  const manifest = (name: string, description: string) =>
    JSON.stringify({name, version: '1.0.0', description, author: {name: 'Crucible DX'}, license: 'MIT'}, null, 2) + '\n'
  const paths = (scripts: string) => [
    '.codex-plugin/plugin.json',
    '.mcp.json',
    'README.md',
    'bin/notes',
    'commands/greet.md',
    `hooks/${scripts}`,
    'hooks/hooks.json',
    'skills/hello/SKILL.md',
    'skills/hello/reference.md',
  ]

  it('native-claude: no .claude-plugin/, a generated manifest, and only what Codex loads', async () => {
    const tree = emitCodex(await load(NATIVE_CLAUDE_DIR)).plugin
    expect(tree.map((file) => file.path)).toEqual(paths('check.sh'))
    expect(text(tree, '.codex-plugin/plugin.json')).toBe(
      manifest('native-claude', 'Every Claude Code plugin path forge maps (spec 0006 §3).'),
    )
  })

  it('native-droid: no .factory-plugin/, Droid variables renamed and commandRegex removed in hooks.json', async () => {
    const tree = emitCodex(await load(NATIVE_DROID_DIR)).plugin
    expect(tree.map((file) => file.path)).toEqual(paths('guard.sh'))
    expect(text(tree, '.codex-plugin/plugin.json')).toBe(
      manifest('native-droid', "The native-claude content in Droid's layout (spec 0006 §3)."),
    )
    const hooks = text(tree, 'hooks/hooks.json')
    expect(hooks).not.toContain('commandRegex')
    expect(hooks).not.toContain('DROID_')
    expect(JSON.parse(hooks).hooks.PreToolUse[0]).toEqual({
      matcher: 'Execute',
      hooks: [{type: 'command', command: '${CLAUDE_PLUGIN_ROOT}/hooks/guard.sh', timeout: 15}],
    })
  })
})
