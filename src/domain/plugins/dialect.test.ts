import {describe, expect, it} from 'bun:test'

import {fixtureFiles, NATIVE_CLAUDE_DIR, NATIVE_DROID_DIR} from '@e2e/fixtures/plugin-packages'

import {rewriteDroidVariables} from './dialect'
import {emitClaude} from './emit'
import {emitFactory} from './emit/factory'
import {buildPluginPackage} from './package'
import {portabilityReport} from './portability'
import type {PluginFile, PluginLayout} from './types'

const decoder = new TextDecoder()
const texts = (files: PluginFile[]) => Object.fromEntries(files.map((f) => [f.path, decoder.decode(f.content)]))
const manifest = {name: 'demo', version: '1.0.0', forge: {}}
const fixture = (dir: string, layout: PluginLayout) => {
  const files = fixtureFiles(dir)
  return {source: texts(files), pkg: buildPluginPackage(manifest, files, layout)}
}
const report = (dir: string, layout: PluginLayout) =>
  Object.fromEntries(
    Object.entries(portabilityReport(fixture(dir, layout).pkg)).map(([harness, entries]) => [
      harness,
      entries.map((e) => `${e.status} ${e.kind} ${e.name}: ${e.detail}`),
    ]),
  )
const braced = (name: string) => '${' + name + '}'

describe('AC-5 native MCP emit (spec 0006 §4)', () => {
  it('writes a native MCP file as .mcp.json byte for byte, renaming Droid variables only in the Claude Code tree', () => {
    const droid = fixture(NATIVE_DROID_DIR, 'droid')
    expect(texts(emitFactory(droid.pkg).plugin)['.mcp.json']).toBe(droid.source['mcp.json'])
    expect(texts(emitClaude(droid.pkg).plugin)['.mcp.json']).toBe(
      droid.source['mcp.json']
        .replace(braced('DROID_PLUGIN_ROOT'), braced('CLAUDE_PLUGIN_ROOT'))
        .replace('$DROID_PLUGIN_DATA', '$CLAUDE_PLUGIN_DATA'),
    )
    const claude = fixture(NATIVE_CLAUDE_DIR, 'claude-code')
    expect(texts(emitClaude(claude.pkg).plugin)['.mcp.json']).toBe(claude.source['.mcp.json'])
    expect(texts(emitFactory(claude.pkg).plugin)['.mcp.json']).toBe(claude.source['mcp.json'])
  })
})

describe('AC-6 Droid-dialect files in the Claude Code tree (spec 0006 §4)', () => {
  const {source, pkg} = fixture(NATIVE_DROID_DIR, 'droid')
  const claude = texts(emitClaude(pkg).plugin)

  it('renames braced and bare Droid variables at a name boundary only', () => {
    const text = `$DROID_PLUGIN_ROOTX $DROID_PLUGIN_ROOT/x ${braced('FACTORY_PROJECT_DIR')} "$DROID_PROJECT_DIR" $DROID_PLUGIN_DATA`
    expect(rewriteDroidVariables(text)).toBe(
      `$DROID_PLUGIN_ROOTX $CLAUDE_PLUGIN_ROOT/x ${braced('CLAUDE_PROJECT_DIR')} "$CLAUDE_PROJECT_DIR" $CLAUDE_PLUGIN_DATA`,
    )
  })

  it('rewrites hooks.json: Droid-only tool groups and commandRegex removed, variables renamed, wrapper added', () => {
    expect(JSON.parse(claude['hooks/hooks.json'])).toEqual({
      hooks: {
        PreToolUse: [{matcher: 'Bash', hooks: [{type: 'command', command: '$CLAUDE_PLUGIN_ROOT/hooks/guard.sh'}]}],
        SessionStart: [
          {
            matcher: 'startup|resume',
            hooks: [{type: 'command', command: `${braced('CLAUDE_PLUGIN_ROOT')}/hooks/guard.sh`}],
          },
        ],
        PreCompact: [
          {matcher: 'manual', hooks: [{type: 'command', command: `${braced('CLAUDE_PLUGIN_ROOT')}/hooks/guard.sh`}]},
        ],
        SubagentStop: [
          {matcher: 'worker', hooks: [{type: 'command', command: `${braced('CLAUDE_PLUGIN_ROOT')}/hooks/guard.sh`}]},
          {matcher: '*', hooks: [{type: 'command', command: `${braced('CLAUDE_PLUGIN_ROOT')}/hooks/guard.sh`}]},
        ],
      },
    })
  })

  it('keeps every other file byte-identical, and the Droid tree keeps the original bytes', () => {
    for (const [emitted, original] of [
      ['commands/greet.md', 'commands/greet.md'],
      ['hooks/guard.sh', 'hooks/guard.sh'],
      ['agents/reviewer.md', 'droids/reviewer.md'],
      ['skills/hello/SKILL.md', 'skills/hello/SKILL.md'],
      ['.lsp.json', '.lsp.json'],
    ])
      expect(claude[emitted]).toBe(source[original])
    expect(texts(emitFactory(pkg).plugin)['hooks/hooks.json']).toBe(source['hooks/hooks.json'])
  })

  it('leaves Agent Plugins and Claude-dialect files alone', () => {
    const native = fixture(NATIVE_CLAUDE_DIR, 'claude-code')
    const emitted = texts(emitClaude(native.pkg).plugin)
    for (const path of ['hooks/hooks.json', '.mcp.json', '.lsp.json', 'agents/reviewer.md', 'commands/greet.md'])
      expect(emitted[path]).toBe(native.source[path])
  })
})

describe('portability lines for native dialects (spec 0006 §4)', () => {
  it('AC-21: Droid-dialect hooks and agents reaching Claude Code before tool-name mapping', () => {
    expect(report(NATIVE_DROID_DIR, 'droid')).toEqual({
      'claude-code': [
        'approximated agent reviewer: tool names not mapped: Read, Grep, Glob, LS, Execute',
        'approximated agent worker: tool names not mapped: Read, Execute, Task',
        `approximated command greet: commands/greet.md references ${braced('DROID_PLUGIN_ROOT')}, which Claude Code does not set; not rewritten`,
        'adapted hook hooks: hooks.json event map wrapped in {"hooks": …}, the only shape Claude Code loads',
        'dropped hook PreToolUse/Execute: tool-name mapping arrives with forge-cli#115 part 2',
        "warning hook PreToolUse/Bash: runs on every Bash call; the script must filter or add Claude Code's if field",
        'approximated hook SubagentStop/worker: Droid ignores this matcher, Claude Code tests it against the agent type, so this hook may run for fewer subagents',
        'approximated hook hooks: hooks/guard.sh references $DROID_PROJECT_DIR, which Claude Code does not set; not rewritten',
      ],
      droid: [],
    })
  })

  it('AC-20: Claude-dialect hooks reaching Droid unchanged', () => {
    const {source, pkg} = fixture(NATIVE_CLAUDE_DIR, 'claude-code')
    expect(texts(emitFactory(pkg).plugin)['hooks/hooks.json']).toBe(source['hooks/hooks.json'])
    expect(report(NATIVE_CLAUDE_DIR, 'claude-code')).toEqual({
      'claude-code': [],
      droid: [
        'approximated hook PreToolUse/Write|Edit: Droid does not alias ApplyPatch to Edit, so this hook skips ApplyPatch edits',
        'approximated hook PreToolUse/^Bash$: Droid tests a regex matcher against Droid tool names only, so it never matches Bash',
        'approximated hook PreToolUse/^Bash$: Droid does not support the handler "if" field, so this hook runs on every matching call',
        'dropped hook PreToolUse/Read: Droid ignores hook handlers of type "prompt"',
        'approximated hook SubagentStop/reviewer: Droid ignores the matcher, so this hook runs after every subagent',
        'dropped hook PermissionRequest: Droid does not run PermissionRequest hooks',
        'dropped lsp lsp: Droid plugins do not load LSP servers',
      ],
    })
  })
})
