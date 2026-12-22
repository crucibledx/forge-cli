import {describe, expect, it} from 'bun:test'

import type {PluginFile} from '@domain/plugins'

import {checkPluginFiles} from './check'
import {checkNativeMcp} from './mcp'

const CODEX = '.codex-plugin/plugin.json'
const file = (path: string, value: unknown): PluginFile => ({
  path,
  content: new TextEncoder().encode(JSON.stringify(value)),
})
const check = (servers: Record<string, unknown>) =>
  checkPluginFiles([file(CODEX, {name: 'demo', version: '1.0.0'}), file('.mcp.json', {mcpServers: servers})])
const at = (server: string, field: string, message: string) => `.mcp.json/mcpServers/${server}/${field}: ${message}`

describe('0007-AC-6 Codex MCP validation (spec 0007 §4)', () => {
  it.each([
    [
      'both command and url',
      {command: 'a', url: 'https://x.example'},
      '.mcp.json/mcpServers/s: must have a "command" or a "url", not both',
    ],
    [
      'a type that disagrees',
      {command: 'a', type: 'http'},
      at('s', 'type', 'http does not match a server with a "command"'),
    ],
    ['args not strings', {command: 'a', args: ['x', 1]}, at('s', 'args', 'must be a list of strings')],
    ['env_vars not strings', {command: 'a', env_vars: [1]}, at('s', 'env_vars', 'must be a list of strings')],
    ['env not a string map', {command: 'a', env: {A: true}}, at('s', 'env', 'must map names to strings')],
    [
      'cwd outside the plugin',
      {command: 'a', cwd: '../x'},
      at('s', 'cwd', '../x must be a path inside the plugin, with /'),
    ],
    ['a non-https remote url', {url: 'http://x.example/mcp'}, at('s', 'url', 'must use https for a non-loopback host')],
    ['user info in the url', {url: 'https://u:p@x.example/mcp'}, at('s', 'url', 'must not contain user information')],
    [
      'a command escaping the root',
      {command: './../x', cwd: '.'},
      at('s', 'command', 'resolves outside the plugin root'),
    ],
    [
      'an args value escaping the root',
      {command: 'node', args: ['./../x'], cwd: '.'},
      at('s', 'args', 'resolves outside the plugin root'),
    ],
    [
      'an args value escaping the root with backslashes',
      {command: 'node', args: ['${PLUGIN_ROOT}\\..\\outside.js']},
      at('s', 'args', 'resolves outside the plugin root'),
    ],
    [
      'an args value escaping a bare $PLUGIN_ROOT',
      {command: 'node', args: ['$PLUGIN_ROOT/../outside.js']},
      at('s', 'args', 'resolves outside the plugin root'),
    ],
    [
      'a command escaping a bare $PLUGIN_ROOT',
      {command: '$PLUGIN_ROOT/../outside'},
      at('s', 'command', 'resolves outside the plugin root'),
    ],
    [
      'a command escaping the root with backslashes',
      {command: '${PLUGIN_ROOT}\\bin\\..\\..\\outside'},
      at('s', 'command', 'resolves outside the plugin root'),
    ],
    [
      'a command glued onto a braced ${PLUGIN_ROOT}',
      {command: '${PLUGIN_ROOT}./../outside'},
      at('s', 'command', 'resolves outside the plugin root'),
    ],
    [
      'a command glued onto a bare $PLUGIN_ROOT, without a separator',
      {command: '$PLUGIN_ROOT-evil'},
      at('s', 'command', 'resolves outside the plugin root'),
    ],
    [
      'an args value glued onto a braced ${PLUGIN_ROOT}',
      {command: 'node', args: ['${PLUGIN_ROOT}./../outside.js']},
      at('s', 'args', 'resolves outside the plugin root'),
    ],
  ])('rejects %s, naming .mcp.json', (_label, server, error) => {
    expect(check({s: server}).errors).toEqual([error])
  })

  it('rejects a converted cwd or args value that escapes ${CLAUDE_PLUGIN_ROOT}', () => {
    const root = '${CLAUDE_PLUGIN_ROOT}'
    expect(
      checkNativeMcp('.mcp.json', {
        mcpServers: {s: {command: 'node', args: [`${root}/../x`], cwd: `${root}/a/../../x`}},
      }).errors,
    ).toEqual([at('s', 'args', 'resolves outside the plugin root'), at('s', 'cwd', 'resolves outside the plugin root')])
    expect(checkNativeMcp('.mcp.json', {mcpServers: {s: {command: 'node', args: [`${root}/a/../b`]}}}).errors).toEqual(
      [],
    )
  })

  it('rejects text glued onto ${CLAUDE_PLUGIN_ROOT} in command, args and cwd, braced or bare', () => {
    for (const root of ['${CLAUDE_PLUGIN_ROOT}', '${DROID_PLUGIN_ROOT}', '$CLAUDE_PLUGIN_ROOT'])
      expect(
        checkNativeMcp('.mcp.json', {
          mcpServers: {s: {command: `${root}./../x`, args: [`${root}.`], cwd: `${root}-x/y`}},
        }).errors,
      ).toEqual([
        at('s', 'command', 'resolves outside the plugin root'),
        at('s', 'args', 'resolves outside the plugin root'),
        at('s', 'cwd', 'resolves outside the plugin root'),
      ])
    expect(
      checkNativeMcp('.mcp.json', {
        mcpServers: {s: {command: '${CLAUDE_PLUGIN_ROOT}', args: ['$CLAUDE_PLUGIN_ROOTS.x']}},
      }).errors,
    ).toEqual([])
  })

  it('accepts root-relative values in every spelling that stay inside the plugin', () => {
    const inside = {
      command: '$PLUGIN_ROOT/bin/server',
      args: ['${PLUGIN_ROOT}\\lib\\..\\main.js', '$PLUGIN_ROOT/a', '$PLUGIN_ROOTS/../x', '--flag=../x'],
    }
    expect(check({s: inside}).errors).toEqual([])
    expect(check({s: {command: '${PLUGIN_ROOT}\\bin\\server'}}).errors).toEqual([])
  })

  it('warns on a literal credential header, not on one that only references ${VAR} names', () => {
    const literal = check({s: {url: 'https://x.example/mcp', http_headers: {Authorization: 'Bearer abc'}}})
    expect(literal.errors).toEqual([])
    expect(literal.warnings).toEqual([
      at('s', 'headers/Authorization', 'carries credentials; headers are visible package data'),
    ])
    for (const server of [
      {url: 'https://x.example/mcp', bearer_token_env_var: 'TOKEN'},
      {url: 'https://x.example/mcp', env_http_headers: {Cookie: 'COOKIE'}},
      {url: 'https://x.example/mcp', http_headers: {Authorization: '${TOKEN}'}},
    ])
      expect(check({s: server}).warnings).toEqual([])
  })
})

describe('0008-AC-5 checkNativeMcp on the .mcp.json written for Codex (spec 0008 §3)', () => {
  const codex = (server: Record<string, unknown>) =>
    checkNativeMcp('.mcp.json', {mcpServers: {s: server}}, {pluginRelative: true})

  it('rejects a cwd, command or args value that leaves the plugin from the plugin-relative cwd', () => {
    expect(codex({command: 'node', cwd: '../x'}).errors).toEqual([at('s', 'cwd', 'resolves outside the plugin root')])
    expect(codex({command: 'node', args: ['../../x.js'], cwd: 'mcp'}).errors).toEqual([
      at('s', 'args', 'resolves outside the plugin root'),
    ])
    expect(codex({command: '../../bin/notes', cwd: 'a'}).errors).toEqual([
      at('s', 'command', 'resolves outside the plugin root'),
    ])
  })

  it('accepts the ./ and ../ paths mcpForCodex writes', () => {
    expect(codex({command: './bin/notes', args: ['./config.json', '.'], cwd: '.'}).errors).toEqual([])
    expect(codex({command: '../../bin/notes', args: ['../servers/notes.js', '..'], cwd: 'a/b'}).errors).toEqual([])
    expect(codex({command: 'node', args: ['../x'], cwd: '/srv'}).errors).toEqual([])
  })

  it('checks http_headers like headers: a literal credential warns, an invalid name is rejected', () => {
    const literal = codex({url: 'https://x.example/mcp', http_headers: {Authorization: 'Basic abc'}})
    expect(literal).toEqual({
      errors: [],
      warnings: [at('s', 'http_headers/Authorization', 'carries credentials; headers are visible package data')],
    })
    expect(codex({url: 'https://x.example/mcp', http_headers: {Cookie: '${COOKIE}'}}).warnings).toEqual([])
    expect(codex({url: 'https://x.example/mcp', http_headers: {'Bad Name': 'x'}}).errors).toEqual([
      at('s', 'http_headers/Bad Name', 'is not a valid HTTP header name'),
    ])
  })

  it('validate rejects a Claude Code package whose Codex .mcp.json leaves the plugin', () => {
    const claude = (server: Record<string, unknown>) =>
      checkPluginFiles([
        file('.claude-plugin/plugin.json', {name: 'demo', version: '1.0.0'}),
        file('.mcp.json', {mcpServers: {s: server}}),
      ])
    expect(claude({command: 'node', cwd: './../x'}).errors).toEqual([
      at('s', 'cwd', 'resolves outside the plugin root'),
    ])
    expect(
      claude({command: 'node', args: ['${CLAUDE_PLUGIN_ROOT}/servers/notes.js'], cwd: '${CLAUDE_PLUGIN_ROOT}/mcp'})
        .errors,
    ).toEqual([])
  })
})
