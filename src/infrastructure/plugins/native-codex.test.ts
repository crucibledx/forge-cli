import {cp, mkdir} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import type {PluginFile} from '@domain/plugins'
import {emptyPluginLock, NATIVE_MESSAGES as M, PLUGIN_EMITTERS, portabilityReport} from '@domain/plugins'
import {fixtureFiles, NATIVE_CODEX_DIR} from '@e2e/fixtures/plugin-packages'

import {lockPlugins} from '.'
import {checkPluginDirectory, checkPluginFiles} from './check'
import {checkNativeManifest} from './manifest'

const CODEX = '.codex-plugin/plugin.json'
const HASH = '0123456789abcdef'.repeat(4)
const file = (path: string, value: unknown): PluginFile => ({
  path,
  content: new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)),
})
const codex = (raw: unknown, name = 'configured') =>
  checkNativeManifest(CODEX, raw, HASH, {layout: 'codex', name, label: name})
const base = {name: 'demo', version: '1.0.0'}
const {claude: emitClaude, factory: emitFactory} = PLUGIN_EMITTERS

describe('0007 AC-2 Codex manifests (spec 0007 §2)', () => {
  it('carries a valid name and description, trims the version and keeps metadata only for the Codex manifest', () => {
    const raw = {
      name: 'demo',
      version: ' 1.2.0 ',
      description: 'Demo',
      author: {name: 'A'},
      homepage: 'https://example.com',
      repository: 'https://example.com/x.git',
      license: 'MIT',
      keywords: ['x'],
      $schema: 'https://example.com/schema.json',
    }
    const metadata = {
      author: {name: 'A'},
      homepage: 'https://example.com',
      repository: 'https://example.com/x.git',
      license: 'MIT',
      keywords: ['x'],
    }
    expect(codex(raw)).toEqual({
      manifest: {name: 'demo', version: '1.2.0', description: 'Demo', forge: {}, metadata},
      errors: [],
    })
  })

  it.each([
    ['absent', {version: '1.0.0'}],
    ['empty', {name: '', version: '1.0.0'}],
  ])('takes plugins[].name for an %s name', (_label, raw) => {
    expect(codex(raw, 'configured').manifest?.name).toBe('configured')
    expect(codex(raw, 'Bad Name').errors).toEqual([M.name('Bad Name', 'Bad Name')])
  })

  it('fails an invalid name with the name error', () => {
    expect(codex({name: 'Bad_Name', version: '1.0.0'}).errors).toEqual([M.name(CODEX, 'Bad_Name')])
    expect(codex({name: 7, version: '1.0.0'}).errors).toEqual([M.name(CODEX, 7)])
  })

  it('fails a non-SemVer version showing the raw value, and synthesizes an absent one', () => {
    expect(codex({...base, version: '1.0'}).errors).toEqual([M.version(CODEX, '1.0')])
    expect(codex({...base, version: ' 1.0 '}).errors).toEqual([M.version(CODEX, ' 1.0 ')])
    expect(codex({name: 'demo'}).manifest).toEqual({
      name: 'demo',
      version: '0.0.0+content-0123456789ab',
      forge: {},
      synthesized: 'no-version',
    })
  })

  it.each([
    ['skills', './skills/'],
    ['skills', './skills'],
    ['skills', ['./skills/']],
    ['commands', './commands/'],
    ['mcpServers', './.mcp.json'],
    ['hooks', './hooks/hooks.json'],
    ['hooks', ['hooks/hooks.json']],
    ['hooks', {}],
    ['hooks', []],
  ])('accepts %s: %j', (key, value) => {
    expect(codex({...base, [key]: value})).toEqual({manifest: {...base, forge: {}}, errors: []})
  })

  const location = (key: string) =>
    ({skills: './skills', commands: './commands', mcpServers: './.mcp.json', hooks: './hooks/hooks.json'})[key]
  const kind = (key: string) =>
    ({skills: 'skills', commands: 'commands', mcpServers: 'MCP servers', hooks: 'hooks'})[key]
  it.each([
    ['hooks', './hooks.json'],
    ['mcpServers', './mcp.json'],
    ['skills', './extra/'],
    ['commands', ['./commands/', './more/']],
    ['mcpServers', {notes: {command: 'notes'}}],
    ['hooks', {hooks: {SessionStart: []}}],
    ['hooks', ['./hooks/hooks.json', './hooks/hooks.json']],
    ['skills', []],
    ['commands', []],
    ['mcpServers', []],
    ['skills', ['./skills/', './skills']],
    ['mcpServers', ['./.mcp.json', '.mcp.json']],
  ])('fails %s: %j with NativeComponentPaths', (key, value) => {
    expect(codex({...base, [key]: value}).errors).toEqual([
      M.componentPaths(CODEX, key, value, kind(key)!, location(key)!),
    ])
  })

  it('fails dependencies with NativeDependencies', () => {
    expect(codex({...base, dependencies: ['other']}).errors).toEqual([M.dependencies(CODEX)])
  })

  it('reports Codex-only fields as dropped manifest lines with their texts, for both harnesses', () => {
    const raw = {
      ...base,
      apps: './.app.json',
      interface: {displayName: 'Demo'},
      agents: './agents/',
      lspServers: './.lsp.json',
      outputStyles: './output-styles/',
      codexSecurity: {review: true},
    }
    const check = checkPluginFiles([file(CODEX, raw)], {name: 'demo'})
    expect(check.errors).toEqual([])
    const expected = [
      ['apps', 'manifest field "apps": Codex apps (connectors) are not delivered'],
      ['interface', 'manifest field "interface": Codex display fields are not delivered'],
      ['agents', 'manifest field "agents": Codex does not read it'],
      ['lspServers', 'manifest field "lspServers": Codex does not read it'],
      ['outputStyles', 'manifest field "outputStyles": Codex does not read it'],
      ['codexSecurity', 'manifest field "codexSecurity" is not delivered'],
    ].map(([name, detail]) => ({kind: 'manifest' as const, name, status: 'dropped' as const, detail}))
    const report = portabilityReport(check.pkg!)
    expect(report.droid).toEqual(expected)
    expect(report['claude-code']).toEqual(expected)
  })
})

describe('0007 AC-2 and AC-3 Codex packages', () => {
  const dir = useTmpDir('native-codex')

  it('reports native-codex per harness: dropped fields, the hook lines, the MCP lines, the nested skill and the script', () => {
    const check = checkPluginFiles(fixtureFiles(NATIVE_CODEX_DIR), {name: 'native-codex'})
    expect(check.errors).toEqual([])
    expect(check.pkg?.manifest).toMatchObject({name: 'native-codex', version: '1.2.0'})
    const lines = (harness: 'droid' | 'claude-code') =>
      portabilityReport(check.pkg!)[harness].map((e) => `${e.status} ${e.kind} ${e.name}: ${e.detail}`)
    const shared = [
      'dropped manifest apps: manifest field "apps": Codex apps (connectors) are not delivered',
      'dropped manifest interface: manifest field "interface": Codex display fields are not delivered',
      'dropped manifest codexSecurity: manifest field "codexSecurity" is not delivered',
    ]
    const codexSkips = (harness: string) => [
      `dropped hook PreModelRequest: ${harness} does not run PreModelRequest hooks`,
      `dropped hook PostModelRequest: ${harness} does not run PostModelRequest hooks`,
      'dropped hook Notification: Codex does not run Notification hooks',
      'dropped hook PostToolUseFailure: Codex does not run PostToolUseFailure hooks',
    ]
    const claudeHooks = [
      'dropped hook PreToolUse/^Bash$: prompt handler removed: Codex skips it',
      'approximated hook PreToolUse/apply_patch: mcp_tool calls server "local"; check that Claude Code names the ' +
        "plugin's server that way",
      'dropped hook PreToolUse/*: agent handler removed: Codex skips it',
      'dropped hook PostToolUse/update_plan: no Claude Code tool matches',
      'approximated hook SubagentStart/worker: Claude Code tests this matcher against agent_type, Codex against ' +
        'codex_agent_type',
      'approximated hook SubagentStop/worker: Claude Code tests this matcher against agent_type, Codex against ' +
        'codex_agent_type',
      'approximated hook Interrupt/user: Codex ignores this matcher; Claude Code tests it against source, so this ' +
        'hook may run less often',
      ...codexSkips('Claude Code'),
    ]
    const droidHooks = [
      'dropped hook PreToolUse/^Bash$: prompt handler removed: Codex skips it',
      'dropped hook PreToolUse/apply_patch: mcp_tool handler removed: Droid does not run it',
      'dropped hook PreToolUse/*: agent handler removed: Codex skips it',
      'dropped hook PostToolUse/update_plan: no Droid tool matches',
      'dropped hook PermissionRequest: Droid does not run PermissionRequest hooks',
      'dropped hook SubagentStart: Droid does not run SubagentStart hooks',
      'approximated hook SubagentStop/worker: Droid ignores the matcher, so this hook runs on every SubagentStop',
      'dropped hook PostCompact: Droid does not run PostCompact hooks',
      'dropped hook Interrupt: Droid does not run Interrupt hooks',
      ...codexSkips('Droid'),
    ]
    const script = (harness: string) =>
      `approximated file scripts/start.sh: references $PLUGIN_ROOT, which ${harness} does not set; not rewritten`
    const skill =
      'approximated skill skills/hello/deep/SKILL.md: Droid and Claude Code load only skills/<name>/SKILL.md; this skill ships as a file of skill hello'
    const mcp = (harness: string) => [
      `approximated mcp workspace: OAuth client for Codex not carried; ${harness} registers its own`,
      'approximated mcp workspace: oauth.callback_port not carried',
      'approximated mcp workspace: oauth_resource not carried',
      `approximated mcp envvars: env_vars not carried; ${harness} starts the server with its own environment`,
      'warning mcp filtered: enabled_tools not carried; every tool of the server is available',
      'warning mcp filtered: disabled_tools not carried; every tool of the server is available',
      'approximated mcp slow: startup_timeout_sec not carried',
      'approximated mcp slow: startup_timeout_ms not carried',
      'approximated mcp slow: tool_timeout_sec not carried',
      'approximated mcp slow: required not carried',
      'dropped mcp disabled: disabled in Codex',
      'dropped mcp extra: experimental_feature not carried',
    ]
    expect(lines('claude-code')).toEqual([
      ...shared,
      ...claudeHooks,
      ...mcp('Claude Code'),
      skill,
      script('Claude Code'),
    ])
    const droidOnly = [
      "warning mcp remote: bearer_token_env_var not carried; set the header in Droid's MCP settings",
      "warning mcp remote: env_http_headers not carried; set the header in Droid's MCP settings",
      "approximated mcp workspace: scopes not carried; Droid requests the server's scopes",
    ]
    expect(lines('droid')).toEqual([...shared, ...droidHooks, ...droidOnly, ...mcp('Droid'), skill, script('Droid')])
  })

  it('names a nameless Codex manifest by its basename in validate, and fails an invalid basename', async () => {
    for (const name of ['my-plugin', 'Bad Name']) {
      const root = join(dir(), name)
      await mkdir(join(root, '.codex-plugin'), {recursive: true})
      await Bun.write(join(root, CODEX), JSON.stringify({version: '1.0.0'}))
      await Bun.write(join(root, 'skills/a/SKILL.md'), '---\nname: a\ndescription: A.\n---\n')
      const check = await checkPluginDirectory(root)
      if (name === 'my-plugin') expect(check.pkg?.manifest.name).toBe('my-plugin')
      else expect(check.errors).toEqual([M.name(root, 'Bad Name')])
    }
  })

  it('takes plugins[].name for a nameless manifest in sync; a different present name fails with name-mismatch', async () => {
    const sync = async (manifest: unknown) => {
      const root = join(dir(), 'pkg')
      await cp(NATIVE_CODEX_DIR, root, {recursive: true})
      await Bun.write(join(root, CODEX), JSON.stringify(manifest))
      return lockPlugins({
        plugins: [{name: 'configured', source: {type: 'local', path: root}}],
        lock: emptyPluginLock(),
        context: {root: dir(), home: dir()},
        cacheRoot: join(dir(), '.crucible', 'plugins'),
        defaultHarnesses: ['claude-code', 'droid'],
        deliver: {'claude-code': emitClaude, droid: emitFactory},
      })
    }
    const named = await sync({version: '1.0.0'})
    expect(named.plugins[0].entry).toMatchObject({name: 'configured', version: '1.0.0'})
    expect(await sync({name: 'other', version: '1.0.0'}).catch(String)).toContain(M.nameMismatch(CODEX, 'other'))
  })

  it('fails a forge/ directory and a skill group without SKILL.md', () => {
    const files = [file(CODEX, base), file('forge/x.md', 'x'), file('skills/group/a/SKILL.md', 'a')]
    expect(checkPluginFiles(files).errors).toEqual([
      'forge/x.md: the forge/ directory is reserved for forge-generated plugin files',
      M.codexSkillGroup('skills/group'),
    ])
  })
})
