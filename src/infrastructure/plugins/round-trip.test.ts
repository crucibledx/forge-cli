/**
 * Spec 0006 AC-8, AC-9: a plugin delivered to one harness, installed by it, and imported back as a `local` source
 * reaches the other harness with the promised bytes, and its agents lose exactly the tools the §5 tables drop.
 */

import {describe, expect, it} from 'bun:test'

import {compile, COMPILE_SUPPORT, splitFrontmatter, stampEmitted} from '@domain/compile'
import {COMPILE_CONFIG_DEFAULTS} from '@domain/config/types'
import type {PluginFile, PluginHarnessId, PluginPackage} from '@domain/plugins'
import {PLUGIN_EMITTERS} from '@domain/plugins'
import {fixtureFiles, NATIVE_CLAUDE_DIR, NATIVE_DROID_DIR} from '@e2e/fixtures/plugin-packages'

import {checkPluginFiles} from './check'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const file = (path: string, text: string): PluginFile => ({path, content: encoder.encode(text)})
const textOf = (files: readonly PluginFile[], path: string) => {
  const found = files.find((each) => each.path === path)
  return found && decoder.decode(found.content)
}

/** Droid's install: the manifest folder, agents into `droids/`, and `.mcp.json` to `mcp.json`. Claude Code's moves nothing. */
const INSTALL_RENAMES: Readonly<Record<PluginHarnessId, Array<[RegExp, string]>>> = {
  droid: [
    [/^\.claude-plugin\//, '.factory-plugin/'],
    [/^agents\//, 'droids/'],
    [/^\.mcp\.json$/, 'mcp.json'],
  ],
  'claude-code': [],
  codex: [],
}
const EMITTERS: Readonly<Record<PluginHarnessId, string>> = {droid: 'factory', 'claude-code': 'claude', codex: 'codex'}

const imported = (files: PluginFile[]): PluginPackage => {
  const check = checkPluginFiles(files)
  if (!check.pkg) throw new Error(check.errors.join('\n'))
  return check.pkg
}

/** One hop: deliver `pkg` to `harness` (compile on or off, as sync does), install it there, and import the result. */
function hop(pkg: PluginPackage, harness: PluginHarnessId, compiled: boolean) {
  let delivered = pkg
  let diagnostics: Array<[string, string]> = []
  if (compiled) {
    const result = compile({packages: [pkg], harness, scope: 'project', config: COMPILE_CONFIG_DEFAULTS})
    delivered = result.packages[0].pkg
    diagnostics = result.components.flatMap((row) =>
      row.diagnostics.map((diagnostic): [string, string] => [row.id.split('/').at(-1)!, diagnostic.code]),
    )
  }
  let tree = PLUGIN_EMITTERS[EMITTERS[harness]](delivered)
  if (compiled && delivered !== pkg)
    tree = stampEmitted(tree, pkg.manifest.version, COMPILE_SUPPORT[harness]!.versionSuffix).delivered
  const installed = tree.plugin.map((each) => ({
    ...each,
    path: INSTALL_RENAMES[harness].reduce((path, [from, to]) => path.replace(from, to), each.path),
  }))
  return {tree: tree.plugin, installed, pkg: imported(installed), diagnostics}
}

/**
 * The fixtures' files, without the overrides one harness's install would replace the other harness's file with:
 * native-claude's `droids/` and `mcp.json` exist to win over `agents/` and `.mcp.json` in Droid, so they cannot
 * come back as the Claude Code files.
 */
const source = (dir: string, extra: PluginFile[], skip: RegExp) => [
  ...fixtureFiles(dir).filter((each) => !skip.test(each.path)),
  ...extra,
]
const CLAUDE_AGENT = file(
  'agents/every-tool.md',
  '---\nname: every-tool\ndescription: Uses every tool.\n' +
    'tools: Read, Grep, Glob, Write, MultiEdit, Bash, Bash(git status *), WebSearch, WebFetch, TodoWrite, Agent\n' +
    '---\n\nUse them.\n',
)
const DROID_AGENT = file(
  'droids/every-tool.md',
  '---\nname: every-tool\ndescription: Uses every tool.\n' +
    'tools: [Read, Grep, Glob, LS, Create, Edit, Execute, WebSearch, FetchUrl, TodoWrite, Task, mcp]\n' +
    '---\n\nUse them.\n',
)
/** Skills compile must edit for Droid: one with no name or description, one over Droid's 199-character cap. */
const LONG_DESCRIPTION = `Summarize ${'every open change in the workspace, '.repeat(7)}then stop.`
const EDITED_SKILLS = [
  file('skills/tidy/SKILL.md', '---\nlicense: MIT\n---\n\nTidy the workspace before a commit.\n\nThen commit.\n'),
  file('skills/long/SKILL.md', `---\nname: long\ndescription: ${LONG_DESCRIPTION}\nlicense: MIT\n---\n\nSummarize.\n`),
]
const claudeSource = () => source(NATIVE_CLAUDE_DIR, [CLAUDE_AGENT, ...EDITED_SKILLS], /^(droids\/|mcp\.json$)/)
const droidSource = () => source(NATIVE_DROID_DIR, [DROID_AGENT, ...EDITED_SKILLS], /^agents\//)
/** The frontmatter field each compile-manifest edit code changes. */
const FRONTMATTER_EDITS: Readonly<Record<string, string>> = {
  'name-added': 'name',
  'description-added': 'description',
  'description-minified': 'description',
  'description-shrunk': 'description',
}

/** An agent's `tools`, a list or a comma string (the fixtures' scoped entries hold no comma). */
const frontmatterTools = (text: string | undefined): string[] => {
  const tools = splitFrontmatter(encoder.encode(text ?? '')).data.tools
  return (Array.isArray(tools) ? tools.map(String) : String(tools ?? '').split(',')).map((tool) => tool.trim())
}
const frontmatterData = (text: string) => splitFrontmatter(encoder.encode(text)).data as Record<string, unknown>
const split = (text: string) => {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(text)
  return match ? {frontmatter: match[0], body: text.slice(match[0].length)} : {frontmatter: '', body: text}
}

describe('AC-8 round trip with compile.enabled: false (spec 0006)', () => {
  it('Claude Code → Droid → Claude Code gives the source files byte for byte', () => {
    const files = claudeSource()
    const droid = hop(imported(files), 'droid', false)
    const back = hop(droid.pkg, 'claude-code', false)
    const promised = files.filter((each) =>
      /^(skills\/|commands\/[^/]+\.md$|agents\/[^/]+\.md$|output-styles\/|hooks\/hooks\.json$|\.mcp\.json$)/.test(
        each.path,
      ),
    )
    expect(promised.map((each) => each.path)).toContain('hooks/hooks.json')
    expect(promised.map((each) => each.path)).toContain('.mcp.json')
    for (const each of promised)
      expect([each.path, textOf(back.tree, each.path)]).toEqual([each.path, decoder.decode(each.content)])
  })
})

describe('AC-9 round trips under default compile settings (spec 0006)', () => {
  /** Each source tool the agent loses, with the name it comes back as, or `null` when it is gone. */
  type Losses = Array<[string, string | null]>
  const cases: Array<[string, () => PluginFile[], PluginHarnessId, PluginHarnessId, string, Losses]> = [
    [
      'Claude Code → Droid → Claude Code',
      claudeSource,
      'droid',
      'claude-code',
      'agents/every-tool.md',
      [
        ['MultiEdit', 'Edit'],
        ['Bash(git status *)', null],
        ['Agent', null],
      ],
    ],
    [
      'Droid → Claude Code → Droid',
      droidSource,
      'claude-code',
      'droid',
      'droids/every-tool.md',
      [
        ['LS', null],
        ['Task', null],
        ['mcp', null],
      ],
    ],
  ]
  it.each(cases)(
    '%s keeps skills, edits frontmatter only as the compile manifests report, and loses exactly the listed agent tools',
    (_name, files, first, second, agent, losses) => {
      const input = files()
      const there = hop(imported(input), first, true)
      const back = hop(there.pkg, second, true)
      const backPath = (path: string) =>
        INSTALL_RENAMES[second].reduce((out, [from, to]) => out.replace(from, to), path)
      /** The frontmatter fields the two hops' compile manifests say they edited in `skill`. */
      const reported = (skill: string) =>
        [
          ...new Set(
            [...there.diagnostics, ...back.diagnostics].flatMap(([name, code]) =>
              name === skill && FRONTMATTER_EDITS[code] ? [FRONTMATTER_EDITS[code]] : [],
            ),
          ),
        ].sort()
      const skills: Record<string, Record<string, unknown>> = {}

      for (const each of input.filter((candidate) => candidate.path.startsWith('skills/'))) {
        const original = decoder.decode(each.content)
        const delivered = textOf(back.installed, each.path)!
        if (!each.path.endsWith('/SKILL.md')) expect([each.path, delivered]).toEqual([each.path, original])
        else {
          expect([each.path, split(delivered).body]).toEqual([each.path, split(original).body])
          const [before, now] = [frontmatterData(original), frontmatterData(delivered)]
          const changed = [...new Set([...Object.keys(before), ...Object.keys(now)])]
            .filter((key) => JSON.stringify(before[key]) !== JSON.stringify(now[key]))
            .sort()
          expect([each.path, changed]).toEqual([each.path, reported(each.path.split('/')[1])])
          skills[each.path] = now
        }
      }
      expect(skills['skills/tidy/SKILL.md']).toEqual({
        license: 'MIT',
        name: 'tidy',
        description: 'Tidy the workspace before a commit.',
      })
      const {description, ...rest} = skills['skills/long/SKILL.md']
      expect(rest).toEqual({name: 'long', license: 'MIT'})
      expect([...String(description)].length).toBeLessThanOrEqual(199)
      expect(LONG_DESCRIPTION.startsWith(String(description).replace(/…$/, ''))).toBe(true)

      const before = frontmatterTools(textOf(input, agent))
      const after = frontmatterTools(textOf(back.installed, backPath(agent.replace(/^(agents|droids)\//, 'agents/'))))
      expect(before.filter((tool) => !after.includes(tool))).toEqual(losses.map(([tool]) => tool))
      expect(after.filter((tool) => !before.includes(tool))).toEqual(losses.flatMap(([, as]) => (as ? [as] : [])))
    },
  )
})
