import {convertCodexMcp, PLUGIN_HARNESS_IDS, PLUGIN_HARNESSES} from '@domain/plugins'

interface StdioServer {
  type: 'stdio'
  command: string
  cwd?: string
}
interface RemoteServer {
  type: 'streamable-http' | 'sse'
  url: string
  headers?: Record<string, string>
}
export interface McpConfig {
  mcpServers: Record<string, StdioServer | RemoteServer>
}

const CWD_ROOTS = ['${PLUGIN_ROOT}', '${PLUGIN_DATA}']
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/
const CREDENTIAL_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie'])
const LOOPBACK_V4 = /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/

const FIELD_VALUE = /^(?:[\x21-\x7e\x80-\xff](?:[\t \x21-\x7e\x80-\xff]*[\x21-\x7e\x80-\xff])?)?$/

/**
 * Walk the segments and fail as soon as `..` climbs above the root. Normalizing against a stand-in root would accept
 * `./../root/x` (it leaves and re-enters), and stripping a prefix first would accept `.//../x`. Symlinks are already
 * confined by package acquisition.
 */
function staysInside(relative: string): boolean {
  let depth = 0
  for (const segment of relative.split(/[/\\]/)) {
    if (segment === '..') depth--
    else if (segment !== '' && segment !== '.') depth++
    if (depth < 0) return false
  }
  return true
}
function commandError(command: string): string | undefined {
  const isPath = /[/\\]/.test(command)
  if (isPath && !staysInside(command.replace(/^\.\//, ''))) return 'resolves outside the plugin root'
  if (command.startsWith('./')) return undefined
  if (isPath) return 'must be a bare executable name or a plugin-relative path starting with "./"'
  if (/\s/.test(command)) return 'must be a single executable token, not a shell command'
}

function cwdError(cwd: string): string | undefined {
  const root = CWD_ROOTS.find((prefix) => cwd === prefix || cwd.startsWith(`${prefix}/`))
  const rest = root ? cwd.slice(root.length + 1) : cwd.slice(2)
  return staysInside(rest) ? undefined : `resolves outside ${root ?? 'the plugin root'}`
}

function urlError(raw: string): string | undefined {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'must be an absolute URL'
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return 'must use http or https'
  if (url.username || url.password) return 'must not contain user information'
  if (raw.includes('#')) return 'must not contain a fragment'
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || LOOPBACK_V4.test(url.hostname)
  if (url.protocol === 'http:' && !loopback) return 'must use https for a non-loopback host'
}

type Report = (field: string, message: string | undefined) => void
const CREDENTIALS = 'carries credentials; headers are visible package data'

/** Header names: valid, unique ignoring case; a credential header goes to `credential`. Fields read `<key>/<header>`. */
function checkHeaders(headers: Record<string, unknown>, report: Report, credential: Report, key = 'headers') {
  const seen = new Set<string>()
  for (const header of Object.keys(headers)) {
    const lower = header.toLowerCase()
    if (!HEADER_NAME.test(header)) report(`${key}/${header}`, 'is not a valid HTTP header name')
    else if (seen.has(lower)) report(`${key}/${header}`, 'duplicates another header name (names are case-insensitive)')
    else if (CREDENTIAL_HEADERS.has(lower)) credential(`${key}/${header}`, CREDENTIALS)
    seen.add(lower)
  }
}

/** Agent Plugins 1.0 §7.2.1 rules the vendored schema leaves to the specification text. */
export function checkMcpServers(path: string, config: McpConfig): string[] {
  const errors: string[] = []
  for (const [name, server] of Object.entries(config.mcpServers)) {
    const report: Report = (field, message) => {
      if (message) errors.push(`${path}/mcpServers/${name}/${field}: ${message}`)
    }
    if (server.type === 'stdio') {
      report('command', commandError(server.command))
      if (server.cwd !== undefined) report('cwd', cwdError(server.cwd))
      continue
    }
    report('url', urlError(server.url))
    checkHeaders(server.headers ?? {}, report, report)
    for (const [header, value] of Object.entries(server.headers ?? {}))
      if (!FIELD_VALUE.test(value))
        report(
          `headers/${header}`,
          'value is not a valid HTTP field value (visible characters, spaces and tabs only, no surrounding whitespace)',
        )
  }
  return errors
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
/** The plugin root variable where a value starts: braced, or bare and not part of a longer name. */
const ROOT_VARIABLE = /^(?:\$\{(?:CLAUDE|DROID)_PLUGIN_ROOT\}|\$(?:CLAUDE|DROID)_PLUGIN_ROOT(?![A-Za-z0-9_]))/
/** A credential header that only names environment variables, after an optional auth scheme: no secret in the file. */
const VARIABLE_ONLY = /^(?:[A-Za-z][A-Za-z0-9-]* +)?(?:\$\{[A-Za-z_][A-Za-z0-9_]*\})+$/

/**
 * The rest of `value` after a leading plugin root variable; `undefined` when it does not start with one, and `null`
 * when text other than `/` or `\` follows the variable: `${CLAUDE_PLUGIN_ROOT}./../x` expands to a sibling of the root
 * (`<root>.`), never a path below it.
 */
const belowRoot = (value: string): string | null | undefined => {
  const root = ROOT_VARIABLE.exec(value)
  if (!root) return undefined
  const rest = value.slice(root[0].length)
  return rest === '' || /^[/\\]/.test(rest) ? rest : null
}

/** A value starting with the plugin root that leaves it, as `./../x` does once a Codex `cwd` is joined. */
const escapesRoot = (value: unknown) => {
  const rest = typeof value === 'string' ? belowRoot(value) : undefined
  return rest === null || (rest !== undefined && !staysInside(rest))
}

/** A command that is a path, root-relative or `./`-relative, and leaves the plugin root. */
const commandEscapes = (command: string) => {
  const rest = belowRoot(command)
  if (rest !== undefined) return escapesRoot(command)
  return /[/\\]/.test(command) && !staysInside(command.replace(/^\.[/\\]/, ''))
}

/** A path relative to the working directory: `.`, `..`, or starting with either and a separator. */
const DOT_RELATIVE = /^\.\.?(?:[/\\]|$)/

/** `pluginRelative`: a relative `cwd` is joined to the plugin root, and `./` and `../` paths resolve from it (Codex). */
export interface NativeMcpOptions {
  pluginRelative?: boolean
}

/**
 * Spec 0006 §4: a Droid or Claude Code MCP file. The shape, then the URL, header and root-escape rules of
 * `checkMcpServers`; native formats pass `args` separately and infer the transport, so neither the single-token nor
 * the `type` rule applies, and a credential header warns unless it only references `${VAR}` names (spec 0007 §4).
 * Codex's `http_headers` are checked like `headers`, and `pluginRelative` checks the paths of a `.mcp.json` written for
 * Codex (spec 0008 §3).
 */
export function checkNativeMcp(
  path: string,
  raw: unknown,
  {pluginRelative = false}: NativeMcpOptions = {},
): {errors: string[]; warnings: string[]} {
  const [errors, warnings] = [[] as string[], [] as string[]]
  if (!isObject(raw) || !isObject(raw.mcpServers))
    return {errors: [`${path}: must be a JSON object whose "mcpServers" is an object of servers`], warnings}
  for (const [name, server] of Object.entries(raw.mcpServers)) {
    const at =
      (list: string[]): Report =>
      (field, message) => {
        if (message) list.push(`${path}/mcpServers/${name}${field && `/${field}`}: ${message}`)
      }
    if (!isObject(server) || (typeof server.command !== 'string' && typeof server.url !== 'string')) {
      at(errors)('', 'must be an object with a string "command" or a string "url"')
      continue
    }
    const cwd =
      pluginRelative && typeof server.cwd === 'string' && !/^[/\\$]|^[A-Za-z]:/.test(server.cwd)
        ? server.cwd
        : undefined
    const cwdEscapes = cwd !== undefined && !staysInside(cwd)
    /** A `./` or `../` path that leaves the plugin root once resolved from a plugin-relative `cwd`. */
    const leavesFromCwd = (value: unknown) =>
      cwd !== undefined && typeof value === 'string' && DOT_RELATIVE.test(value) && !staysInside(`${cwd}/${value}`)
    if (typeof server.command === 'string') {
      const relative = cwd !== undefined && DOT_RELATIVE.test(server.command)
      if (relative ? !cwdEscapes && leavesFromCwd(server.command) : commandEscapes(server.command))
        at(errors)('command', 'resolves outside the plugin root')
    }
    if (
      Array.isArray(server.args) &&
      server.args.some((arg) => escapesRoot(arg) || (!cwdEscapes && leavesFromCwd(arg)))
    )
      at(errors)('args', 'resolves outside the plugin root')
    if (escapesRoot(server.cwd) || cwdEscapes) at(errors)('cwd', 'resolves outside the plugin root')
    if (typeof server.url === 'string') at(errors)('url', urlError(server.url))
    for (const key of ['headers', 'http_headers']) {
      const headers = server[key]
      if (!isObject(headers)) continue
      const credential: Report = (field, message) => {
        const value = headers[field.slice(key.length + 1)]
        if (!(typeof value === 'string' && VARIABLE_ONLY.test(value))) at(warnings)(field, message)
      }
      checkHeaders(headers, at(errors), credential, key)
    }
  }
  return {errors, warnings}
}

/**
 * Spec 0007 §4: a Codex MCP file, converted for each harness, then each result checked as that harness's
 * `.mcp.json`. Both harnesses share the shape errors, so every message appears once.
 */
export function checkCodexMcp(path: string, raw: unknown): {errors: string[]; warnings: string[]} {
  const [errors, warnings] = [new Set<string>(), new Set<string>()]
  // A Codex MCP file reaches Codex untouched (spec 0008 §1).
  for (const harness of PLUGIN_HARNESS_IDS.filter((id) => id !== PLUGIN_HARNESSES.CODEX)) {
    const converted = convertCodexMcp(path, raw, harness)
    converted.errors.forEach((error) => errors.add(error))
    if (converted.errors.length) continue
    const check = checkNativeMcp(path, {mcpServers: converted.servers})
    check.errors.forEach((error) => errors.add(error))
    check.warnings.forEach((warning) => warnings.add(warning))
  }
  return {errors: [...errors], warnings: [...warnings]}
}
