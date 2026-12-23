import {parse as parseYaml} from 'yaml'

import {COMPILE_SUPPORT} from '../compile/harness-data'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import {
  CODEX_VARIABLE,
  codexHookLines,
  codexHooksFor,
  COMPILE_DISABLED,
  rewriteCodexVariables,
  rewriteDroidVariables,
} from './dialect'
import {mapPluginVariables} from './emit/canonical'
import {deliveredAssets, HARNESS_NAMES} from './native'
import type {PluginComponent, PluginFile, PluginHarnessId, PluginPackage, PortabilityEntry} from './types'
import {CODEX_DIALECT, PLUGIN_HARNESSES as H, PORTABILITY_STATUSES as S} from './types'

type Line = Omit<PortabilityEntry, 'kind'>
type Server = Record<string, unknown>

export const CODEX_MESSAGES = {
  nestedSkill: (skill: string) =>
    `Droid and Claude Code load only skills/<name>/SKILL.md; this skill ships as a file of skill ${skill}`,
  cwd: (value: string) => `${value} must be a path inside the plugin, with /`,
}

const ROOT = '${CLAUDE_PLUGIN_ROOT}'
const CODEX_ROOT = /^(?:\$\{PLUGIN_ROOT\}|\$PLUGIN_ROOT(?![A-Za-z0-9_]))(?=\/|$)\/?/

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const isStringList = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string')
const isStringMap = (value: unknown): value is Record<string, string> =>
  isObject(value) && Object.values(value).every((entry) => typeof entry === 'string')

/** The transport each Codex `type` names, by the key that server must have. */
const TYPES: Readonly<Record<string, 'command' | 'url'>> = {stdio: 'command', http: 'url', streamable_http: 'url'}
const FIELD_SHAPES: ReadonlyArray<[string[], (value: unknown) => boolean, string]> = [
  [['args', 'env_vars', 'scopes'], isStringList, 'must be a list of strings'],
  [['env', 'http_headers', 'env_http_headers'], isStringMap, 'must map names to strings'],
  [['cwd', 'bearer_token_env_var'], (value) => typeof value === 'string', 'must be a string'],
  [['oauth'], isObject, 'must be an object'],
]

/** Spec 0007 §4's shape rules for one server, as `[field, message]` pairs; `''` names the server itself. */
function shapeErrors(server: unknown): Array<[string, string]> {
  if (!isObject(server)) return [['', 'must be an object']]
  const [command, url] = [typeof server.command === 'string', typeof server.url === 'string']
  if (command && url) return [['', 'must have a "command" or a "url", not both']]
  if (!command && !url) return [['', 'must have a string "command" or a string "url"']]
  const errors: Array<[string, string]> = []
  if (server.type !== undefined) {
    const transport = typeof server.type === 'string' && Object.hasOwn(TYPES, server.type) && TYPES[server.type]
    if (!transport) errors.push(['type', 'must be stdio, http or streamable_http'])
    else if ((transport === 'command') !== command)
      errors.push(['type', `${String(server.type)} does not match a server with a "${command ? 'command' : 'url'}"`])
  }
  for (const [fields, valid, message] of FIELD_SHAPES)
    for (const field of fields) if (server[field] !== undefined && !valid(server[field])) errors.push([field, message])
  return errors
}

/** Walks the segments and fails as soon as `..` climbs above the root, as `checkNativeMcp` does. */
function staysInside(path: string): boolean {
  let depth = 0
  for (const segment of path.split('/')) {
    if (segment === '..') depth--
    else if (segment !== '' && segment !== '.') depth++
    if (depth < 0) return false
  }
  return true
}

/**
 * A Codex `cwd`, which Codex joins to the plugin root, as the `${CLAUDE_PLUGIN_ROOT}` form forge emits; `null` for a
 * value outside the plugin or with `\`, rejected on every OS so a package validates the same everywhere.
 */
function codexCwd(value: string): string | null {
  if (/^[/\\]|^[A-Za-z]:|\\/.test(value)) return null
  const rest = value.replace(CODEX_ROOT, '')
  if (rest.startsWith('$') || !staysInside(rest)) return null
  const dir = rest
    .split('/')
    .filter((segment) => segment !== '' && segment !== '.')
    .join('/')
  return dir ? `${ROOT}/${dir}` : ROOT
}

const NOT_CARRIED = new Set(['startup_timeout_sec', 'startup_timeout_ms', 'tool_timeout_sec', 'required'])
const UNREPORTED = new Set(['type', 'command', 'args', 'env', 'cwd', 'url', 'http_headers', 'enabled'])
const METADATA = new Set(['title', 'description', 'icons'])

/** The report lines for one server's Codex keys, in source order (spec 0007 §4's table). */
function serverLines(server: Server, harness: PluginHarnessId): Array<[Line['status'], string]> {
  const name = HARNESS_NAMES[harness]
  const droid = harness === H.DROID
  return Object.entries(server).flatMap(([key, value]): Array<[Line['status'], string]> => {
    if (UNREPORTED.has(key) || METADATA.has(key)) return []
    if (key === 'bearer_token_env_var' || key === 'env_http_headers')
      return droid ? [[S.WARNING, `${key} not carried; set the header in Droid's MCP settings`]] : []
    if (key === 'scopes')
      return droid ? [[S.APPROXIMATED, "scopes not carried; Droid requests the server's scopes"]] : []
    if (key === 'oauth')
      return Object.keys(value as Server).map((field): [Line['status'], string] => [
        S.APPROXIMATED,
        field === 'client_id'
          ? `OAuth client for Codex not carried; ${name} registers its own`
          : `oauth.${field} not carried`,
      ])
    if (key === 'oauth_resource' || NOT_CARRIED.has(key)) return [[S.APPROXIMATED, `${key} not carried`]]
    if (key === 'env_vars')
      return [[S.APPROXIMATED, `env_vars not carried; ${name} starts the server with its own environment`]]
    if (key === 'enabled_tools' || key === 'disabled_tools')
      return [[S.WARNING, `${key} not carried; every tool of the server is available`]]
    return [[S.DROPPED, `${key} not carried`]]
  })
}

/** One enabled, well-formed Codex server as the harness's `.mcp.json` server, keys in spec 0007 §4's order. */
function convertServer(server: Server, cwd: string | undefined, harness: PluginHarnessId): Server {
  const rooted = (value: string) =>
    rewriteCodexVariables(cwd !== undefined && value.startsWith('./') ? `${cwd}/${value.slice(2)}` : value)
  // Object.fromEntries keeps a header or variable named __proto__ as an own property; assignment would not.
  const strings = (map: Record<string, string>) =>
    Object.fromEntries(Object.entries(map).map(([key, value]) => [key, rewriteCodexVariables(value)]))
  const headers = Object.entries((server.http_headers as Record<string, string> | undefined) ?? {})
  const scopes = server.scopes as string[] | undefined
  if (harness === H.CLAUDE_CODE) {
    if (typeof server.bearer_token_env_var === 'string')
      headers.push(['Authorization', `Bearer \${${server.bearer_token_env_var}}`])
    for (const [header, variable] of Object.entries((server.env_http_headers as Record<string, string>) ?? {}))
      headers.push([header, `\${${variable}}`])
  }
  const out: Server = {type: typeof server.command === 'string' ? 'stdio' : 'http'}
  if (typeof server.command === 'string') out.command = rooted(server.command)
  if (server.args !== undefined) out.args = (server.args as string[]).map(rooted)
  if (server.env !== undefined) out.env = strings(server.env as Record<string, string>)
  if (cwd !== undefined) out.cwd = rewriteCodexVariables(cwd)
  if (typeof server.url === 'string') out.url = rewriteCodexVariables(server.url)
  if (headers.length) out.headers = strings(Object.fromEntries(headers))
  if (harness === H.CLAUDE_CODE && scopes?.length) out.oauth = {scopes: rewriteCodexVariables(scopes.join(' '))}
  return out
}

/** The servers of a Codex MCP file, wrapped in `mcpServers` or a plain server map (Codex reads both). */
function serverMap(path: string, json: unknown): Record<string, unknown> | string {
  if (!isObject(json)) return `${path}: must be a JSON object of MCP servers, optionally wrapped in "mcpServers"`
  const keys = Object.keys(json)
  return keys.length === 1 && keys[0] === 'mcpServers' && isObject(json.mcpServers) ? json.mcpServers : json
}

export interface CodexMcp {
  servers: Record<string, Server>
  /** Per server, what the harness does not get: `name` is the server. */
  lines: Line[]
  errors: string[]
}

/**
 * Spec 0007 §4: a Codex MCP file as one harness's `.mcp.json` servers, with a report line per key the harness does
 * not receive as written. Errors name `<path>/mcpServers/<name>/<field>`; a server with errors is left out.
 */
export function convertCodexMcp(path: string, json: unknown, harness: PluginHarnessId): CodexMcp {
  const map = serverMap(path, json)
  if (typeof map === 'string') return {servers: {}, lines: [], errors: [map]}
  // Server names are user keys: a null prototype keeps one named __proto__ or constructor as an own property.
  const result: CodexMcp = {servers: Object.create(null) as Record<string, Server>, lines: [], errors: []}
  for (const [name, server] of Object.entries(map)) {
    const report = (field: string, message: string) =>
      result.errors.push(`${path}/mcpServers/${name}${field && `/${field}`}: ${message}`)
    const shape = shapeErrors(server)
    shape.forEach(([field, message]) => report(field, message))
    if (shape.length) continue
    const valid = server as Server
    const cwd = valid.cwd === undefined ? undefined : codexCwd(valid.cwd as string)
    if (cwd === null) {
      report('cwd', CODEX_MESSAGES.cwd(valid.cwd as string))
      continue
    }
    if (valid.enabled === false) {
      result.lines.push({name, status: S.DROPPED, detail: 'disabled in Codex'})
      continue
    }
    result.servers[name] = convertServer(valid, cwd, harness)
    result.lines.push(...serverLines(valid, harness).map(([status, detail]) => ({name, status, detail})))
  }
  return result
}

const decoder = new TextDecoder()
const strict = new TextDecoder('utf-8', {fatal: true})
const encoder = new TextEncoder()

/** The file a Codex-dialect component's emitter rewrites: its MCP file, or a hooks component's `hooks.json`. */
const configFile = (component: PluginComponent): PluginFile | undefined =>
  component.kind === K.HOOK
    ? component.files.find((file) => file.path === `${component.root}/hooks.json`)
    : component.files[0]

const parsed = (file: PluginFile | undefined): unknown => {
  try {
    return file && JSON.parse(decoder.decode(file.content))
  } catch {
    return undefined
  }
}

/**
 * Spec 0007 §4–§5 report lines for a Codex-dialect component delivered to `harness`. `compile` says whether compile
 * runs for the harness, which is what maps hook tool names.
 */
export function codexLines(component: PluginComponent, harness: PluginHarnessId, compile: boolean): Line[] {
  if (component.kind === K.MCP) return convertCodexMcp(component.root, parsed(configFile(component)), harness).lines
  if (component.kind !== K.HOOK) return []
  const table = compile ? COMPILE_SUPPORT[harness]?.normalize.dialects[CODEX_DIALECT] : undefined
  const lines = codexHookLines(parsed(configFile(component)), harness, table)
  return table ? lines : [...lines, {name: component.name, status: S.APPROXIMATED, detail: COMPILE_DISABLED}]
}

/** The Codex variables a text file names, as written; none for a binary file. */
function codexVariables(file: PluginFile): string[] {
  try {
    return [...new Set(strict.decode(file.content).match(CODEX_VARIABLE))]
  } catch {
    return []
  }
}

const notRewritten = (variables: string[], harness: PluginHarnessId) =>
  `references ${variables.join(', ')}, which ${HARNESS_NAMES[harness]} does not set; not rewritten`

/**
 * Spec 0007 §5: a delivered file of a Codex package's component that names Codex's plugin variables, which only the
 * hooks and MCP files the emitters rewrite lose.
 */
export function codexVariableLines(component: PluginComponent, harness: PluginHarnessId): Line[] {
  const rewritten = component.dialect === CODEX_DIALECT ? configFile(component) : undefined
  return component.files.flatMap((file) => {
    const variables = file === rewritten ? [] : codexVariables(file)
    return variables.length
      ? [{name: component.name, status: S.APPROXIMATED, detail: `${file.path} ${notRewritten(variables, harness)}`}]
      : []
  })
}

/** Spec 0007 §5: the same for a Codex package's assets, one `file` line each, named by path. */
export function codexAssetLines(pkg: PluginPackage, harness: PluginHarnessId): PortabilityEntry[] {
  return deliveredAssets(pkg).flatMap((file) => {
    const variables = codexVariables(file)
    return variables.length
      ? [{kind: 'file' as const, name: file.path, status: S.APPROXIMATED, detail: notRewritten(variables, harness)}]
      : []
  })
}

/** Spec 0007 §3: a `SKILL.md` below a skill's own, which Droid and Claude Code never load as a skill. */
export function nestedSkillLines(component: PluginComponent): Line[] {
  return component.files
    .filter((file) => file.path.endsWith('/SKILL.md') && file.path !== `${component.root}/SKILL.md`)
    .map((file) => ({name: file.path, status: S.APPROXIMATED, detail: CODEX_MESSAGES.nestedSkill(component.name)}))
}

/**
 * The harness's view of a package with its Codex-dialect components as the emitters write them: `.mcp.json`
 * converted (spec 0007 §4) and `hooks/hooks.json` edited for the harness (§5); every other file keeps its bytes.
 */
export function codexForHarness(pkg: PluginPackage, harness: PluginHarnessId): PluginPackage {
  const components = pkg.components[harness]
  if (!components.some((component) => component.dialect === CODEX_DIALECT)) return pkg
  const converted = components.map((component): PluginComponent => {
    const file = component.dialect === CODEX_DIALECT ? configFile(component) : undefined
    if (!file || (component.kind !== K.MCP && component.kind !== K.HOOK)) return component
    const text =
      component.kind === K.MCP
        ? JSON.stringify({mcpServers: convertCodexMcp(component.root, parsed(file), harness).servers}, null, 2) + '\n'
        : codexHooksFor(decoder.decode(file.content), harness)
    const content = encoder.encode(text)
    return {...component, files: component.files.map((each) => (each === file ? {...each, content} : each))}
  })
  return {...pkg, components: {...pkg.components, [harness]: converted}}
}

/** Claude Code's plugin variables, braced or bare. */
const CLAUDE_ROOT = /\$\{CLAUDE_PLUGIN_ROOT\}|\$CLAUDE_PLUGIN_ROOT(?![A-Za-z0-9_])/g
const CLAUDE_DATA = /\$\{CLAUDE_PLUGIN_DATA\}|\$CLAUDE_PLUGIN_DATA(?![A-Za-z0-9_])/g
const [HAS_ROOT, HAS_DATA] = [new RegExp(CLAUDE_ROOT.source), new RegExp(CLAUDE_DATA.source)]
const LEADING_ROOT = /^(?:\$\{CLAUDE_PLUGIN_ROOT\}|\$CLAUDE_PLUGIN_ROOT(?![A-Za-z0-9_]))(?=[/\\]|$)[/\\]*/
const ONLY_VARIABLE = /^\$\{([A-Za-z_][A-Za-z0-9_]*)\}$/
const BEARER_VARIABLE = /^Bearer \$\{([A-Za-z_][A-Za-z0-9_]*)\}$/
/** A `${…}` other than the plugin variables, which have rules of their own. */
const otherVariable = (value: string) => /\$\{[^}]*\}/.test(value.replace(CLAUDE_ROOT, '').replace(CLAUDE_DATA, ''))

/** Claude Code transports as Codex names them: Agent Plugins' `streamable-http` is Codex's `http`. */
const CODEX_TYPES: Readonly<Record<string, string>> = {stdio: 'stdio', http: 'http', 'streamable-http': 'http'}
const CODEX_KEY_ORDER = [
  'type',
  'command',
  'args',
  'env',
  'env_vars',
  'cwd',
  'url',
  'http_headers',
  'env_http_headers',
  'bearer_token_env_var',
  'scopes',
  'enabled',
]
const CONVERTED = new Set(['type', 'command', 'args', 'env', 'cwd', 'url', 'headers', 'oauth', 'disabled'])
const DOES_NOT_EXPAND = 'Codex does not expand ${…}'

/**
 * A server's `cwd` as Codex reads it, relative to the plugin root, and how many directories below the root it is;
 * `depth` is `undefined` for a `cwd` outside the plugin (absolute, or another variable), from which the root has no
 * relative path.
 */
function codexServerCwd(cwd: unknown): {cwd: unknown; depth?: number} {
  if (cwd === undefined) return {cwd, depth: 0}
  if (typeof cwd !== 'string') return {cwd}
  const rooted = LEADING_ROOT.exec(cwd)
  if (!rooted && /^[/\\$]|^[A-Za-z]:/.test(cwd)) return {cwd}
  const dir = rooted ? cwd.slice(rooted[0].length) || '.' : cwd
  let depth = 0
  for (const segment of dir.split(/[/\\]/)) {
    if (segment === '..') depth--
    else if (segment !== '' && segment !== '.') depth++
    // A cwd that leaves the root is rejected by checkNativeMcp; the depth no longer matters.
    if (depth < 0) return {cwd: dir, depth: 0}
  }
  return {cwd: dir, depth}
}

/** Spec 0008 §3: one Claude-shaped server in Codex's form, or `undefined` for a transport Codex does not run. */
function codexServer(source: Server, report: (status: Line['status'], detail: string) => void): Server | undefined {
  const name = String(source.type)
  // Own properties only: `__proto__` or `toString` must not resolve to what every object inherits.
  const type = source.type === undefined || !Object.hasOwn(CODEX_TYPES, name) ? undefined : CODEX_TYPES[name]
  if (source.type !== undefined && type === undefined) {
    report(S.DROPPED, `Codex does not support ${source.type === 'sse' ? 'SSE' : name} servers`)
    return undefined
  }
  const {cwd, depth} = codexServerCwd(source.cwd)
  let rooted = false
  const relative = depth ? Array.from({length: depth}, () => '..').join('/') : '.'
  const rewrite = (value: unknown) => {
    if (typeof value !== 'string' || depth === undefined) return value
    return value.replace(CLAUDE_ROOT, () => {
      rooted = true
      return relative
    })
  }
  const out: Server = {}
  if (type !== undefined) out.type = type
  if (source.command !== undefined) out.command = rewrite(source.command)
  if (source.args !== undefined) out.args = Array.isArray(source.args) ? source.args.map(rewrite) : source.args
  if (isObject(source.env)) {
    const [env, envVars] = [[] as Array<[string, unknown]>, [] as string[]]
    for (const [key, value] of Object.entries(source.env)) {
      if (typeof value !== 'string') env.push([key, value])
      else if (ONLY_VARIABLE.exec(value)?.[1] === key) envVars.push(key)
      else {
        const rewritten = rewrite(value) as string
        if (rewritten !== value)
          report(S.APPROXIMATED, `env ${key} holds a path relative to the server's working directory`)
        if (otherVariable(value)) report(S.WARNING, `env ${key}: ${DOES_NOT_EXPAND}; set it in Codex's environment`)
        env.push([key, rewritten])
      }
    }
    // Object.fromEntries keeps a variable named __proto__ as an own property; assignment would not.
    if (env.length) out.env = Object.fromEntries(env)
    if (envVars.length) out.env_vars = envVars
  } else if (source.env !== undefined) out.env = source.env
  if (rooted && source.cwd === undefined) out.cwd = '.'
  else if (source.cwd !== undefined) out.cwd = cwd
  if (depth === undefined && HAS_ROOT.test(JSON.stringify([source.command, source.args, source.env])))
    report(S.WARNING, `cwd ${String(source.cwd)} is outside the plugin; \${CLAUDE_PLUGIN_ROOT} kept literally`)
  if (source.url !== undefined) {
    out.url = source.url
    if (typeof source.url === 'string' && /\$\{[^}]*\}/.test(source.url)) report(S.WARNING, `url: ${DOES_NOT_EXPAND}`)
  }
  if (isObject(source.headers)) {
    const [literal, variables] = [[] as Array<[string, unknown]>, [] as Array<[string, string]>]
    for (const [header, value] of Object.entries(source.headers)) {
      const bearer =
        header.toLowerCase() === 'authorization' && typeof value === 'string' && BEARER_VARIABLE.exec(value)
      const variable = typeof value === 'string' && ONLY_VARIABLE.exec(value)
      if (bearer) out.bearer_token_env_var = bearer[1]
      else if (variable) variables.push([header, variable[1]])
      else {
        if (typeof value === 'string' && /\$\{[^}]*\}/.test(value))
          report(S.WARNING, `header ${header}: ${DOES_NOT_EXPAND}`)
        literal.push([header, value])
      }
    }
    if (literal.length) out.http_headers = Object.fromEntries(literal)
    if (variables.length) out.env_http_headers = Object.fromEntries(variables)
  } else if (source.headers !== undefined) report(S.DROPPED, 'headers not carried')
  if (isObject(source.oauth))
    for (const [key, value] of Object.entries(source.oauth)) {
      if (key === 'scopes' && typeof value === 'string') out.scopes = value.split(/\s+/).filter(Boolean)
      else if (key === 'scopes' && isStringList(value)) out.scopes = value
      else report(S.APPROXIMATED, `OAuth ${key} not carried; Codex registers its own client`)
    }
  else if (source.oauth !== undefined) report(S.DROPPED, 'oauth not carried')
  if (source.disabled === true) out.enabled = false
  for (const key of Object.keys(source)) if (!CONVERTED.has(key)) report(S.DROPPED, `${key} not carried`)
  if (HAS_DATA.test(JSON.stringify(source))) report(S.WARNING, 'Codex does not set CLAUDE_PLUGIN_DATA for MCP servers')
  return Object.fromEntries(CODEX_KEY_ORDER.filter((key) => Object.hasOwn(out, key)).map((key) => [key, out[key]]))
}

export interface McpForCodex {
  servers: Record<string, Server>
  /** Per server, what Codex does not get as written: `name` is the server. */
  lines: Line[]
  errors: string[]
}

/**
 * Spec 0008 §3: a Claude-shaped MCP file (Agent Plugins MCP after `mapPluginVariables`, Droid's after
 * `rewriteDroidVariables`) as Codex's `.mcp.json` servers, which Codex reads without expanding variables or `headers`.
 */
export function mcpForCodex(path: string, json: unknown): McpForCodex {
  // Server names are user keys: a null prototype keeps one named __proto__ or constructor as an own property.
  const result: McpForCodex = {servers: Object.create(null) as Record<string, Server>, lines: [], errors: []}
  if (!isObject(json) || !isObject(json.mcpServers)) {
    result.errors.push(`${path}: must be a JSON object whose "mcpServers" is an object of servers`)
    return result
  }
  for (const [name, server] of Object.entries(json.mcpServers)) {
    if (!isObject(server)) {
      result.errors.push(`${path}/mcpServers/${name}: must be an object`)
      continue
    }
    const converted = codexServer(server, (status, detail) => result.lines.push({name, status, detail}))
    if (converted) result.servers[name] = converted
  }
  return result
}

/** Spec 0008 §3: an MCP component as the `.mcp.json` Codex reads, with its report lines; Codex's own keeps its bytes. */
export function codexMcpFile(component: PluginComponent): {file: PluginFile; lines: Line[]} {
  const [file] = component.files
  if (component.dialect === CODEX_DIALECT) return {file: {...file, path: '.mcp.json'}, lines: []}
  const text = decoder.decode(file.content)
  const claude =
    component.dialect === H.DROID ? rewriteDroidVariables(text) : component.dialect ? text : mapPluginVariables(text)
  const {servers, lines} = mcpForCodex(file.path, parsed({...file, content: encoder.encode(claude)}))
  return {
    file: {path: '.mcp.json', content: encoder.encode(JSON.stringify({mcpServers: servers}, null, 2) + '\n')},
    lines,
  }
}

/** Spec 0008 §2: why Codex 0.179.0 does not turn a plugin command into a skill on install, in the order it checks. */
export const CODEX_COMMAND_SKIPS = {
  README: 'README files are not migrated',
  NO_DESCRIPTION: 'no description',
  LONG_NAME: 'name over 64 characters',
  TEMPLATE: 'uses arguments, templates, shell or file includes',
  DUPLICATE: 'duplicate name',
  TOO_LARGE: 'migrated skill over 4,000 bytes',
} as const

const MAX_SKILL_NAME = 64
const MAX_SKILL_BYTES = 4_000
const FRONTMATTER_ENDS = ['\r\n---\r\n', '\r\n---\n', '\n---\r\n', '\n---\n', '\r\n---', '\n---']

/** Codex's `parse_command_content`: the frontmatter `description` (trimmed scalar) and the body after it. */
function parseCommand(content: string): {description?: string; body: string} {
  const start = content.startsWith('---\n') ? 4 : content.startsWith('---\r\n') ? 5 : -1
  if (start < 0) return {body: content}
  const rest = content.slice(start)
  let end: [number, number] | undefined
  for (const delimiter of FRONTMATTER_ENDS) {
    const at = rest.indexOf(delimiter)
    if (at >= 0 && (!end || at < end[0])) end = [at, at + delimiter.length]
  }
  if (!end) return {body: content}
  let description: string | undefined
  try {
    const data: unknown = parseYaml(rest.slice(0, end[0]), {logLevel: 'error'})
    const entry = isObject(data) ? Object.entries(data).find(([key]) => key.trim() === 'description') : undefined
    const value = entry?.[1]
    if (typeof value === 'string') description = value.trim()
    else if (typeof value === 'number' || typeof value === 'boolean') description = String(value)
  } catch {
    // Frontmatter that is not YAML has no description, as in Codex.
  }
  return {description, body: rest.slice(end[1])}
}

/** Codex's `slugify_name`: ASCII alphanumerics lowercased, every other run of characters one `-`. */
const slugify = (value: string) =>
  value
    .replace(/[^A-Za-z0-9]+/g, '-')
    .toLowerCase()
    .replace(/^-+|-+$/g, '') || 'migrated'

/** The skill Codex migrates a command into, `.codex-plugin/migrated-command-skills/<name>/`. */
export const codexMigratedSkillName = (command: string) => slugify(`source-command-${command}`)

/** Codex's `has_unsupported_command_template_features`. */
const usesTemplateFeatures = (body: string) =>
  body.includes('$ARGUMENTS') ||
  /\$[0-9]/.test(body) ||
  (body.includes('{{') && body.includes('}}')) ||
  body.includes('!`') ||
  body.includes('! `') ||
  body.split(/\s+/).some((token) => token.length > 1 && token.startsWith('@'))

const yamlString = (value: string) => `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`

/**
 * Codex's `render_command_skill`, measured only: its term rewrite changes the case of `AGENTS.md` and never the
 * length, so it is left out.
 */
function migratedSkillBytes(name: string, description: string, source: string, body: string): number {
  const template = body.trim() || 'No command template body was found.'
  const skill =
    `---\nname: ${yamlString(name)}\ndescription: ${yamlString(description)}\n---\n\n# ${name}\n\n` +
    `Use this skill when the user asks to run the migrated source command \`${source}\`.\n\n` +
    `## Command Template\n\n${template}\n`
  return encoder.encode(skill).length
}

/**
 * Spec 0008 §2: the commands Codex 0.179.0 skips when it turns a plugin's commands into skills on install
 * (`command_migration.rs`, `command_migration/plugin.rs`), each with its reason, in command order. Codex skips them
 * silently.
 */
export function codexCommandSkips(commands: readonly PluginComponent[]): Array<{name: string; reason: string}> {
  const reasons = new Map<string, string>()
  const supported: Array<{name: string; slug: string; description: string; body: string}> = []
  for (const command of commands) {
    if (command.kind !== K.COMMAND) continue
    const {description, body} = parseCommand(decoder.decode(command.files[0].content))
    const slug = codexMigratedSkillName(command.name)
    if (command.name === 'README') reasons.set(command.name, CODEX_COMMAND_SKIPS.README)
    else if (!description) reasons.set(command.name, CODEX_COMMAND_SKIPS.NO_DESCRIPTION)
    else if ([...slug].length > MAX_SKILL_NAME) reasons.set(command.name, CODEX_COMMAND_SKIPS.LONG_NAME)
    else if (usesTemplateFeatures(body)) reasons.set(command.name, CODEX_COMMAND_SKIPS.TEMPLATE)
    else supported.push({name: command.name, slug, description, body})
  }
  for (const command of supported) {
    if (supported.some((other) => other !== command && other.slug === command.slug))
      reasons.set(command.name, CODEX_COMMAND_SKIPS.DUPLICATE)
    else if (migratedSkillBytes(command.slug, command.description, command.name, command.body) > MAX_SKILL_BYTES)
      reasons.set(command.name, CODEX_COMMAND_SKIPS.TOO_LARGE)
  }
  return commands.flatMap((command) => {
    const reason = command.kind === K.COMMAND ? reasons.get(command.name) : undefined
    return reason === undefined ? [] : [{name: command.name, reason}]
  })
}
