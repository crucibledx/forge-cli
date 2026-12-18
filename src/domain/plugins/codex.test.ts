import {describe, expect, it} from 'bun:test'

import {CODEX_MESSAGES, convertCodexMcp} from './codex'
import {rewriteCodexVariables} from './dialect'
import type {PluginHarnessId} from './types'

const P = '.mcp.json'
const ROOT = '${CLAUDE_PLUGIN_ROOT}'
const convert = (servers: Record<string, unknown>, harness: PluginHarnessId) =>
  convertCodexMcp(P, {mcpServers: servers}, harness)
const both = (servers: Record<string, unknown>) => ({
  droid: convert(servers, 'droid'),
  'claude-code': convert(servers, 'claude-code'),
})

describe('0007-AC-5 Codex MCP conversion (spec 0007 §4)', () => {
  // [case, Codex server, Droid server or null, Claude Code server or null, Droid lines, Claude Code lines]
  type Server = Record<string, unknown>
  type Row = [string, Server, Server | null, Server | null, string[], string[]]
  const rows: Row[] = [
    [
      'command, args, env and url kept; a command server typed stdio',
      {command: 'notes', args: ['--stdio'], env: {A: 'b'}},
      {type: 'stdio', command: 'notes', args: ['--stdio'], env: {A: 'b'}},
      {type: 'stdio', command: 'notes', args: ['--stdio'], env: {A: 'b'}},
      [],
      [],
    ],
    [
      'streamable_http typed http',
      {type: 'streamable_http', url: 'https://x.example/mcp'},
      {type: 'http', url: 'https://x.example/mcp'},
      {type: 'http', url: 'https://x.example/mcp'},
      [],
      [],
    ],
    [
      'no type on a url server: http',
      {url: 'https://x.example/mcp'},
      {type: 'http', url: 'https://x.example/mcp'},
      {type: 'http', url: 'https://x.example/mcp'},
      [],
      [],
    ],
    [
      'http_headers become headers; bearer and env headers reach Claude Code only',
      {
        url: 'https://x.example/mcp',
        http_headers: {'X-Client': 'forge'},
        bearer_token_env_var: 'TOKEN',
        env_http_headers: {'X-Org': 'ORG'},
      },
      {type: 'http', url: 'https://x.example/mcp', headers: {'X-Client': 'forge'}},
      {
        type: 'http',
        url: 'https://x.example/mcp',
        headers: {'X-Client': 'forge', Authorization: 'Bearer ${TOKEN}', 'X-Org': '${ORG}'},
      },
      [
        "warning: bearer_token_env_var not carried; set the header in Droid's MCP settings",
        "warning: env_http_headers not carried; set the header in Droid's MCP settings",
      ],
      [],
    ],
    [
      'scopes reach Claude Code as oauth.scopes; OAuth client and other oauth keys are not written',
      {
        url: 'https://x.example/mcp',
        scopes: ['read', 'write'],
        oauth: {client_id: 'c', callback_port: 1},
        oauth_resource: 'r',
      },
      {type: 'http', url: 'https://x.example/mcp'},
      {type: 'http', url: 'https://x.example/mcp', oauth: {scopes: 'read write'}},
      [
        "approximated: scopes not carried; Droid requests the server's scopes",
        'approximated: OAuth client for Codex not carried; Droid registers its own',
        'approximated: oauth.callback_port not carried',
        'approximated: oauth_resource not carried',
      ],
      [
        'approximated: OAuth client for Codex not carried; Claude Code registers its own',
        'approximated: oauth.callback_port not carried',
        'approximated: oauth_resource not carried',
      ],
    ],
    [
      'env_vars not written',
      {command: 'notes', env_vars: ['TOKEN']},
      {type: 'stdio', command: 'notes'},
      {type: 'stdio', command: 'notes'},
      ['approximated: env_vars not carried; Droid starts the server with its own environment'],
      ['approximated: env_vars not carried; Claude Code starts the server with its own environment'],
    ],
    [
      'tool filters warn',
      {url: 'https://x.example/mcp', enabled_tools: ['a'], disabled_tools: ['b']},
      {type: 'http', url: 'https://x.example/mcp'},
      {type: 'http', url: 'https://x.example/mcp'},
      [
        'warning: enabled_tools not carried; every tool of the server is available',
        'warning: disabled_tools not carried; every tool of the server is available',
      ],
      [
        'warning: enabled_tools not carried; every tool of the server is available',
        'warning: disabled_tools not carried; every tool of the server is available',
      ],
    ],
    [
      'timeouts and required approximated',
      {command: 'notes', startup_timeout_sec: 1, startup_timeout_ms: 1, tool_timeout_sec: 1, required: true},
      {type: 'stdio', command: 'notes'},
      {type: 'stdio', command: 'notes'},
      [
        'approximated: startup_timeout_sec not carried',
        'approximated: startup_timeout_ms not carried',
        'approximated: tool_timeout_sec not carried',
        'approximated: required not carried',
      ],
      [
        'approximated: startup_timeout_sec not carried',
        'approximated: startup_timeout_ms not carried',
        'approximated: tool_timeout_sec not carried',
        'approximated: required not carried',
      ],
    ],
    [
      'enabled: false: no server, a dropped line',
      {command: 'notes', enabled: false, env_vars: ['A']},
      null,
      null,
      ['dropped: disabled in Codex'],
      ['dropped: disabled in Codex'],
    ],
    [
      'enabled: true and metadata: nothing',
      {command: 'notes', enabled: true, title: 'T', description: 'D', icons: []},
      {type: 'stdio', command: 'notes'},
      {type: 'stdio', command: 'notes'},
      [],
      [],
    ],
    [
      'an unknown key dropped',
      {command: 'notes', experimental: 1},
      {type: 'stdio', command: 'notes'},
      {type: 'stdio', command: 'notes'},
      ['dropped: experimental not carried'],
      ['dropped: experimental not carried'],
    ],
  ]
  it.each(rows)('%s', (_name, server, droid, claude, droidLines, claudeLines) => {
    const result = both({s: server})
    for (const [harness, expected, lines] of [
      ['droid', droid, droidLines],
      ['claude-code', claude, claudeLines],
    ] as const) {
      expect(result[harness].errors).toEqual([])
      expect(result[harness].servers).toEqual(expected === null ? {} : {s: expected})
      expect(result[harness].lines.map((line) => `${line.status}: ${line.detail}`)).toEqual(lines)
      expect(result[harness].lines.every((line) => line.name === 's')).toBe(true)
    }
  })

  it('writes keys in the order type, command, args, env, cwd, url, headers, oauth', () => {
    const stdio = convert({s: {cwd: 'mcp', env: {A: 'b'}, args: ['x'], command: 'notes'}}, 'claude-code').servers.s
    expect(Object.keys(stdio)).toEqual(['type', 'command', 'args', 'env', 'cwd'])
    const remote = {scopes: ['r'], bearer_token_env_var: 'T', url: 'https://x.example/mcp', type: 'http'}
    expect(Object.keys(convert({s: remote}, 'claude-code').servers.s)).toEqual(['type', 'url', 'headers', 'oauth'])
  })

  it.each([
    ['.', ROOT, ['./a', 'b'], [`${ROOT}/a`, 'b']],
    ['./', ROOT, ['./a'], [`${ROOT}/a`]],
    ['mcp', `${ROOT}/mcp`, ['./a'], [`${ROOT}/mcp/a`]],
    ['./mcp/', `${ROOT}/mcp`, ['./a'], [`${ROOT}/mcp/a`]],
    ['${PLUGIN_ROOT}', ROOT, ['./a'], [`${ROOT}/a`]],
    ['${PLUGIN_ROOT}/mcp', `${ROOT}/mcp`, ['./a'], [`${ROOT}/mcp/a`]],
  ])('normalises cwd %s and rewrites ./ values', (cwd, expected, args, rewritten) => {
    const {servers, errors} = convert({s: {command: './run', args, cwd}}, 'droid')
    expect(errors).toEqual([])
    expect(servers.s).toEqual({type: 'stdio', command: `${expected}/run`, args: rewritten, cwd: expected})
  })

  it.each([
    ['mcp/${PLUGIN_DATA}', `${ROOT}/mcp/${'${CLAUDE_PLUGIN_DATA}'}`],
    ['mcp/$PLUGIN_DATA/x', `${ROOT}/mcp/$CLAUDE_PLUGIN_DATA/x`],
  ])('renames Codex variables inside cwd %s, as in the values joined to it', (cwd, expected) => {
    const {servers, errors} = convert({s: {command: './run', cwd}}, 'claude-code')
    expect(errors).toEqual([])
    expect(servers.s).toEqual({type: 'stdio', command: `${expected}/run`, cwd: expected})
  })

  it('rewrites nothing without a cwd', () => {
    expect(convert({s: {command: './run', args: ['./a']}}, 'droid').servers.s).toEqual({
      type: 'stdio',
      command: './run',
      args: ['./a'],
    })
  })

  it.each(['/x', '\\x', 'C:\\x', 'C:/x', '\\\\host\\x', '.\\mcp', './../x', 'mcp/../../x', '${PLUGIN_DATA}'])(
    'rejects cwd %s on every OS',
    (cwd) => {
      for (const harness of ['droid', 'claude-code'] as const)
        expect(convert({s: {command: 'notes', cwd}}, harness)).toEqual({
          servers: {},
          lines: [],
          errors: [`${P}/mcpServers/s/cwd: ${CODEX_MESSAGES.cwd(cwd)}`],
        })
      expect(CODEX_MESSAGES.cwd(cwd)).toBe(`${cwd} must be a path inside the plugin, with /`)
    },
  )

  it('reads wrapped and plain server maps', () => {
    const server = {command: 'notes'}
    const expected = {type: 'stdio', command: 'notes'}
    expect(convertCodexMcp(P, {mcpServers: {a: server}}, 'droid').servers).toEqual({a: expected})
    expect(convertCodexMcp(P, {a: server}, 'droid').servers).toEqual({a: expected})
    // A server named mcpServers next to another server: the file is a plain map.
    expect(convertCodexMcp(P, {mcpServers: server, b: server}, 'droid').servers).toEqual({
      mcpServers: expected,
      b: expected,
    })
  })

  it('renames PLUGIN_ROOT and PLUGIN_DATA, braced and bare, in every string, and leaves CLAUDE_ names alone', () => {
    expect(
      rewriteCodexVariables('${PLUGIN_ROOT}/a $PLUGIN_DATA/b $PLUGIN_ROOTS $CLAUDE_PLUGIN_ROOT $PLUGIN_ROOT'),
    ).toBe('${CLAUDE_PLUGIN_ROOT}/a $CLAUDE_PLUGIN_DATA/b $PLUGIN_ROOTS $CLAUDE_PLUGIN_ROOT $CLAUDE_PLUGIN_ROOT')
    const server = {
      command: '${PLUGIN_ROOT}/bin/x',
      args: ['$PLUGIN_DATA/db'],
      env: {HOME_DIR: '${PLUGIN_DATA}'},
    }
    expect(convert({s: server}, 'claude-code').servers.s).toEqual({
      type: 'stdio',
      command: '${CLAUDE_PLUGIN_ROOT}/bin/x',
      args: ['$CLAUDE_PLUGIN_DATA/db'],
      env: {HOME_DIR: '${CLAUDE_PLUGIN_DATA}'},
    })
    const remote = {url: 'https://x.example/${PLUGIN_DATA}', http_headers: {'X-Root': '$PLUGIN_ROOT'}}
    expect(convert({s: remote}, 'droid').servers.s).toEqual({
      type: 'http',
      url: 'https://x.example/${CLAUDE_PLUGIN_DATA}',
      headers: {'X-Root': '$CLAUDE_PLUGIN_ROOT'},
    })
  })

  it('renames them in the strings forge generates: oauth.scopes and headers from env_http_headers', () => {
    const remote = {
      url: 'https://x.example/mcp',
      scopes: ['read', '${PLUGIN_DATA}/scope'],
      bearer_token_env_var: 'PLUGIN_DATA',
      env_http_headers: {'X-Root': 'PLUGIN_ROOT'},
    }
    expect(convert({s: remote}, 'claude-code').servers.s).toEqual({
      type: 'http',
      url: 'https://x.example/mcp',
      headers: {Authorization: 'Bearer ${CLAUDE_PLUGIN_DATA}', 'X-Root': '${CLAUDE_PLUGIN_ROOT}'},
      oauth: {scopes: 'read ${CLAUDE_PLUGIN_DATA}/scope'},
    })
  })

  it('keeps a server or header named __proto__ or constructor as its own entry in the emitted file', () => {
    const json = JSON.parse(
      '{"mcpServers": {"__proto__": {"command": "notes"}, "constructor": {"url": "https://x.example/mcp",' +
        ' "env_http_headers": {"__proto__": "ORG"}, "http_headers": {"constructor": "c"}}}}',
    )
    for (const harness of ['droid', 'claude-code'] as const) {
      const {servers, errors} = convertCodexMcp(P, json, harness)
      expect(errors).toEqual([])
      expect(Object.keys(servers)).toEqual(['__proto__', 'constructor'])
      const emitted = JSON.parse(JSON.stringify({mcpServers: servers}))
      expect(Object.hasOwn(emitted.mcpServers, '__proto__')).toBe(true)
      expect(Object.getOwnPropertyDescriptor(emitted.mcpServers, '__proto__')?.value).toEqual({
        type: 'stdio',
        command: 'notes',
      })
      const headers = emitted.mcpServers.constructor.headers
      expect(Object.keys(headers)).toEqual(harness === 'claude-code' ? ['constructor', '__proto__'] : ['constructor'])
      if (harness === 'claude-code') expect(Object.getOwnPropertyDescriptor(headers, '__proto__')?.value).toBe('${ORG}')
    }
  })
})

describe('0007-AC-6 Codex MCP shape rules (spec 0007 §4)', () => {
  it.each([
    ['not an object', 'x', `${P}/mcpServers/s: must be an object`],
    ['neither command nor url', {args: []}, `${P}/mcpServers/s: must have a string "command" or a string "url"`],
    [
      'both command and url',
      {command: 'a', url: 'https://x'},
      `${P}/mcpServers/s: must have a "command" or a "url", not both`,
    ],
    ['an unknown type', {command: 'a', type: 'sse'}, `${P}/mcpServers/s/type: must be stdio, http or streamable_http`],
    [
      'a type that disagrees',
      {url: 'https://x', type: 'stdio'},
      `${P}/mcpServers/s/type: stdio does not match a server with a "url"`,
    ],
    ['args not strings', {command: 'a', args: [1]}, `${P}/mcpServers/s/args: must be a list of strings`],
    ['env_vars not a list', {command: 'a', env_vars: 'A'}, `${P}/mcpServers/s/env_vars: must be a list of strings`],
    ['env not a string map', {command: 'a', env: {A: 1}}, `${P}/mcpServers/s/env: must map names to strings`],
    ['cwd not a string', {command: 'a', cwd: 1}, `${P}/mcpServers/s/cwd: must be a string`],
  ])('rejects %s', (_name, server, error) => {
    for (const harness of ['droid', 'claude-code'] as const)
      expect(convert({s: server}, harness)).toEqual({servers: {}, lines: [], errors: [error]})
  })

  it('rejects a file that is not an object', () => {
    expect(convertCodexMcp(P, [], 'droid').errors).toEqual([
      `${P}: must be a JSON object of MCP servers, optionally wrapped in "mcpServers"`,
    ])
  })
})
