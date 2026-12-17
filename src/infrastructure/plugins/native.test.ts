import {createHash} from 'node:crypto'
import {readdirSync, readFileSync, statSync} from 'node:fs'
import {cp, mkdir, writeFile} from 'node:fs/promises'
import {basename, join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import type {PluginFile, PluginLock} from '@domain/plugins'
import {emptyPluginLock, hashDelivered, NATIVE_MESSAGES as M, PLUGIN_EMITTERS, portabilityReport} from '@domain/plugins'
import {fixtureFiles, NATIVE_CLAUDE_DIR, NATIVE_DROID_DIR} from '@e2e/fixtures/plugin-packages'

import {lockPlugins, pluginCacheFiles, serializePluginLock} from '.'
import {readCachedPlugin} from './cache'
import {checkPluginFiles} from './check'
import {PluginValidationError} from './errors'
import {checkNativeManifest} from './manifest'

const DROID = '.factory-plugin/plugin.json'
const CLAUDE = '.claude-plugin/plugin.json'
const file = (path: string, value: unknown): PluginFile => ({
  path,
  content: new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)),
})
const base = {name: 'demo', version: '1.0.0'}
const {claude: emitClaude, factory: emitFactory} = PLUGIN_EMITTERS
const droidPackage = (...files: PluginFile[]) => checkPluginFiles([file(DROID, base), ...files])

describe('0006-AC-2 native manifests (§2)', () => {
  it('carries name, version and description; ignores metadata; accepts default component locations', () => {
    const raw = {
      ...base,
      description: 'Demo',
      $schema: 'https://example.com/plugin.json',
      author: {name: 'A'},
      keywords: ['x'],
      skills: './skills/',
      commands: ['./commands'],
      agents: './agents/',
      hooks: './hooks/hooks.json',
      mcpServers: './.mcp.json',
      outputStyles: 'output-styles/',
    }
    expect(checkNativeManifest(CLAUDE, raw)).toEqual({
      manifest: {name: 'demo', version: '1.0.0', description: 'Demo', forge: {}},
      errors: [],
    })
  })

  it('fails a missing or non-SemVer version with the spec text and the JSON line to add', () => {
    expect(checkNativeManifest(DROID, {name: 'demo'}).errors).toEqual([
      '.factory-plugin/plugin.json: "version" is missing. Forge locks and refreshes a plugin by its version. Add it in a fork or local copy, not upstream (Claude Code pins a plugin that declares a version until the version changes): "version": "0.1.0",',
    ])
    expect(checkNativeManifest(DROID, {name: 'demo', version: '1.0'}).errors[0]).toStartWith(
      '.factory-plugin/plugin.json: "1.0" is not SemVer. Forge locks',
    )
  })

  it('fails a bad name, dependencies and non-default component paths with their texts', () => {
    expect(checkNativeManifest(CLAUDE, {...base, name: 'Bad Name'}).errors).toEqual([M.name(CLAUDE, 'Bad Name')])
    expect(checkNativeManifest(CLAUDE, {...base, dependencies: ['other']}).errors).toEqual([
      '.claude-plugin/plugin.json: "dependencies" is not supported: forge does not resolve plugin dependencies. Add each one as its own plugins: entry.',
    ])
    expect(checkNativeManifest(CLAUDE, {...base, commands: ['./commands/', './extra/']}).errors).toEqual([
      '.claude-plugin/plugin.json: "commands" points at ["./commands/","./extra/"]; forge reads commands only from ./commands. Move the files there in a fork or local copy, or remove the key.',
    ])
    expect(checkNativeManifest(CLAUDE, {...base, mcpServers: {notes: {command: 'notes'}}}).errors[0]).toContain(
      '"mcpServers" points at {"notes":{"command":"notes"}}; forge reads MCP servers only from ./.mcp.json',
    )
  })

  it('reads a field named like an inherited Object property as an unknown field, not a component key', () => {
    const raw = {...base, constructor: 'custom', toString: 1}
    expect(checkNativeManifest(DROID, raw)).toEqual({
      manifest: {...base, forge: {}, droppedFields: ['constructor', 'toString']},
      errors: [],
    })
  })

  it('reports other behavior fields as dropped manifest lines', () => {
    const check = droidPackage(file(CLAUDE, base))
    expect(check.errors).toEqual([])
    const dropped = checkPluginFiles([file(DROID, {...base, defaultEnabled: true})])
    expect(portabilityReport(dropped.pkg!)).toEqual({
      droid: [
        {
          kind: 'manifest',
          name: 'defaultEnabled',
          status: 'dropped',
          detail: 'manifest field "defaultEnabled" is not delivered',
        },
      ],
    })
  })
})

describe('0006-AC-1 checks that need both native manifests', () => {
  it('fails disagreeing names or versions with NativeManifestConflict', () => {
    expect(droidPackage(file(CLAUDE, {...base, version: '2.0.0'})).errors).toEqual([
      '.factory-plugin/plugin.json and .claude-plugin/plugin.json disagree on "version": "1.0.0" vs "2.0.0"',
    ])
    expect(droidPackage(file(CLAUDE, {version: '1.0.0'})).errors).toEqual([
      '.factory-plugin/plugin.json and .claude-plugin/plugin.json disagree on "name": "demo" vs null',
    ])
  })

  it('warns once per native manifest next to plugin.json and reads plugin.json', () => {
    const manifest = {$schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', ...base}
    const check = checkPluginFiles([file('plugin.json', manifest), file(DROID, base), file(CLAUDE, base)])
    expect(check.pkg?.layout).toBe('agent-plugins')
    expect(check.warnings).toEqual([M.ignoredManifest(DROID), M.ignoredManifest(CLAUDE)])
  })
})

describe('0006-AC-3 validation names on-disk paths', () => {
  it("names Droid's root hooks.json, and fails a forge/ directory as in 0003", () => {
    expect(droidPackage(file('hooks.json', '{nope')).errors[0]).toStartWith('hooks.json: not valid JSON')
    expect(droidPackage(file('forge/x.md', 'x')).errors).toEqual([
      'forge/x.md: the forge/ directory is reserved for forge-generated plugin files',
    ])
  })
})

describe('0006-AC-5 native MCP validation (§4, security)', () => {
  const mcp = (path: string, servers: unknown) => droidPackage(file(path, {mcpServers: servers}))
  const cases: Array<[string, unknown, string]> = [
    [
      'no command or url',
      {s: {args: []}},
      'mcp.json/mcpServers/s: must be an object with a string "command" or a string "url"',
    ],
    ['relative url', {s: {url: '/mcp'}}, 'mcp.json/mcpServers/s/url: must be an absolute URL'],
    ['ftp url', {s: {url: 'ftp://example.com/mcp'}}, 'mcp.json/mcpServers/s/url: must use http or https'],
    [
      'user information',
      {s: {url: 'https://u:p@example.com/mcp'}},
      'mcp.json/mcpServers/s/url: must not contain user information',
    ],
    ['fragment', {s: {url: 'https://example.com/mcp#x'}}, 'mcp.json/mcpServers/s/url: must not contain a fragment'],
    [
      'plain http to a remote host',
      {s: {url: 'http://example.com/mcp'}},
      'mcp.json/mcpServers/s/url: must use https for a non-loopback host',
    ],
    [
      'bad header name',
      {s: {url: 'https://example.com', headers: {'a b': 'x'}}},
      'mcp.json/mcpServers/s/headers/a b: is not a valid HTTP header name',
    ],
    [
      'duplicate header',
      {s: {url: 'https://example.com', headers: {'X-Key': '1', 'x-key': '2'}}},
      'mcp.json/mcpServers/s/headers/x-key: duplicates another header name (names are case-insensitive)',
    ],
    [
      'command escaping the root',
      {s: {command: '${DROID_PLUGIN_ROOT}/../bin/x'}},
      'mcp.json/mcpServers/s/command: resolves outside the plugin root',
    ],
    [
      './ command escaping the root',
      {s: {command: './../x'}},
      'mcp.json/mcpServers/s/command: resolves outside the plugin root',
    ],
  ]
  it.each(cases)('rejects %s with the on-disk path', (_name, servers, error) =>
    expect(mcp('mcp.json', servers).errors).toEqual([error]),
  )

  it('rejects a file that is not a server map, and names .mcp.json in its own messages', () => {
    expect(droidPackage(file('mcp.json', [])).errors).toEqual([
      'mcp.json: must be a JSON object whose "mcpServers" is an object of servers',
    ])
    expect(mcp('.mcp.json', {s: {url: 'http://example.com'}}).errors).toEqual([
      '.mcp.json/mcpServers/s/url: must use https for a non-loopback host',
    ])
  })

  it('accepts args, inferred transports and plugin-root commands; warns on a credential header', () => {
    const check = mcp('mcp.json', {
      local: {command: '${CLAUDE_PLUGIN_ROOT}/bin/server', args: ['--stdio']},
      shell: {command: 'npx', args: ['-y', 'server']},
      remote: {url: 'http://127.0.0.1:8080/mcp', headers: {Authorization: 'Bearer x'}},
    })
    expect(check.errors).toEqual([])
    expect(check.warnings).toEqual([
      'mcp.json/mcpServers/remote/headers/Authorization: carries credentials; headers are visible package data',
    ])
  })

  it('fails a native file and an explicit layer folder file that define the same component, whatever is valid', () => {
    const schemaMcp = {$schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: {}}
    const check = droidPackage(
      file('dev.crucibledx.forge/mcp.json', schemaMcp),
      file('mcp.json', {mcpServers: {s: {url: 'http://example.com/mcp'}}}),
    )
    expect(check.pkg).toBeUndefined()
    expect(check.errors).toEqual([
      'mcp.json: defines the mcp "mcp" that dev.crucibledx.forge/mcp.json already defines; keep one of them',
    ])
    const hooks = droidPackage(
      file('dev.crucibledx.forge/hooks/hooks.json', {hooks: {}}),
      file('hooks/hooks.json', {}),
      file('hooks/guard.sh', 'exit 0'),
    )
    expect(hooks.errors).toEqual([
      'hooks/hooks.json: defines the hook "hooks" that dev.crucibledx.forge/hooks already defines; keep one of them',
    ])
  })

  it('validates a Droid mcp.json declaring the Agent Plugins $schema with the vendored schema', () => {
    const schema = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'
    const check = droidPackage(file('mcp.json', {$schema: schema, mcpServers: {s: {command: 'x'}}}))
    expect(check.errors.join('\n')).toContain('mcp.json/mcpServers/s: missing required field "type"')
  })
})

describe('0006-AC-19 userConfig, channels and inline lspServers (§2)', () => {
  const manifestOf = (delivered: PluginFile[]) =>
    JSON.parse(new TextDecoder().decode(delivered.find((f) => f.path === CLAUDE)!.content))
  const fixture = (dir: string, manifestPath: string) => {
    const files = fixtureFiles(dir)
    const raw = JSON.parse(new TextDecoder().decode(files.find((f) => f.path === manifestPath)!.content))
    const {pkg, errors} = checkPluginFiles(files)
    expect(errors).toEqual([])
    return {raw, pkg: pkg!}
  }

  it('native-claude: copied verbatim into the Claude Code manifest', () => {
    const {raw, pkg} = fixture(NATIVE_CLAUDE_DIR, CLAUDE)
    expect(manifestOf(emitClaude(pkg).plugin)).toEqual({
      name: raw.name,
      version: raw.version,
      description: raw.description,
      userConfig: raw.userConfig,
      channels: raw.channels,
      lspServers: raw.lspServers,
    })
  })

  it('native-droid: left out of the Droid tree and reported as dropped lines for Droid', () => {
    const {raw, pkg} = fixture(NATIVE_DROID_DIR, DROID)
    expect(manifestOf(emitFactory(pkg).plugin)).toEqual({
      name: raw.name,
      version: raw.version,
      description: raw.description,
    })
    const droid = portabilityReport(pkg).droid!.filter((entry) => entry.kind === 'manifest')
    expect(droid.map((entry) => `${entry.status} ${entry.name}: ${entry.detail}`)).toEqual([
      'dropped userConfig: "userConfig" is passed to Claude Code only; Droid plugins do not read it',
      'dropped channels: "channels" is passed to Claude Code only; Droid plugins do not read it',
      'dropped lspServers: "lspServers" is passed to Claude Code only; Droid plugins do not read it',
    ])
  })
})
describe('0006-AC-4 nothing is renamed (§3)', () => {
  const dir = useTmpDir('native-plugin-lock')
  /** skills-lock v2 framing over the directory as it is on disk, independent of the package reader. */
  const directoryHash = (root: string) => {
    const paths = readdirSync(root, {recursive: true, encoding: 'utf8'})
      .map((path) => path.replaceAll('\\', '/'))
      .filter((path) => statSync(join(root, path)).isFile())
      .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)))
    const hash = createHash('sha256')
    for (const path of paths) {
      const content = readFileSync(join(root, path))
      hash.update(`${path}\0${content.length}\0`).update(content)
    }
    return hash.digest('hex')
  }

  it.each([
    ['native-claude', NATIVE_CLAUDE_DIR, 'claude-code'],
    ['native-droid', NATIVE_DROID_DIR, 'droid'],
  ] as const)(
    '%s: contentHash is the directory hash, the cache keeps native paths, a cache hit keeps the outputs',
    async (name, fixture, harness) => {
      const source = join(dir(), name)
      await cp(fixture, source, {recursive: true})
      const cacheRoot = join(dir(), '.crucible', 'plugins')
      const sync = (previous: PluginLock) =>
        lockPlugins({
          plugins: [{name: basename(source), source: {type: 'local', path: source}}],
          lock: previous,
          context: {root: dir(), home: dir()},
          cacheRoot,
          defaultHarnesses: [harness],
          deliver: {'claude-code': emitClaude, droid: emitFactory},
        })
      const first = await sync(emptyPluginLock())
      const [locked] = first.plugins
      expect(locked.entry.contentHash).toBe(directoryHash(source))

      const cached = pluginCacheFiles(locked.entry, locked.pkg.files, locked.outputs)
      const sourceCopy = `${locked.entry.name}/${locked.entry.version}/source/`
      expect(
        cached.filter((file) => file.path.startsWith(sourceCopy)).map((file) => file.path.slice(sourceCopy.length)),
      ).toEqual(fixtureFiles(fixture).map((file) => file.path))
      for (const file of cached) {
        await mkdir(join(cacheRoot, file.path, '..'), {recursive: true})
        await writeFile(join(cacheRoot, file.path), file.content)
      }
      expect((await readCachedPlugin(cacheRoot, locked.entry))?.map((file) => file.path)).toEqual(
        locked.pkg.files.map((file) => file.path),
      )

      const again = await sync(first.lock)
      expect(again.plugins[0].action).toBe('locked')
      expect(serializePluginLock(again.lock)).toBe(serializePluginLock(first.lock))
      expect(hashDelivered(again.plugins[0].outputs[harness])).toBe(first.lock.plugins[0].outputs[harness])
    },
  )
})

describe('0006 part 1: a native plugin reaches only its own harness', () => {
  const dir = useTmpDir('native-plugin-cross')
  it.each([
    ['native-droid', NATIVE_DROID_DIR, 'droid', 'claude-code'],
    ['native-claude', NATIVE_CLAUDE_DIR, 'claude-code', 'droid'],
  ] as const)(
    '%s: targeting the other harness fails naming the plugin and the next step',
    async (name, fixture, own, other) => {
      const source = join(dir(), name)
      await cp(fixture, source, {recursive: true})
      const sync = (defaultHarnesses: string[]) =>
        lockPlugins({
          plugins: [{name, source: {type: 'local', path: source}}],
          lock: emptyPluginLock(),
          context: {root: dir(), home: dir()},
          cacheRoot: join(dir(), '.crucible', 'plugins'),
          defaultHarnesses,
          deliver: {'claude-code': emitClaude, droid: emitFactory},
        })
      const error = await sync([own, other]).catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(PluginValidationError)
      expect((error as PluginValidationError).plugin).toBe(name)
      expect((error as PluginValidationError).errors).toEqual([M.crossHarness(own, other)])
      expect(M.crossHarness('droid', 'claude-code')).toBe(
        '.factory-plugin/plugin.json: a droid plugin is delivered only to Droid in this release; delivering it to ' +
          'Claude Code needs cross-harness conversion, which is coming in the next release step. Set ' +
          '"harnesses: [droid]" on its plugins: entry.',
      )
      const [locked] = (await sync([own])).plugins
      expect(Object.keys(locked.outputs)).toEqual([own])
    },
  )
})
