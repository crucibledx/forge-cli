import {createHash} from 'node:crypto'
import {readdirSync, readFileSync, statSync} from 'node:fs'
import {cp, mkdir, symlink, writeFile} from 'node:fs/promises'
import {basename, join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {COMPILE_SUPPORT, UNPRICED_BUDGET} from '@domain/compile'
import {effectiveCompileConfig} from '@domain/config/types'
import type {PluginFile, PluginLock, PluginPackage} from '@domain/plugins'
import {emptyPluginLock, hashDelivered, NATIVE_MESSAGES as M, PLUGIN_EMITTERS, portabilityReport} from '@domain/plugins'
import {
  fixtureFiles,
  NATIVE_CLAUDE_BARE_DIR,
  NATIVE_CLAUDE_DIR,
  NATIVE_CLAUDE_VERSIONLESS_DIR,
  NATIVE_CODEX_DIR,
  NATIVE_DROID_DIR,
} from '@e2e/fixtures/plugin-packages'

import {lockPlugins, marketplaceCatalog, pluginCacheFiles, serializePluginLock} from '.'
import {readCachedPlugin} from './cache'
import {checkPluginDirectory, checkPluginFiles} from './check'
import {checkNativeManifest, SEMVER} from './manifest'
import {installedCopyCheck} from './source'

const DROID = '.factory-plugin/plugin.json'
const CLAUDE = '.claude-plugin/plugin.json'
const file = (path: string, value: unknown): PluginFile => ({
  path,
  content: new TextEncoder().encode(typeof value === 'string' ? value : JSON.stringify(value)),
})
const base = {name: 'demo', version: '1.0.0'}
const {claude: emitClaude, factory: emitFactory} = PLUGIN_EMITTERS
const droidPackage = (...files: PluginFile[]) => checkPluginFiles([file(DROID, base), ...files])
const native = (path: string, raw: unknown) => checkNativeManifest(path, raw, '0123456789abcdef'.repeat(4))

describe('0006-AC-2 native manifests (§2)', () => {
  it('carries name, version and description; keeps metadata only for the Codex manifest; accepts default component locations', () => {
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
    expect(native(CLAUDE, raw)).toEqual({
      manifest: {
        name: 'demo',
        version: '1.0.0',
        description: 'Demo',
        forge: {},
        metadata: {author: {name: 'A'}, keywords: ['x']},
      },
      errors: [],
    })
  })

  it('fails a non-SemVer version, rendered as JSON, with the spec text (null, "" and non-strings too)', () => {
    const cases: Array<[unknown, string]> = [
      ['1.0', '"1.0"'],
      [null, 'null'],
      ['', '""'],
      [1, '1'],
    ]
    for (const [version, shown] of cases)
      expect(native(DROID, {name: 'demo', version}).errors).toEqual([
        `.factory-plugin/plugin.json: ${shown} is not SemVer. Forge locks and refreshes a plugin by its version: use SemVer, such as "version": "0.1.0", or remove "version" so forge synthesizes one.`,
      ])
  })

  it('synthesizes the version of a manifest without a "version" key from the content hash (part 3)', () => {
    expect(native(CLAUDE, {name: 'demo'})).toEqual({
      manifest: {name: 'demo', version: '0.0.0+content-0123456789ab', forge: {}, synthesized: 'no-version'},
      errors: [],
    })
  })
  it('fails a bad name, dependencies and non-default component paths with their texts', () => {
    expect(native(CLAUDE, {...base, name: 'Bad Name'}).errors).toEqual([M.name(CLAUDE, 'Bad Name')])
    expect(native(CLAUDE, {...base, dependencies: ['other']}).errors).toEqual([
      '.claude-plugin/plugin.json: "dependencies" is not supported: forge does not resolve plugin dependencies. Add each one as its own plugins: entry.',
    ])
    expect(native(CLAUDE, {...base, commands: ['./commands/', './extra/']}).errors).toEqual([
      '.claude-plugin/plugin.json: "commands" points at ["./commands/","./extra/"]; forge reads commands only from ./commands. Move the files there in a fork or local copy, or remove the key.',
    ])
    expect(native(CLAUDE, {...base, mcpServers: {notes: {command: 'notes'}}}).errors[0]).toContain(
      '"mcpServers" points at {"notes":{"command":"notes"}}; forge reads MCP servers only from ./.mcp.json',
    )
  })

  it('reads a field named like an inherited Object property as an unknown field, not a component key', () => {
    const raw = {...base, constructor: 'custom', toString: 1}
    expect(native(DROID, raw)).toEqual({
      manifest: {...base, forge: {}, droppedFields: [{field: 'constructor'}, {field: 'toString'}]},
      errors: [],
    })
  })

  it('reports other behavior fields as dropped manifest lines for both harnesses', () => {
    const check = droidPackage(file(CLAUDE, base))
    expect(check.errors).toEqual([])
    const dropped = checkPluginFiles([file(DROID, {...base, defaultEnabled: true})])
    expect(portabilityReport(dropped.pkg!)['claude-code']).toEqual([
      {
        kind: 'manifest',
        name: 'defaultEnabled',
        status: 'dropped',
        detail: 'manifest field "defaultEnabled" is not delivered',
      },
    ])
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

  it('fails a version in only one manifest, shown as missing, and synthesizes one in neither (part 3)', () => {
    expect(droidPackage(file(CLAUDE, {name: 'demo'})).errors).toEqual([
      '.factory-plugin/plugin.json and .claude-plugin/plugin.json disagree on "version": "1.0.0" vs missing',
    ])
    expect(checkPluginFiles([file(DROID, {name: 'demo'}), file(CLAUDE, base)]).errors).toEqual([
      '.factory-plugin/plugin.json and .claude-plugin/plugin.json disagree on "version": missing vs "1.0.0"',
    ])
    const versionless = checkPluginFiles([file(DROID, {name: 'demo'}), file(CLAUDE, {name: 'demo'})])
    expect(versionless.errors).toEqual([])
    expect(versionless.pkg?.manifest.synthesized).toBe('no-version')
    expect(versionless.pkg?.manifest.version).toMatch(/^0\.0\.0\+content-[0-9a-f]{12}$/)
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
  it.each([
    ['native-claude', NATIVE_CLAUDE_DIR, CLAUDE],
    ['native-droid', NATIVE_DROID_DIR, DROID],
  ])('%s: copied verbatim into the Claude Code manifest and dropped for Droid', (_name, dir, manifestPath) => {
    const files = fixtureFiles(dir)
    const raw = JSON.parse(new TextDecoder().decode(files.find((f) => f.path === manifestPath)!.content))
    const {pkg, errors} = checkPluginFiles(files)
    expect(errors).toEqual([])
    const manifestOf = (delivered: PluginFile[]) =>
      JSON.parse(new TextDecoder().decode(delivered.find((f) => f.path === CLAUDE)!.content))
    expect(manifestOf(emitClaude(pkg!).plugin)).toEqual({
      name: raw.name,
      version: raw.version,
      description: raw.description,
      userConfig: raw.userConfig,
      channels: raw.channels,
      lspServers: raw.lspServers,
    })
    expect(manifestOf(emitFactory(pkg!).plugin)).toEqual({
      name: raw.name,
      version: raw.version,
      description: raw.description,
    })
    const droid = portabilityReport(pkg!).droid.filter((entry) => entry.kind === 'manifest')
    expect(droid.map((entry) => `${entry.status} ${entry.name}: ${entry.detail}`)).toEqual([
      'dropped userConfig: "userConfig" is passed to Claude Code only; Droid plugins do not read it',
      'dropped channels: "channels" is passed to Claude Code only; Droid plugins do not read it',
      'dropped lspServers: "lspServers" is passed to Claude Code only; Droid plugins do not read it',
      ...(raw.defaultEnabled ? ['dropped defaultEnabled: manifest field "defaultEnabled" is not delivered'] : []),
    ])
  })
})

describe('0006-AC-2 synthesized versions per harness (§2, part 3)', () => {
  const dir = useTmpDir('native-synthesized')
  const fakeCompile = (changed: boolean) => (input: {packages: PluginPackage[]}) => ({
    packages: input.packages.map((pkg) => ({pkg, changed})),
    links: {},
    components: [],
    diagnostics: [],
    budget: UNPRICED_BUDGET,
    stored: [],
  })
  const sync = async (fixture: string, name: string, changed: boolean) => {
    const source = join(dir(), basename(fixture))
    await cp(fixture, source, {recursive: true})
    const result = await lockPlugins({
      plugins: [{name, source: {type: 'local', path: source}}],
      lock: emptyPluginLock(),
      context: {root: dir(), home: dir()},
      cacheRoot: join(dir(), '.crucible', 'plugins'),
      defaultHarnesses: ['claude-code', 'droid'],
      deliver: {'claude-code': emitClaude, droid: emitFactory},
      compile: {
        scope: 'project',
        config: effectiveCompileConfig(),
        support: COMPILE_SUPPORT,
        run: fakeCompile(changed) as never,
      },
    })
    return result.plugins[0]
  }
  const treeManifest = (files: PluginFile[]) =>
    JSON.parse(new TextDecoder().decode(files.find((f) => f.path === CLAUDE)!.content))

  it.each([
    ['native-claude-versionless', NATIVE_CLAUDE_VERSIONLESS_DIR, 'native-claude-versionless', 'no-version'],
    ['native-claude-bare', NATIVE_CLAUDE_BARE_DIR, 'configured-name', 'no-manifest'],
  ])('%s: compile changed no byte', async (_label, fixture, name, synthesized) => {
    const {entry, pkg, outputs} = await sync(fixture, name, false)
    const h = entry.contentHash.slice(0, 12)
    expect(pkg.manifest).toMatchObject({name, synthesized})
    expect(entry.version).toBe(`0.0.0+content-${h}`)
    expect(entry.emitted).toEqual({'claude-code': `0.0.0-content-${h}`})
    const versions = {droid: `0.0.0+content-${h}`, 'claude-code': `0.0.0-content-${h}`}
    for (const harness of ['droid', 'claude-code'] as const) {
      expect(SEMVER.test(versions[harness])).toBe(true)
      expect(treeManifest(outputs[harness].plugin)).toMatchObject({name, version: versions[harness]})
      expect(JSON.parse(marketplaceCatalog('m', harness, [entry])).plugins).toEqual([
        {name, version: versions[harness], source: `./${name}/${versions[harness]}/${harness}`},
      ])
      const paths = pluginCacheFiles(entry, pkg.files, outputs).map((f) => f.path)
      expect(paths).toContain(`${name}/${versions[harness]}/${harness}/${CLAUDE}`)
      for (const path of ['skills/hello/SKILL.md', 'commands/greet.md'])
        expect(outputs[harness].plugin.map((f) => f.path)).toContain(path)
    }
    expect(pkg.manifestPath).toBe(synthesized === 'no-manifest' ? null : CLAUDE)
  })

  it.each([
    ['native-claude-versionless', NATIVE_CLAUDE_VERSIONLESS_DIR, 'native-claude-versionless'],
    ['native-claude-bare', NATIVE_CLAUDE_BARE_DIR, 'configured-name'],
  ])('%s: compile changed bytes', async (_label, fixture, name) => {
    const {entry, pkg, outputs} = await sync(fixture, name, true)
    const h = entry.contentHash.slice(0, 12)
    // The suffix hashes each harness's unstamped tree with that harness's source version in place.
    const unstamped = {
      droid: emitFactory(pkg),
      'claude-code': emitClaude({...pkg, manifest: {...pkg.manifest, version: `0.0.0-content-${h}`}}),
    }
    const versions = {
      droid: `0.0.0+content-${h}.c.${hashDelivered(unstamped.droid).slice(0, 8)}`,
      'claude-code': `0.0.0-content-${h}.c-${hashDelivered(unstamped['claude-code']).slice(0, 8)}`,
    }
    expect(entry.version).toBe(`0.0.0+content-${h}`)
    expect(entry.emitted).toEqual(versions)
    for (const harness of ['droid', 'claude-code'] as const) {
      expect(SEMVER.test(versions[harness])).toBe(true)
      expect(treeManifest(outputs[harness].plugin)).toMatchObject({name, version: versions[harness]})
      expect(JSON.parse(marketplaceCatalog('m', harness, [entry])).plugins[0].source).toBe(
        `./${name}/${versions[harness]}/${harness}`,
      )
    }
  })

  it('names a manifest-less package by its basename in validate, and fails a basename that is not a plugin name', async () => {
    const good = join(dir(), 'my-plugin')
    const bad = join(dir(), 'Bad Name')
    for (const target of [good, bad]) await cp(NATIVE_CLAUDE_BARE_DIR, target, {recursive: true})
    expect((await checkPluginDirectory(good)).pkg?.manifest.name).toBe('my-plugin')
    expect((await checkPluginDirectory(bad)).errors).toEqual([M.name(bad, 'Bad Name')])
  })
  it('counts empty manifest and component directories on disk in layout detection (§1)', async () => {
    for (const manifestDir of ['.claude-plugin', '.factory-plugin']) {
      const root = join(dir(), `with-${manifestDir}`, 'my-plugin')
      await cp(NATIVE_CLAUDE_BARE_DIR, root, {recursive: true})
      await mkdir(join(root, manifestDir))
      expect((await checkPluginDirectory(root)).errors).toEqual([M.noManifest])
      const synced = lockPlugins({
        plugins: [{name: 'my-plugin', source: {type: 'local', path: root}}],
        lock: emptyPluginLock(),
        context: {root: dir(), home: dir()},
        cacheRoot: join(dir(), '.crucible', 'plugins'),
        defaultHarnesses: ['claude-code'],
        deliver: {'claude-code': emitClaude},
      })
      expect(await synced.catch((error: unknown) => String(error))).toContain(M.noManifest)
    }
    const empty = join(dir(), 'empty-skills', 'my-plugin')
    await mkdir(join(empty, 'skills'), {recursive: true})
    await writeFile(join(empty, 'README.md'), 'Nothing yet\n')
    expect((await checkPluginDirectory(empty)).pkg?.manifest).toMatchObject({
      name: 'my-plugin',
      synthesized: 'no-manifest',
    })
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
    ['native-claude', NATIVE_CLAUDE_DIR],
    ['native-droid', NATIVE_DROID_DIR],
    ['native-codex', NATIVE_CODEX_DIR],
  ])(
    '%s: contentHash is the directory hash, the cache keeps native paths, a cache hit keeps the outputs',
    async (name, fixture) => {
      const source = join(dir(), name)
      await cp(fixture, source, {recursive: true})
      const cacheRoot = join(dir(), '.crucible', 'plugins')
      const sync = (previous: PluginLock) =>
        lockPlugins({
          plugins: [{name: basename(source), source: {type: 'local', path: source}}],
          lock: previous,
          context: {root: dir(), home: dir()},
          cacheRoot,
          defaultHarnesses: ['claude-code', 'droid'],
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
      for (const harness of ['claude-code', 'droid'] as const)
        expect(hashDelivered(again.plugins[0].outputs[harness])).toBe(first.lock.plugins[0].outputs[harness])
    },
  )
})

describe('0006-AC-23 installed-copy check', () => {
  const dir = useTmpDir('installed-copy')
  it('compares real paths, so a cache root that is a symlink still matches', async () => {
    const home = join(dir(), 'home')
    const elsewhere = join(dir(), 'droid-cache')
    await mkdir(join(elsewhere, 'market', 'demo'), {recursive: true})
    await mkdir(join(home, '.factory', 'plugins'), {recursive: true})
    await symlink(elsewhere, join(home, '.factory', 'plugins', 'cache'), 'junction')
    await mkdir(join(dir(), 'source'), {recursive: true})

    const warned = M.installedCopy('shown')
    expect(await installedCopyCheck('shown', join(elsewhere, 'market', 'demo'), home)).toBe(warned)
    expect(await installedCopyCheck('shown', join(home, '.factory', 'plugins', 'cache', 'market', 'demo'), home)).toBe(
      warned,
    )
    expect(await installedCopyCheck('shown', join(dir(), 'source'), home)).toBeUndefined()
  })
})
