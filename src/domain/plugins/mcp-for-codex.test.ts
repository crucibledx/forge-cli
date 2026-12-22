/** Spec 0008 §3 (AC-5): Claude-shaped MCP servers as the `.mcp.json` Codex reads, one row per row of §3's table. */
import {describe, expect, it} from 'bun:test'

import {COMPONENT_KINDS as K} from '../harnesses/types'
import {codexMcpFile, mcpForCodex} from './codex'
import type {PluginComponent, PluginDialect} from './types'

type Server = Record<string, unknown>
const ROOT = '${CLAUDE_PLUGIN_ROOT}'
const URL = 'https://mcp.example.com/mcp'
const http = (rest: Server): Server => ({type: 'http', url: URL, ...rest})
const DOES_NOT_EXPAND = 'Codex does not expand ${…}'
const DATA = 'warning Codex does not set CLAUDE_PLUGIN_DATA for MCP servers'

const [SAME, NOT_WRITTEN] = ['same', 'not written'] as const
// [row, Claude-shaped server, Codex server, "<status> <text>" lines]
const rows: Array<[string, Server, Server | typeof SAME | typeof NOT_WRITTEN, string[]]> = [
  ['type stdio kept', {type: 'stdio', command: 'npx', args: ['-y', 'notes']}, SAME, []],
  ['type http kept', http({}), SAME, []],
  ['no type stays none', {command: 'uvx', args: ['notes']}, SAME, []],
  ["Agent Plugins' streamable-http is Codex's http", {type: 'streamable-http', url: URL}, http({}), []],
  ['type sse not written', {type: 'sse', url: URL}, NOT_WRITTEN, ['dropped Codex does not support SSE servers']],
  ['another transport not written', {type: 'ws', url: URL}, NOT_WRITTEN, ['dropped Codex does not support ws servers']],
  ...['__proto__', 'constructor', 'toString'].map((type): (typeof rows)[number] => [
    `inherited property name ${type} is not a transport`,
    {command: 'node', type},
    NOT_WRITTEN,
    [`dropped Codex does not support ${type} servers`],
  ]),
  [
    'root in command and args, no cwd: cwd "."',
    {command: `${ROOT}/bin/notes`, args: ['--config', `${ROOT}/config.json`, `--root=${ROOT}`]},
    {command: './bin/notes', args: ['--config', './config.json', '--root=.'], cwd: '.'},
    [],
  ],
  [
    'cwd ${CLAUDE_PLUGIN_ROOT}/mcp: mcp, with .. in args',
    {command: 'node', args: [`${ROOT}/servers/notes.js`], cwd: `${ROOT}/mcp`},
    {command: 'node', args: ['../servers/notes.js'], cwd: 'mcp'},
    [],
  ],
  [
    'cwd two directories down',
    {command: `${ROOT}/bin/notes`, cwd: `${ROOT}/a/b`},
    {command: '../../bin/notes', cwd: 'a/b'},
    [],
  ],
  ['cwd the root itself', {command: `${ROOT}/bin/notes`, cwd: ROOT}, {command: './bin/notes', cwd: '.'}, []],
  ['bare $CLAUDE_PLUGIN_ROOT', {command: '$CLAUDE_PLUGIN_ROOT/bin/notes'}, {command: './bin/notes', cwd: '.'}, []],
  [
    'cwd outside the plugin: the root stays, with a line',
    {command: `${ROOT}/bin/notes`, cwd: '/srv/notes'},
    SAME,
    ['warning cwd /srv/notes is outside the plugin; ${CLAUDE_PLUGIN_ROOT} kept literally'],
  ],
  [
    'env ${NAME} under NAME: env_vars',
    {command: 'notes', env: {API_KEY: '${API_KEY}'}},
    {command: 'notes', env_vars: ['API_KEY']},
    [],
  ],
  [
    'env with the root',
    {command: 'notes', env: {CONFIG: `${ROOT}/config.json`}},
    {command: 'notes', env: {CONFIG: './config.json'}, cwd: '.'},
    ["approximated env CONFIG holds a path relative to the server's working directory"],
  ],
  [
    'env with another ${…}, or ${NAME} under another key',
    {command: 'notes', env: {TOKEN: '${OTHER_TOKEN}', MODE: 'fast'}},
    SAME,
    [`warning env TOKEN: ${DOES_NOT_EXPAND}; set it in Codex's environment`],
  ],
  ['url with ${…}', http({url: 'https://${HOST}/mcp'}), SAME, [`warning url: ${DOES_NOT_EXPAND}`]],
  ['header without ${…}', http({headers: {'X-Client': 'forge'}}), http({http_headers: {'X-Client': 'forge'}}), []],
  [
    'header exactly ${VAR}',
    http({headers: {'X-Api-Key': '${API_KEY}'}}),
    http({env_http_headers: {'X-Api-Key': 'API_KEY'}}),
    [],
  ],
  [
    'Authorization exactly Bearer ${VAR}',
    http({headers: {Authorization: 'Bearer ${TOKEN}'}}),
    http({bearer_token_env_var: 'TOKEN'}),
    [],
  ],
  [
    'other headers with ${…}, Authorization included',
    http({headers: {'X-Org': 'org-${ORG}', Authorization: 'Token ${TOKEN}'}}),
    http({http_headers: {'X-Org': 'org-${ORG}', Authorization: 'Token ${TOKEN}'}}),
    [`warning header X-Org: ${DOES_NOT_EXPAND}`, `warning header Authorization: ${DOES_NOT_EXPAND}`],
  ],
  ['oauth.scopes', http({oauth: {scopes: 'read  write'}}), http({scopes: ['read', 'write']}), []],
  [
    'other oauth keys',
    http({oauth: {clientId: 'abc', callbackPort: 8080}}),
    http({}),
    [
      'approximated OAuth clientId not carried; Codex registers its own client',
      'approximated OAuth callbackPort not carried; Codex registers its own client',
    ],
  ],
  ['Droid disabled: true', {command: 'notes', disabled: true}, {command: 'notes', enabled: false}, []],
  ['Droid disabled: false', {command: 'notes', disabled: false}, {command: 'notes'}, []],
  ['${CLAUDE_PLUGIN_DATA} in args', {command: 'notes', args: ['--data', '${CLAUDE_PLUGIN_DATA}/db']}, SAME, [DATA]],
  ['${CLAUDE_PLUGIN_DATA} in env: one line', {command: 'notes', env: {DB: '${CLAUDE_PLUGIN_DATA}/db'}}, SAME, [DATA]],
  [
    'any other key',
    {command: 'notes', timeout: 5000, alwaysAllow: ['x']},
    {command: 'notes'},
    ['dropped timeout not carried', 'dropped alwaysAllow not carried'],
  ],
  [
    "remote keys written in Codex's order",
    {
      disabled: true,
      oauth: {scopes: 'read'},
      headers: {Authorization: 'Bearer ${TOKEN}', 'X-Api-Key': '${API_KEY}', 'X-Client': 'forge'},
      url: URL,
      type: 'http',
    },
    {
      type: 'http',
      url: URL,
      http_headers: {'X-Client': 'forge'},
      env_http_headers: {'X-Api-Key': 'API_KEY'},
      bearer_token_env_var: 'TOKEN',
      scopes: ['read'],
      enabled: false,
    },
    [],
  ],
  [
    "stdio keys written in Codex's order",
    {cwd: `${ROOT}/mcp`, env: {A: '${A}', B: 'b'}, args: [`${ROOT}/x`], command: 'node', type: 'stdio'},
    {type: 'stdio', command: 'node', args: ['../x'], env: {B: 'b'}, env_vars: ['A'], cwd: 'mcp'},
    [],
  ],
]

const component = (dialect: PluginDialect | undefined, text: string): PluginComponent => ({
  kind: K.MCP,
  name: K.MCP,
  origin: '',
  root: 'mcp.json',
  files: [{path: 'mcp.json', content: new TextEncoder().encode(text)}],
  ...(dialect ? {dialect} : {}),
})
const decoded = (file: {content: Uint8Array}) => new TextDecoder().decode(file.content)
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n'

describe('0008-AC-5 mcpForCodex (spec 0008 §3)', () => {
  it.each(rows)('%s', (_row, server, codex, lines) => {
    const result = mcpForCodex('.mcp.json', {mcpServers: {s: server}})
    expect(result.errors).toEqual([])
    // Stringified, so the key order is compared too.
    const expected = codex === SAME ? server : codex === NOT_WRITTEN ? undefined : codex
    expect(JSON.stringify(result.servers.s)).toBe(JSON.stringify(expected))
    expect(result.lines.map(({name, status, detail}) => `${name} ${status} ${detail}`)).toEqual(
      lines.map((line) => `s ${line}`),
    )
  })

  it('writes every server in source order, two-space indented with a final newline, as .mcp.json', () => {
    const servers = Object.fromEntries(rows.map(([row, server]) => [row, server]))
    const {file, lines} = codexMcpFile(component('claude-code', JSON.stringify({mcpServers: servers})))
    expect(file.path).toBe('.mcp.json')
    const written = Object.fromEntries(
      rows.flatMap(([row, server, codex]) => (codex === NOT_WRITTEN ? [] : [[row, codex === SAME ? server : codex]])),
    )
    expect(decoded(file)).toBe(json({mcpServers: written}))
    expect(lines.map(({name}) => name)).toEqual(rows.flatMap(([row, , , rowLines]) => rowLines.map(() => row)))
  })

  it('converts a Droid file after its variables are renamed, and Agent Plugins MCP without $schema', () => {
    const droid = {
      mcpServers: {
        notes: {command: '${DROID_PLUGIN_ROOT}/bin/notes', args: ['--data', '$DROID_PLUGIN_DATA'], disabled: true},
      },
    }
    const fromDroid = codexMcpFile(component('droid', JSON.stringify(droid)))
    expect(decoded(fromDroid.file)).toBe(
      json({
        mcpServers: {
          notes: {command: './bin/notes', args: ['--data', '$CLAUDE_PLUGIN_DATA'], cwd: '.', enabled: false},
        },
      }),
    )
    expect(fromDroid.lines).toEqual([{name: 'notes', status: 'warning', detail: DATA.slice('warning '.length)}])
    const portable = {
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
      mcpServers: {notes: {type: 'stdio', command: 'node', args: ['${PLUGIN_ROOT}/servers/notes.js']}},
    }
    expect(decoded(codexMcpFile(component(undefined, JSON.stringify(portable))).file)).toBe(
      json({mcpServers: {notes: {type: 'stdio', command: 'node', args: ['./servers/notes.js'], cwd: '.'}}}),
    )
  })

  it('keeps a Codex-dialect .mcp.json byte-identical, with no line', () => {
    const text = '{"mcpServers":{"notes":{"command":"./bin/notes","cwd":".","headers":{"A":"${B}"}}}}'
    const {file, lines} = codexMcpFile(component('codex', text))
    expect(decoded(file)).toBe(text)
    expect(lines).toEqual([])
  })

  it('names the file when it has no mcpServers object', () => {
    expect(mcpForCodex('.mcp.json', {servers: {}}).errors).toEqual([
      '.mcp.json: must be a JSON object whose "mcpServers" is an object of servers',
    ])
  })
})
