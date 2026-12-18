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
