import {describe, expect, it} from 'bun:test'

import {CODEX_TOOL_NAMES, codexHooks} from './dialect'

const show = (lines: ReturnType<typeof codexHooks>['lines']) => lines.map((l) => `${l.status} ${l.name}: ${l.detail}`)

describe('0008-AC-6 codexHooks (spec 0008 §4)', () => {
  const session = '    "SessionStart": [{"matcher": "startup", "hooks": [{"type": "command", "command": "a"}]}],'
  const source = [
    '{',
    '  "hooks": {',
    session,
    '    "Notification": [{"hooks": [{"type": "command", "command": "b"}]}],',
    '    "PreToolUse": [',
    '      {"matcher": "Read|Bash", "hooks": [{"type": "command", "command": "c"}]},',
    '      {"matcher": "Bash|Edit|mcp__fs__read", "hooks": [{"type": "command", "command": "d"}]},',
    '      {"matcher": "Write", "hooks": [{"type": "prompt", "prompt": "p"}]},',
    '      {"matcher": "Edit", "hooks": [{"type": "command", "command": "e"}, {"type": "prompt", "prompt": "q"}]},',
    '      {"matcher": "mcp__fs__write", "hooks": [{"type": "mcp_tool", "server": "fs", "tool": "audit"}]}',
    '    ]',
    '  }',
    '}',
    '',
  ].join('\n')

  it('removes what Codex does not run and keeps every other byte', () => {
    const {text, lines} = codexHooks(source, undefined)
    expect(text).toContain(session)
    expect(text).toContain('      {"matcher": "Read|Bash", "hooks": [{"type": "command", "command": "c"}]},')
    expect(JSON.parse(text)).toEqual({
      hooks: {
        SessionStart: [{matcher: 'startup', hooks: [{type: 'command', command: 'a'}]}],
        PreToolUse: [
          {matcher: 'Read|Bash', hooks: [{type: 'command', command: 'c'}]},
          {matcher: 'Bash|Edit|mcp__fs__read', hooks: [{type: 'command', command: 'd'}]},
          {matcher: 'Edit', hooks: [{type: 'command', command: 'e'}]},
          {matcher: 'mcp__fs__write', hooks: [{type: 'mcp_tool', server: 'fs', tool: 'audit'}]},
        ],
      },
    })
    expect(show(lines)).toEqual([
      'dropped Notification: Codex does not run Notification hooks',
      'warning PreToolUse/Read|Bash: Read is not a known Codex tool name; check that it matches',
      'dropped PreToolUse/Write: Codex does not run hook handlers of type "prompt"',
      'dropped PreToolUse/Edit: Codex does not run hook handlers of type "prompt"',
      'approximated PreToolUse/mcp__fs__write: mcp_tool calls server "fs"; check that Codex names the plugin\'s server that way',
    ])
  })

  it('leaves a bare event map bare and a file Codex runs whole unchanged', () => {
    const bare = '{"SessionStart": [{"matcher": "startup", "hooks": [{"type": "command", "command": "a"}]}]}'
    expect(codexHooks(bare, 'claude-code')).toEqual({text: bare, lines: []})
  })

  it('Droid dialect: renames Droid variables and removes commandRegex with a warning', () => {
    const droid = JSON.stringify({
      PreToolUse: [
        {
          matcher: 'Bash',
          commandRegex: 'git\\s+push',
          hooks: [{type: 'command', command: '${DROID_PLUGIN_ROOT}/guard.sh'}],
        },
      ],
      SubagentStop: [{matcher: 'worker', hooks: [{type: 'command', command: '$DROID_PLUGIN_ROOT/x.sh'}]}],
    })
    const {text, lines} = codexHooks(droid, 'droid')
    expect(JSON.parse(text)).toEqual({
      PreToolUse: [{matcher: 'Bash', hooks: [{type: 'command', command: '${CLAUDE_PLUGIN_ROOT}/guard.sh'}]}],
      SubagentStop: [{matcher: 'worker', hooks: [{type: 'command', command: '$CLAUDE_PLUGIN_ROOT/x.sh'}]}],
    })
    expect(show(lines)).toEqual([
      'warning PreToolUse/Bash: commandRegex not carried; the hook runs for every command',
      'approximated SubagentStop/worker: Droid ignores this matcher; Codex tests it against codex_agent_type, so this hook may run less often',
    ])
  })

  it('knows Codex tool names and their aliases, and every mcp__ name', () => {
    expect([...CODEX_TOOL_NAMES]).toEqual(['Bash', 'apply_patch', 'Edit', 'Write', 'Agent', 'spawn_agent'])
    const matcher = (name: string) =>
      JSON.stringify({PreToolUse: [{matcher: name, hooks: [{type: 'command', command: 'x'}]}]})
    for (const name of [...CODEX_TOOL_NAMES, 'mcp__any__tool', 'Agent|spawn_agent'])
      expect(codexHooks(matcher(name), 'claude-code').lines).toEqual([])
    expect(show(codexHooks(matcher('update_plan|Read|Read'), 'claude-code').lines)).toEqual([
      'warning PreToolUse/update_plan|Read|Read: update_plan is not a known Codex tool name; check that it matches',
      'warning PreToolUse/update_plan|Read|Read: Read is not a known Codex tool name; check that it matches',
    ])
  })
})
