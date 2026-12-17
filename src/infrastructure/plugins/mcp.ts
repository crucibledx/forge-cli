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

/** Header names: valid, unique ignoring case; a credential header goes to `credential`. */
function checkHeaders(headers: Record<string, unknown>, report: Report, credential: Report) {
  const seen = new Set<string>()
  for (const header of Object.keys(headers)) {
    const lower = header.toLowerCase()
    if (!HEADER_NAME.test(header)) report(`headers/${header}`, 'is not a valid HTTP header name')
    else if (seen.has(lower)) report(`headers/${header}`, 'duplicates another header name (names are case-insensitive)')
    else if (CREDENTIAL_HEADERS.has(lower)) credential(`headers/${header}`, CREDENTIALS)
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
const PLUGIN_ROOT_PREFIX = /^(?:\$\{CLAUDE_PLUGIN_ROOT\}|\$\{DROID_PLUGIN_ROOT\}|\.\/)/

/**
 * Spec 0006 §4: a Droid or Claude Code MCP file. The shape, then the URL, header and root-escape rules of
 * `checkMcpServers`; native formats pass `args` separately and infer the transport, so neither the single-token nor
 * the `type` rule applies, and a credential header warns.
 */
export function checkNativeMcp(path: string, raw: unknown): {errors: string[]; warnings: string[]} {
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
    if (typeof server.command === 'string' && /[/\\]/.test(server.command))
      at(errors)(
        'command',
        staysInside(server.command.replace(PLUGIN_ROOT_PREFIX, '')) ? undefined : 'resolves outside the plugin root',
      )
    if (typeof server.url === 'string') at(errors)('url', urlError(server.url))
    if (isObject(server.headers)) checkHeaders(server.headers, at(errors), at(warnings))
  }
  return {errors, warnings}
}
