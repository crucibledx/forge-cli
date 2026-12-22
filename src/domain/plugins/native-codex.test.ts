import {describe, expect, it} from 'bun:test'

import {fixtureFiles, NATIVE_CODEX_DIR} from '@e2e/fixtures/plugin-packages'

import {codexHooksFor} from './dialect'
import {emitClaude} from './emit'
import {emitFactory} from './emit/factory'
import {layoutLines, NATIVE_MESSAGES as M, readPluginLayout} from './native'
import {buildPluginPackage, layerComponents} from './package'
import {portabilityReport} from './portability'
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
    expect(views(pkg)).toEqual({'claude-code': view, codex: view, droid: view})
    expect(pkg.warnings).toEqual([
      'agents/: not read from a codex plugin (not delivered)',
      'hooks.json: not read from a codex plugin (not delivered)',
    ])
    expect(layoutLines(pkg)).toEqual([
      'layout: codex (.codex-plugin/plugin.json), read in place',
      '.mcp.json → .mcp.json (converted)',
    ])
  })

  it('ships skills (the nested SKILL.md inside its parent), commands, hook scripts, scripts and assets byte for byte', () => {
    for (const [harness, tree] of Object.entries(trees(pkg))) {
      expect([harness, tree.map((f) => f.path)]).toEqual([
        harness,
        [
          '.claude-plugin/plugin.json',
          '.mcp.json',
          'README.md',
          'assets/notes.txt',
          'commands/greet.md',
          'hooks/check.sh',
          'hooks/hooks.json',
          'mcp/server.js',
          'scripts/start.sh',
          'skills/hello/SKILL.md',
          'skills/hello/deep/SKILL.md',
          'skills/hello/reference.md',
        ],
      ])
      const edited = ['.claude-plugin/plugin.json', '.mcp.json', 'hooks/hooks.json']
      for (const emitted of tree.filter((f) => !edited.includes(f.path)))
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

describe('0007 AC-7 Codex hooks emit (spec 0007 §5)', () => {
  const files = fixtureFiles(NATIVE_CODEX_DIR)
  const pkg = build(files)
  const hooksOf = (bytes: Uint8Array) => (JSON.parse(decoder.decode(bytes)) as {hooks: Record<string, unknown[]>}).hooks
  const source = hooksOf(files.find((f) => f.path === 'hooks/hooks.json')!.content)
  const emitted = (tree: PluginFile[]) => hooksOf(tree.find((f) => f.path === 'hooks/hooks.json')!.content)
  const commands = (command: string) => [{type: 'command', command}]

  it('removes events Codex does not run and handlers it skips, keeps mcp_tool for Claude Code only, renames variables', () => {
    const {Notification: _notification, PostToolUseFailure: _failure, ...kept} = source
    const bash = {matcher: '^Bash$', hooks: commands('${CLAUDE_PLUGIN_ROOT}/hooks/check.sh')}
    const shared = {
      ...kept,
      PermissionRequest: [{matcher: 'apply_patch', hooks: commands('$CLAUDE_PLUGIN_ROOT/hooks/check.sh')}],
      SessionStart: [{matcher: 'startup|resume', hooks: commands('echo "$CLAUDE_PLUGIN_DATA"')}],
    }
    const {droid, 'claude-code': claude} = trees(pkg)
    // The agent group is left without handlers in both trees; the mcp_tool group only in Droid's.
    expect(emitted(claude)).toEqual({...shared, PreToolUse: [bash, source.PreToolUse[1]]})
    expect(emitted(droid)).toEqual({...shared, PreToolUse: [bash]})
  })

  it('edits by targeted edits only, keeping every other byte, on any formatting', () => {
    const text =
      '{"hooks": {\r\n\t"PreToolUse": [{"matcher": "^Bash$", "hooks": [{"type": "command", "command": ' +
      '"${PLUGIN_ROOT}/a.sh"}, {"type": "prompt", "prompt": "p"}]}, {"matcher": "*", "hooks": [{"type": "agent", ' +
      '"prompt": "q"}]}],\r\n\t"Notification": [{"hooks": []}],\r\n\t"Stop": [{"hooks": [{"type": "command", ' +
      '"command": "echo \\u0041 $PLUGIN_DATA"}, {"type": "mcp_tool", "server": "s", "tool": "t"}]}]\r\n}}\r\n'
    const claude = text
      .replace('${PLUGIN_ROOT}', '${CLAUDE_PLUGIN_ROOT}')
      .replace(', {"type": "prompt", "prompt": "p"}', '')
      .replace(', {"matcher": "*", "hooks": [{"type": "agent", "prompt": "q"}]}', '')
      .replace('\t"Notification": [{"hooks": []}],\r\n', '')
      .replace('$PLUGIN_DATA', '$CLAUDE_PLUGIN_DATA')
    expect(codexHooksFor(text, 'claude-code')).toBe(claude)
    expect(codexHooksFor(text, 'droid')).toBe(claude.replace(', {"type": "mcp_tool", "server": "s", "tool": "t"}', ''))
  })

  it('renames escaped variables by their decoded value and keeps the escapes and every other byte', () => {
    const text =
      '{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": ' +
      '"\\u0024PLUGIN_ROOT/a.sh $PLUGIN_ROOT\\u005fSUFFIX \\"$\\u0050LUGIN_DATA\\" \\u00e9 \\/ ${PLUGIN_DATA}"}]}]}}'
    const expected =
      '{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": ' +
      '"$CLAUDE_PLUGIN_ROOT/a.sh $PLUGIN_ROOT\\u005fSUFFIX \\"$CLAUDE_PLUGIN_DATA\\" \\u00e9 \\/ ${CLAUDE_PLUGIN_DATA}"}]}]}}'
    expect(codexHooksFor(text, 'droid')).toBe(expected)
    expect(JSON.parse(codexHooksFor(text, 'claude-code')).hooks.Stop[0].hooks[0].command).toBe(
      '$CLAUDE_PLUGIN_ROOT/a.sh $PLUGIN_ROOT_SUFFIX "$CLAUDE_PLUGIN_DATA" é / ${CLAUDE_PLUGIN_DATA}',
    )
  })

  it('leaves object keys alone and renames only string values', () => {
    const text =
      '{"hooks": {"Stop": [{"hooks": [{"type": "command", "command": "x", "$PLUGIN_ROOT": "$PLUGIN_ROOT"}]}]}}'
    expect(codexHooksFor(text, 'droid')).toBe(text.replace('": "$PLUGIN_ROOT', '": "$CLAUDE_PLUGIN_ROOT'))
  })
  it('keeps a hooks file that is not JSON as written', () => {
    expect(codexHooksFor('{"hooks": ', 'droid')).toBe('{"hooks": ')
  })
})

describe('0007 AC-8 Codex hook report lines (spec 0007 §5)', () => {
  const handlers = [{type: 'command', command: 'true'}]
  const hooks = {
    PreToolUse: [
      {matcher: 'mcp__fs__read', hooks: handlers},
      {matcher: 'mcp__fs__.*', hooks: handlers},
      {matcher: 'update_plan', hooks: handlers},
      {matcher: '^Bash$', hooks: handlers},
    ],
    SessionStart: [{matcher: 'startup|resume', hooks: handlers}],
    PreCompact: [{matcher: 'manual', hooks: handlers}],
    SubagentStop: [{matcher: 'worker', hooks: handlers}],
    Interrupt: [{matcher: 'user', hooks: handlers}],
    Stop: [{matcher: '*', hooks: handlers}],
  }
  const pkg = build([
    file(MANIFEST, JSON.stringify({name: 'native-codex'})),
    file('hooks/hooks.json', JSON.stringify({hooks})),
  ])
  const lines = (compile = true) =>
    Object.fromEntries(
      Object.entries(portabilityReport(pkg, {compile})).map(([harness, entries]) => [
        harness,
        entries.map((e) => `${e.status} ${e.kind} ${e.name}: ${e.detail}`),
      ]),
    )
  const fields = {
    'claude-code': [
      'approximated hook SubagentStop/worker: Claude Code tests this matcher against agent_type, Codex against codex_agent_type',
      'approximated hook Interrupt/user: Codex ignores this matcher; Claude Code tests it against source, so this hook may run less often',
    ],
    droid: [
      'approximated hook SubagentStop/worker: Droid ignores the matcher, so this hook runs on every SubagentStop',
      'dropped hook Interrupt: Droid does not run Interrupt hooks',
    ],
  }

  it('names kept mcp__ and regex matchers, a group left with no tool, and matched fields that differ', () => {
    const tools = (name: string) => [
      'approximated hook PreToolUse/mcp__fs__read: mcp__fs__read kept as written; plugin server names differ per harness',
      `approximated hook PreToolUse/mcp__fs__.*: regex tested against ${name} tool names`,
      `dropped hook PreToolUse/update_plan: no ${name} tool matches`,
    ]
    // Spec 0008 §2: a Codex-layout source reaches Codex byte-identical, with no line.
    expect(lines()).toEqual({
      'claude-code': [...tools('Claude Code'), ...fields['claude-code']],
      codex: [],
      droid: [...tools('Droid'), ...fields.droid],
    })
  })

  it('with compile disabled maps no tool name and says so once per hooks file', () => {
    const disabled = 'approximated hook hooks: tool names not mapped (compile is disabled)'
    expect(lines(false)).toEqual({
      'claude-code': [...fields['claude-code'], disabled],
      codex: [],
      droid: [...fields.droid, disabled],
    })
  })
})
