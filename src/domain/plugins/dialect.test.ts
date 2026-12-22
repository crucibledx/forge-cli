import {describe, expect, it} from 'bun:test'

import {fixtureFiles, NATIVE_CLAUDE_DIR, NATIVE_DROID_DIR} from '@e2e/fixtures/plugin-packages'

import {commandRegexRules, rewriteDroidVariables} from './dialect'
import {emitClaude} from './emit'
import {emitFactory} from './emit/factory'
import {buildPluginPackage} from './package'
import {portabilityReport, portabilitySummary} from './portability'
import type {PluginFile, PluginLayout} from './types'

const decoder = new TextDecoder()
const texts = (files: PluginFile[]) => Object.fromEntries(files.map((f) => [f.path, decoder.decode(f.content)]))
const manifest = {name: 'demo', version: '1.0.0', forge: {}}
const fixture = (dir: string, layout: PluginLayout) => {
  const files = fixtureFiles(dir)
  return {source: texts(files), pkg: buildPluginPackage(manifest, files, layout)}
}
const report = (dir: string, layout: PluginLayout, options?: {compile?: boolean}) =>
  Object.fromEntries(
    Object.entries(portabilityReport(fixture(dir, layout).pkg, options)).map(([harness, entries]) => [
      harness,
      entries.map((e) => `${e.status} ${e.kind} ${e.name}: ${e.detail}`),
    ]),
  )
const braced = (name: string) => '${' + name + '}'
const mapped = (rule: string) =>
  `commandRegex mapped to if ${rule}; Claude Code tests each subcommand and runs the hook when it cannot split a command`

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

  it('rewrites hooks.json: commandRegex mapped to if, variables renamed, wrapper added, matchers left to compile', () => {
    expect(JSON.parse(claude['hooks/hooks.json'])).toEqual({
      hooks: {
        PreToolUse: [
          {
            matcher: 'Execute',
            hooks: [
              {
                type: 'command',
                if: 'Bash(*git push*)',
                command: `${braced('CLAUDE_PLUGIN_ROOT')}/hooks/guard.sh`,
                timeout: 15,
              },
            ],
          },
          {
            matcher: 'Bash',
            hooks: [{type: 'command', if: 'Bash(*rm *)', command: '$CLAUDE_PLUGIN_ROOT/hooks/guard.sh'}],
          },
        ],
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
  const commandLine = `approximated command greet: commands/greet.md references ${braced('DROID_PLUGIN_ROOT')}, which Claude Code does not set; not rewritten`
  const wrapperLine =
    'adapted hook hooks: hooks.json event map wrapped in {"hooks": …}, the only shape Claude Code loads'
  const regexLines = [
    `approximated hook PreToolUse/Execute: ${mapped('Bash(*git push*)')}`,
    `approximated hook PreToolUse/Bash: ${mapped('Bash(*rm *)')}`,
    'approximated hook SubagentStop/worker: Droid ignores this matcher, Claude Code tests it against the agent type, so this hook may run for fewer subagents',
  ]
  const variableLine =
    'approximated hook hooks: hooks/guard.sh references $DROID_PROJECT_DIR, which Claude Code does not set; not rewritten'
  // Spec 0008 §2, §4: Codex gets no tool mapping, so its lines do not depend on compile.
  const codexDroidLines = [
    'dropped agent reviewer: Codex plugins do not load agents',
    'dropped agent worker: Codex plugins do not load agents',
    'warning hook PreToolUse/Execute: commandRegex not carried; the hook runs for every command',
    'warning hook PreToolUse/Execute: Execute is not a known Codex tool name; check that it matches',
    'warning hook PreToolUse/Bash: commandRegex not carried; the hook runs for every command',
    'approximated hook SubagentStop/worker: Droid ignores this matcher; Codex tests it against codex_agent_type, so this hook may run less often',
    'warning mcp notes: Codex does not set CLAUDE_PLUGIN_DATA for MCP servers',
    'dropped output-style terse: Codex plugins do not load output styles',
  ]

  it('AC-11, AC-12: Droid-dialect agents and hooks reaching Claude Code name what the tool mapping drops', () => {
    expect(report(NATIVE_DROID_DIR, 'droid')).toEqual({
      'claude-code': [
        'approximated agent reviewer: dropped LS: no Claude Code counterpart',
        'approximated agent worker: dropped Task: no Claude Code counterpart',
        commandLine,
        wrapperLine,
        ...regexLines,
        variableLine,
      ],
      codex: codexDroidLines,
      droid: [],
    })
  })

  it('AC-12: with compile disabled nothing is mapped, and each Droid-dialect agent and hook says so', () => {
    expect(report(NATIVE_DROID_DIR, 'droid', {compile: false})).toEqual({
      'claude-code': [
        'approximated agent reviewer: tool names not mapped (compile is disabled)',
        'approximated agent worker: tool names not mapped (compile is disabled)',
        commandLine,
        wrapperLine,
        ...regexLines,
        'approximated hook hooks: tool names not mapped (compile is disabled)',
        variableLine,
      ],
      codex: codexDroidLines,
      droid: [],
    })
  })

  it('AC-11, AC-12: names a dropped group or agent, a kept regex, and a deny list without tools', () => {
    const file = (path: string, text: string) => ({path, content: new TextEncoder().encode(text)})
    const hooks = {
      PreToolUse: [
        {matcher: 'LS', hooks: [{type: 'command', command: 'x'}]},
        {matcher: '^Exec.*', hooks: [{type: 'command', command: 'x'}]},
      ],
      SessionStart: [{matcher: 'startup|resume', hooks: [{type: 'command', command: 'x'}]}],
    }
    const pkg = buildPluginPackage(
      manifest,
      [
        file('droids/deny.md', '---\nname: deny\ndescription: D.\ndisallowedTools: Execute, LS\n---\nBody\n'),
        file('droids/dead.md', '---\nname: dead\ndescription: D.\ntools: [LS, Task]\n---\nBody\n'),
        file('hooks/hooks.json', JSON.stringify({hooks})),
      ],
      'droid',
    )
    expect(portabilityReport(pkg)['claude-code'].map((e) => `${e.status} ${e.kind} ${e.name}: ${e.detail}`)).toEqual([
      'dropped agent dead: no listed tool has a Claude Code counterpart, so the agent is not delivered',
      'approximated agent deny: disallowedTools Execute, LS delivered as written, as Claude Code tool names',
      'dropped hook PreToolUse/LS: no listed tool has a Claude Code counterpart, so the group is not delivered',
      'approximated hook PreToolUse/^Exec.*: regex matcher kept as written; Claude Code tests it against Claude Code tool names',
    ])
  })
  it('AC-20, AC-22: Claude-dialect hooks reaching Droid unchanged by the emitter; compile adds ApplyPatch', () => {
    const {source, pkg} = fixture(NATIVE_CLAUDE_DIR, 'claude-code')
    expect(texts(emitFactory(pkg).plugin)['hooks/hooks.json']).toBe(source['hooks/hooks.json'])
    const applyPatchLine =
      'approximated hook PreToolUse/Write|Edit: Droid does not alias ApplyPatch to Edit, so this hook skips ApplyPatch edits'
    const lines = [
      'approximated hook PreToolUse/^Bash$: Droid tests a regex matcher against Droid tool names only, so it never matches Bash',
      'approximated hook PreToolUse/^Bash$: Droid does not support the handler "if" field, so this hook runs on every matching call',
      'dropped hook PreToolUse/Read: Droid ignores hook handlers of type "prompt"',
      'approximated hook SubagentStop/reviewer: Droid ignores the matcher, so this hook runs after every subagent',
      'dropped hook PermissionRequest: Droid does not run PermissionRequest hooks',
      'dropped lsp lsp: Droid plugins do not load LSP servers',
    ]
    const codex = [
      'dropped agent reviewer: Codex plugins do not load agents',
      'warning hook PreToolUse/Read: Read is not a known Codex tool name; check that it matches',
      'dropped hook PreToolUse/Read: Codex does not run hook handlers of type "prompt"',
      'approximated hook SubagentStop/reviewer: Codex tests this matcher against codex_agent_type, Claude Code against agent_type',
      'dropped lsp lsp: Codex plugins do not load LSP servers',
      "warning mcp notes: env NOTES_KEY: Codex does not expand ${…}; set it in Codex's environment",
      'dropped output-style terse: Codex plugins do not load output styles',
    ]
    expect(report(NATIVE_CLAUDE_DIR, 'claude-code')).toEqual({'claude-code': [], codex, droid: lines})
    expect(report(NATIVE_CLAUDE_DIR, 'claude-code', {compile: false})).toEqual({
      'claude-code': [],
      codex,
      droid: [applyPatchLine, ...lines],
    })
  })
})
describe('AC-6 commandRegex as handler if rules (spec 0006 §4, part 3)', () => {
  it('maps each simple pattern to one rule per alternative', () => {
    const cases: Array<[string, string[]]> = [
      ['git\\s+push', ['Bash(*git push*)']],
      ['git\\s\\s+push', ['Bash(*git push*)']],
      ['^git ', ['Bash(git *)']],
      ['^git push$', ['Bash(git push)']],
      ['rm\\s', ['Bash(*rm *)']],
      ['gh\\s+api\\s+.*merge', ['Bash(*gh api *merge*)']],
      [
        '(git\\s+push|gh\\s+pr\\s+merge|gh\\s+api\\s+.*merge)',
        ['Bash(*git push*)', 'Bash(*gh pr merge*)', 'Bash(*gh api *merge*)'],
      ],
      ['(?:^npm publish|^yarn npm publish$)', ['Bash(npm publish*)', 'Bash(yarn npm publish)']],
      ['make\\.sh --flag=1', ['Bash(*make.sh --flag=1*)']],
      ['\\+x\\-y\\/z ~/@%,:a', ['Bash(*+x-y/z ~/@%,:a*)']],
      ['.*push', ['Bash(*push*)']],
      ['deploy:$', ['Bash(*deploy:)']],
    ]
    for (const [pattern, rules] of cases) expect([pattern, commandRegexRules(pattern)]).toEqual([pattern, rules])
  })

  it('calls a pattern not simple for anything outside words, separators and wildcards', () => {
    const cases = [
      'git\\s+[a-z]+', // character class
      'git+', // quantifier other than \s+
      'git\\s*push', // \s* is not a separator
      'git (push|pull)', // inner group
      '(?=git)push', // lookaround
      'deploy:', // last word ends in ':' without '$'
      'FOO=1 git', // first word contains '='
      'git|', // an alternative without a word
      '^$',
      'git\\d',
      'a.b', // unescaped dot
    ]
    for (const pattern of cases) expect([pattern, commandRegexRules(pattern)]).toEqual([pattern, undefined])
  })

  const file = (path: string, text: string) => ({path, content: new TextEncoder().encode(text)})
  const handled = (hooks: string) => {
    const pkg = buildPluginPackage(manifest, [file('hooks/hooks.json', hooks)], 'droid')
    return {
      text: texts(emitClaude(pkg).plugin)['hooks/hooks.json'],
      lines: portabilityReport(pkg)['claude-code'].map((e) => `${e.status} ${e.kind} ${e.name}: ${e.detail}`),
      summary: portabilitySummary(pkg)['claude-code'],
    }
  }

  it('copies each handler once per alternative, handler-major, inserting if after type and keeping other bytes', () => {
    const source = [
      '{"hooks": {',
      '  "PreToolUse": [',
      '    {   "matcher": "Execute",',
      '        "commandRegex": "^git push$|rm\\\\s",',
      '        "hooks": [',
      '            {',
      '                "type": "command",',
      '                "command": "a.sh"',
      '            },',
      '            {"timeout": 5, "type": "command", "command": "b.sh"}',
      '        ]',
      '    }',
      '  ],',
      '  "Stop": [{"hooks": [{"type": "command", "command": "c.sh"}]}]',
      '}}',
      '',
    ].join('\n')
    const {text, lines, summary} = handled(source)
    expect(text).toBe(
      [
        '{"hooks": {',
        '  "PreToolUse": [',
        '    {   "matcher": "Execute",',
        '        "hooks": [',
        '            {',
        '                "type": "command",',
        '                "if": "Bash(git push)",',
        '                "command": "a.sh"',
        '            },',
        '            {',
        '                "type": "command",',
        '                "if": "Bash(*rm *)",',
        '                "command": "a.sh"',
        '            },',
        '            {"timeout": 5, "type": "command", "if": "Bash(git push)", "command": "b.sh"},',
        '            {"timeout": 5, "type": "command", "if": "Bash(*rm *)", "command": "b.sh"}',
        '        ]',
        '    }',
        '  ],',
        '  "Stop": [{"hooks": [{"type": "command", "command": "c.sh"}]}]',
        '}}',
        '',
      ].join('\n'),
    )
    expect(lines).toEqual([
      'approximated hook PreToolUse/Execute: commandRegex mapped to if Bash(git push), Bash(*rm *); Claude Code tests ' +
        'each subcommand and runs the hook when it cannot split a command; a command matching several patterns runs ' +
        'it once per pattern',
    ])
    expect(summary).toBe('claude-code: 1 hook (approximated: commandRegex mapped to if)')
  })

  it('keeps each original separator between handlers when adding if (0006 AC-6)', () => {
    const source =
      '{"hooks": {"PreToolUse": [{"commandRegex": "git", "hooks": [' +
      '{"type": "command", "command": "a.sh"}, {"type": "command", "command": "b.sh"},\n\t{"type": "command", "command": "c.sh"}' +
      ']}]}}\n'
    expect(handled(source).text).toBe(
      '{"hooks": {"PreToolUse": [{"hooks": [' +
        '{"type": "command", "if": "Bash(*git*)", "command": "a.sh"}, ' +
        '{"type": "command", "if": "Bash(*git*)", "command": "b.sh"},\n\t' +
        '{"type": "command", "if": "Bash(*git*)", "command": "c.sh"}' +
        ']}]}}\n',
    )
  })

  it('removes a pattern that is not simple, or a group with a handler that sets if, with the warning line', () => {
    const groups = [
      {matcher: 'Execute', commandRegex: 'git\\s+[a-z]+', hooks: [{type: 'command', command: 'a.sh'}]},
      {matcher: 'Execute', commandRegex: 'git', hooks: [{type: 'command', if: 'Bash(git *)', command: 'b.sh'}]},
    ]
    const {text, lines, summary} = handled(JSON.stringify({hooks: {PostToolUse: groups}}, null, 2))
    expect(JSON.parse(text).hooks.PostToolUse).toEqual(groups.map(({commandRegex: _, ...group}) => group))
    const warning = "runs on every Bash call; the script must filter or add Claude Code's if field"
    expect(lines).toEqual([
      `warning hook PostToolUse/Execute: ${warning}`,
      `warning hook PostToolUse/Execute: ${warning}`,
    ])
    expect(summary).toBe('claude-code: 1 hook (warning: commandRegex removed)')
  })

  it('drops a group whose pattern does not compile, and removes an empty pattern or one on another event silently', () => {
    const hook = [{type: 'command', command: 'a.sh'}]
    const {text, lines, summary} = handled(
      JSON.stringify({
        hooks: {
          PreToolUse: [
            {matcher: 'Execute', commandRegex: 'git[', hooks: hook},
            {matcher: 'Execute', commandRegex: '', hooks: hook},
            {matcher: 'Execute', commandRegex: 'rm\\s', hooks: hook},
          ],
          PostToolUse: [{matcher: 'Execute', commandRegex: '(', hooks: hook}],
          SessionStart: [{matcher: 'startup', commandRegex: 'git[', hooks: hook}],
        },
      }),
    )
    expect(JSON.parse(text)).toEqual({
      hooks: {
        PreToolUse: [
          {matcher: 'Execute', hooks: hook},
          {matcher: 'Execute', hooks: [{type: 'command', if: 'Bash(*rm *)', command: 'a.sh'}]},
        ],
        SessionStart: [{matcher: 'startup', hooks: hook}],
      },
    })
    const dropped = 'commandRegex does not compile; Droid ignores this group'
    expect(lines).toEqual([
      `dropped hook PreToolUse/Execute: ${dropped}`,
      `approximated hook PreToolUse/Execute: ${mapped('Bash(*rm *)')}`,
      `dropped hook PostToolUse/Execute: ${dropped}`,
    ])
    expect(summary).toBe(
      'claude-code: 1 hook (approximated: commandRegex mapped to if; dropped: commandRegex does not compile)',
    )
  })

  it('maps with compile disabled too, leaving the matcher to compile', () => {
    const source = JSON.stringify({
      hooks: {PreToolUse: [{matcher: 'Execute', commandRegex: 'rm\\s', hooks: [{type: 'command', command: 'a.sh'}]}]},
    })
    const pkg = buildPluginPackage(manifest, [file('hooks/hooks.json', source)], 'droid')
    expect(JSON.parse(texts(emitClaude(pkg).plugin)['hooks/hooks.json']).hooks.PreToolUse).toEqual([
      {matcher: 'Execute', hooks: [{type: 'command', if: 'Bash(*rm *)', command: 'a.sh'}]},
    ])
    expect(portabilityReport(pkg, {compile: false})['claude-code'].map((e) => e.detail)).toEqual([
      mapped('Bash(*rm *)'),
      'tool names not mapped (compile is disabled)',
    ])
  })
})
