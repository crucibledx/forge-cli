import {isAbsolute, join, relative} from 'node:path'

import type {ComponentKind} from '../harnesses/types'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginComponent, PluginFile, PluginHarnessId, PluginLayout, PluginManifest, PluginPackage} from './types'
import {
  FORGE_NAMESPACE,
  PLUGIN_HARNESSES as H,
  PLUGIN_LAYOUTS as L,
  VENDOR_NAMESPACES,
  VERSION_SYNTHESIZED,
} from './types'

export const MANIFEST_PATHS: Readonly<Record<PluginLayout, string>> = {
  [L.AGENT_PLUGINS]: 'plugin.json',
  [L.DROID]: '.factory-plugin/plugin.json',
  [L.CLAUDE_CODE]: '.claude-plugin/plugin.json',
}
const CODEX_MANIFEST = '.codex-plugin/plugin.json'
const CODEX_FILES = ['.codex-plugin', '.app.json']
export const AGENT_PLUGINS_MCP_SCHEMA = 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json'
/** Droid's root hooks file, read when `hooks/hooks.json` is absent and emitted as `hooks/hooks.json`. */
export const DROID_ROOT_HOOKS = 'hooks.json'

/**
 * Top-level package names that are components, package metadata or a harness loader's location. A package file
 * under one of them is delivered as a component or not at all; every other file is an asset the plugin ships as is.
 */
export const RESERVED_NAMES = new Set([
  'plugin.json',
  'tests',
  FORGE_NAMESPACE,
  ...Object.values(VENDOR_NAMESPACES),
  '.claude-plugin',
  '.factory-plugin',
  ...CODEX_FILES,
  'skills',
  'commands',
  'agents',
  'droids',
  'hooks',
  'output-styles',
  'rules',
  'monitors',
  'mcp.json',
  '.mcp.json',
  'lsp.json',
  '.lsp.json',
  'settings.json',
])
/** Reserved names a native package never reports: metadata, tests, and the Codex files warned about on detection. */
const SILENT_NAMES = new Set(['tests', '.claude-plugin', '.factory-plugin', ...CODEX_FILES])

export const NATIVE_MESSAGES = {
  noManifest:
    'no plugin manifest at the package root: expected plugin.json, .factory-plugin/plugin.json or ' +
    '.claude-plugin/plugin.json, or, for a Claude Code plugin without a manifest, one of skills/, commands/, ' +
    'agents/ or output-styles/',
  codexLayout: `${CODEX_MANIFEST}: Codex plugin layouts are not read yet (forge-cli#138). A root plugin.json with extensions["com.openai"] is read today.`,
  codexFiles: (path: string) => `${path}: Codex files are not delivered`,
  ignoredManifest: (path: string) => `${path}: ignored, plugin.json is the manifest`,
  conflict: (field: string, a: unknown, b: unknown) => {
    const shown = (value: unknown) =>
      value === undefined && field === 'version' ? 'missing' : JSON.stringify(value ?? null)
    return `${MANIFEST_PATHS[L.DROID]} and ${MANIFEST_PATHS[L.CLAUDE_CODE]} disagree on "${field}": ${shown(a)} vs ${shown(b)}`
  },
  version: (manifest: string, version: unknown) =>
    `${manifest}: ${JSON.stringify(version)} is not SemVer. Forge locks and refreshes a plugin by its version: use ` +
    'SemVer, such as "version": "0.1.0", or remove "version" so forge synthesizes one.',
  name: (manifest: string, name: unknown) =>
    `${manifest}: "name" ${JSON.stringify(name ?? null)} is not a valid plugin name ` +
    '(lowercase letters, digits, "." and "-", starting and ending with a letter or digit)',
  componentPaths: (manifest: string, key: string, value: unknown, kind: string, location: string) =>
    `${manifest}: "${key}" points at ${JSON.stringify(value)}; forge reads ${kind} only from ${location}. ` +
    'Move the files there in a fork or local copy, or remove the key.',
  dependencies: (manifest: string) =>
    `${manifest}: "dependencies" is not supported: forge does not resolve plugin dependencies. ` +
    'Add each one as its own plugins: entry.',
  nameMismatch: (manifest: string, name: string) => `${manifest}: name "${name}" does not match the configured name`,
  notDelivered: (path: string, layout: PluginLayout) => `${path}: not read from a ${layout} plugin (not delivered)`,
  schemaMcp: 'mcp.json: not delivered; Droid loads .mcp.json when mcp.json declares the Agent Plugins $schema',
  collision: (path: string, other: string, kind: string, name: string) =>
    `${path}: defines the ${kind} "${name}" that ${other} already defines; keep one of them`,
  installedCopy: (path: string) =>
    `${path} is a harness's installed copy (renamed on install); point forge at the plugin's source`,
}
const M = NATIVE_MESSAGES

/** Spec 0006 §7: where Claude Code and Droid keep the plugin copies they install, renamed by that install. */
const INSTALLED_COPY_ROOTS = [
  ['.claude', 'plugins'],
  ['.factory', 'plugins', 'cache'],
]

/** The directories under `home` that hold the harnesses' installed plugin copies. */
export const installedCopyRoots = (home: string) => INSTALLED_COPY_ROOTS.map((parts) => join(home, ...parts))

/**
 * A warning when `dir`, a local plugin path shown to the user as `shown`, is inside one of `roots`
 * ({@link installedCopyRoots}); compare both in the same canonical form.
 */
export function installedCopyWarning(shown: string, dir: string, roots: readonly string[]): string | undefined {
  const inside = roots.some((root) => {
    const path = relative(root, dir)
    return !path.startsWith('..') && !isAbsolute(path)
  })
  return inside ? M.installedCopy(shown) : undefined
}

export type LayoutResult = {layout: PluginLayout; manifestPath: string | null; warnings: string[]} | {error: string}

/** Claude Code component directories that make a root without a manifest a Claude Code plugin (spec 0006 §1). */
const BARE_COMPONENT_DIRS = ['skills', 'commands', 'agents', 'output-styles']

/**
 * Spec 0006 §1: the package layout, from the package's file paths and the directories at its root (`dirs`, which
 * also names empty directories the paths cannot show).
 */
export function readPluginLayout(paths: readonly string[], dirs: readonly string[] = []): LayoutResult {
  const hasDir = (dir: string) => dirs.includes(dir) || paths.some((path) => path.startsWith(`${dir}/`))
  const present = new Set(paths)
  const warnings = CODEX_FILES.filter((name) => paths.some((path) => path === name || path.startsWith(`${name}/`)))
    .map((name) => (name.includes('.json') ? name : `${name}/`))
    .map(M.codexFiles)
  // Droid never renames a package that has .factory-plugin/, so with both native manifests the layout is droid.
  const natives = [L.DROID, L.CLAUDE_CODE].filter((layout) => present.has(MANIFEST_PATHS[layout]))
  if (present.has(MANIFEST_PATHS[L.AGENT_PLUGINS]))
    return {
      layout: L.AGENT_PLUGINS,
      manifestPath: MANIFEST_PATHS[L.AGENT_PLUGINS],
      warnings: [...natives.map((layout) => M.ignoredManifest(MANIFEST_PATHS[layout])), ...warnings],
    }
  if (natives.length) return {layout: natives[0], manifestPath: MANIFEST_PATHS[natives[0]], warnings}
  if (present.has(CODEX_MANIFEST)) return {error: M.codexLayout}
  const bare = !hasDir('.claude-plugin') && !hasDir('.factory-plugin') && BARE_COMPONENT_DIRS.some(hasDir)
  return bare ? {layout: L.CLAUDE_CODE, manifestPath: null, warnings} : {error: M.noManifest}
}

/**
 * Spec 0006 §2: the version of a package whose manifest declares none, from its skills-lock v2 `contentHash`. It is
 * a function of the locked files, like a declared version, so compile reuse keyed on `contentHash` stays correct.
 */
export const synthesizedVersion = (contentHash: string) => `0.0.0+content-${contentHash.slice(0, 12)}`

/** Spec 0006 §2: the manifest of a Claude Code plugin without one, named by its `plugins[].name` or directory. */
export const bareManifest = (name: string, contentHash: string): PluginManifest => ({
  name,
  version: synthesizedVersion(contentHash),
  forge: {},
  synthesized: VERSION_SYNTHESIZED.NO_MANIFEST,
})

/** Both native manifests in one package must name the same plugin and version. */
export function manifestConflict(droid: unknown, claude: unknown): string | undefined {
  const [a, b] = [droid, claude].map((raw) => (isObject(raw) ? raw : {}))
  const field = ['name', 'version'].find((key) => a[key] !== b[key])
  return field && M.conflict(field, a[field], b[field])
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const METADATA = new Set([
  '$schema',
  'displayName',
  'author',
  'homepage',
  'repository',
  'license',
  'keywords',
  'metadata',
  'category',
  'tags',
  'icon',
])
const PASS_THROUGH = new Set(['userConfig', 'channels'])
/** Component keys and the default locations a native manifest may name: `./` and a trailing `/` are optional. */
const COMPONENT_KEYS: Readonly<Record<string, {kind: string; defaults: string[]}>> = {
  skills: {kind: 'skills', defaults: ['skills']},
  commands: {kind: 'commands', defaults: ['commands']},
  agents: {kind: 'agents', defaults: ['agents', 'droids']},
  hooks: {kind: 'hooks', defaults: ['hooks/hooks.json', 'hooks.json']},
  mcpServers: {kind: 'MCP servers', defaults: ['.mcp.json', 'mcp.json']},
  lspServers: {kind: 'LSP servers', defaults: ['.lsp.json']},
  outputStyles: {kind: 'output styles', defaults: ['output-styles']},
}
const atDefault = (value: unknown, defaults: string[]) =>
  (Array.isArray(value) ? value : [value]).every(
    (entry) => typeof entry === 'string' && defaults.includes(entry.replace(/^\.\//, '').replace(/\/$/, '')),
  )

export interface NativeManifestRules {
  name: RegExp
  nameMax: number
  semver: RegExp
}

/**
 * Spec 0006 §2: a Droid or Claude Code manifest read as 0003's manifest plus the fields passed to Claude Code. A
 * manifest without a `version` key gets the version synthesized from `contentHash`.
 */
export function parseNativeManifest(
  path: string,
  raw: unknown,
  rules: NativeManifestRules,
  contentHash: string,
): {manifest?: PluginManifest; errors: string[]} {
  if (!isObject(raw)) return {errors: [`${path}: must contain a JSON object`]}
  const errors: string[] = []
  const passThrough: Record<string, unknown> = {}
  const droppedFields: string[] = []
  const {name, version, description} = raw
  const synthesized = !Object.hasOwn(raw, 'version')
  if (typeof name !== 'string' || !rules.name.test(name) || name.length > rules.nameMax) errors.push(M.name(path, name))
  if (!synthesized && (typeof version !== 'string' || !rules.semver.test(version)))
    errors.push(M.version(path, version))
  for (const [key, value] of Object.entries(raw)) {
    if (['name', 'version', 'description'].includes(key) || METADATA.has(key)) continue
    const component = Object.hasOwn(COMPONENT_KEYS, key) ? COMPONENT_KEYS[key] : undefined
    if (PASS_THROUGH.has(key) || (key === 'lspServers' && isObject(value))) passThrough[key] = value
    else if (component && !atDefault(value, component.defaults))
      errors.push(M.componentPaths(path, key, value, component.kind, `./${component.defaults[0]}`))
    else if (key === 'dependencies') errors.push(M.dependencies(path))
    else if (!component) droppedFields.push(key)
  }
  if (errors.length) return {errors}
  return {
    manifest: {
      name: name as string,
      version: synthesized ? synthesizedVersion(contentHash) : (version as string),
      ...(typeof description === 'string' ? {description} : {}),
      forge: {},
      ...(Object.keys(passThrough).length ? {passThrough} : {}),
      ...(droppedFields.length ? {droppedFields} : {}),
      ...(synthesized ? {synthesized: VERSION_SYNTHESIZED.NO_VERSION} : {}),
    },
    errors,
  }
}

export interface NativeSlot {
  kind: ComponentKind
  name: string
  root: string
  origin: string
  dialect?: PluginHarnessId
  /** The package path the file is emitted under, when it differs from its on-disk path. */
  path?: string
}

export interface NativeContext {
  paths: ReadonlySet<string>
  /** `mcp.json` declares the Agent Plugins `$schema`: it is Agent Plugins MCP, without a dialect. */
  schemaMcp: boolean
}

export function nativeContext(files: readonly PluginFile[]): NativeContext {
  const mcp = files.find((file) => file.path === 'mcp.json')
  let schemaMcp = false
  try {
    schemaMcp = !!mcp && JSON.parse(new TextDecoder().decode(mcp.content)).$schema === AGENT_PLUGINS_MCP_SCHEMA
  } catch {
    // Not JSON: validation reports it.
  }
  return {paths: new Set(files.map((file) => file.path)), schemaMcp}
}

const MARKDOWN_KINDS: Readonly<Record<string, ComponentKind>> = {commands: K.COMMAND, 'output-styles': K.OUTPUT_STYLE}

/**
 * Spec 0006 §3: the component a native file maps to (kind, name, layer, dialect), `undefined` for an asset or package
 * metadata, or a report line for a reserved name the mapping does not read. A path both harnesses load is shared
 * (`dev.crucibledx.forge/`); a path only one harness loads goes to that harness's vendor layer unless it is the
 * package's own layout.
 */
export function nativeSlot(
  path: string,
  layout: PluginHarnessId,
  context: NativeContext,
): NativeSlot | string | undefined {
  const parts = path.split('/')
  const [top, second] = parts
  const markdown = parts.length === 2 && second.endsWith('.md')
  const layer = (harness: PluginHarnessId) => (harness === layout ? FORGE_NAMESPACE : VENDOR_NAMESPACES[harness])
  const file = (kind: ComponentKind, origin: string, dialect?: PluginHarnessId) => ({
    kind,
    name: markdown ? second.slice(0, -3) : kind,
    root: path,
    origin,
    ...(dialect ? {dialect} : {}),
  })
  if (top === 'skills' && parts.length >= 3) return {kind: K.SKILL, name: second, root: `skills/${second}`, origin: ''}
  if (Object.hasOwn(MARKDOWN_KINDS, top) && markdown) return file(MARKDOWN_KINDS[top], FORGE_NAMESPACE, layout)
  if (top === 'hooks' && parts.length > 1)
    return {kind: K.HOOK, name: 'hooks', root: 'hooks', origin: FORGE_NAMESPACE, dialect: layout}
  if (path === DROID_ROOT_HOOKS && layout === H.DROID)
    return context.paths.has('hooks/hooks.json')
      ? M.notDelivered(path, layout)
      : {
          kind: K.HOOK,
          name: 'hooks',
          root: 'hooks',
          origin: FORGE_NAMESPACE,
          dialect: H.DROID,
          path: 'hooks/hooks.json',
        }
  if (top === 'droids' && markdown) return file(K.AGENT, layer(H.DROID), H.DROID)
  if (top === 'agents' && markdown) return file(K.AGENT, layer(H.CLAUDE_CODE), H.CLAUDE_CODE)
  if (path === 'mcp.json') {
    if (!context.schemaMcp) return file(K.MCP, layer(H.DROID), H.DROID)
    return context.paths.has('.mcp.json') ? M.schemaMcp : file(K.MCP, FORGE_NAMESPACE)
  }
  if (path === '.mcp.json')
    return file(K.MCP, context.schemaMcp ? FORGE_NAMESPACE : layer(H.CLAUDE_CODE), H.CLAUDE_CODE)
  if (path === '.lsp.json') return file(K.LSP, layer(H.CLAUDE_CODE), H.CLAUDE_CODE)
  if (RESERVED_NAMES.has(top) && !SILENT_NAMES.has(top)) return M.notDelivered(path, layout)
}

/** A file of a native package that is never shipped as an asset. */
export const isNativeOnly = (path: string, layout: PluginLayout) => layout === L.DROID && path === DROID_ROOT_HOOKS

const delivers = (pkg: PluginPackage, harness: PluginHarnessId, path: string) =>
  pkg.components[harness].some((component: PluginComponent) =>
    component.files.some((file) => file.path === path || file.path.startsWith(`${path}/`)),
  )

const HARNESS_NAMES: Readonly<Record<PluginHarnessId, string>> = {[H.DROID]: 'Droid', [H.CLAUDE_CODE]: 'Claude Code'}

/**
 * The paths a native layout remaps, per layout: an agent directory names what each harness makes of it, a file the
 * path it is emitted as. A path read the same way as in the layout's own harness gets no line.
 */
interface Remap {
  path: string
  /** An agent directory: the harnesses in the order its line names what each makes of it. */
  agents?: readonly PluginHarnessId[]
  /** The path a file is emitted as. */
  target?: string
}
const REMAPS: Readonly<Record<PluginHarnessId, readonly Remap[]>> = {
  [H.DROID]: [
    {path: 'droids', agents: [H.DROID, H.CLAUDE_CODE]},
    {path: 'agents', agents: [H.CLAUDE_CODE, H.DROID]},
    {path: 'mcp.json', target: '.mcp.json'},
    {path: '.mcp.json'},
    {path: '.lsp.json'},
  ],
  [H.CLAUDE_CODE]: [
    {path: 'droids', agents: [H.DROID, H.CLAUDE_CODE]},
    {path: 'mcp.json', target: '.mcp.json'},
  ],
}
const AGENT_NAMES: Readonly<Record<PluginHarnessId, string>> = {
  [H.DROID]: 'Droid droids',
  [H.CLAUDE_CODE]: 'Claude Code agents',
}

/** One remap line, naming the harnesses whose resolved components carry the path. */
function remapLine({path, agents, target}: Remap, recipients: PluginHarnessId[]) {
  const only = recipients.length === 1 ? ` ${HARNESS_NAMES[recipients[0]]} only` : ''
  if (agents) return `${path}/ → ${recipients.map((harness) => AGENT_NAMES[harness]).join(', ')}${only && ' only'}`
  if (target) return `${path} → ${target}${only && `,${only}`}`
  return `${path} →${only || ' Droid and Claude Code'}`
}

/** Spec 0006 §7: why a package's version was synthesized, or `undefined` for a declared version. */
export function synthesizedVersionLine({manifest, manifestPath}: PluginPackage): string | undefined {
  if (!manifest.synthesized) return undefined
  const reason =
    manifest.synthesized === VERSION_SYNTHESIZED.NO_MANIFEST ? 'no manifest' : `${manifestPath} has no "version"`
  return `version: ${manifest.version} (synthesized: ${reason})`
}

/**
 * Spec 0006 §7: `forge plugin validate`'s layout line, the synthesized version line and one line per path a native
 * layout remaps.
 */
export function layoutLines(pkg: PluginPackage): string[] {
  if (pkg.layout === L.AGENT_PLUGINS) return []
  const lines = [`layout: ${pkg.layout} (${pkg.manifestPath ?? 'no manifest'}), read in place`]
  const version = synthesizedVersionLine(pkg)
  if (version) lines.push(version)
  for (const remap of REMAPS[pkg.layout]) {
    const recipients = (remap.agents ?? [H.DROID, H.CLAUDE_CODE]).filter((harness) =>
      delivers(pkg, harness, remap.path),
    )
    if (recipients.length) lines.push(remapLine(remap, recipients))
  }
  const rootHooks = pkg.files.some((file) => file.path === DROID_ROOT_HOOKS)
  if (pkg.layout === L.DROID && rootHooks && !pkg.files.some((file) => file.path === 'hooks/hooks.json'))
    lines.push('hooks.json → hooks/hooks.json')
  return lines
}
