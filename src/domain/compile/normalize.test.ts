import {describe, expect, it} from 'bun:test'

import {CRUCIBLE_LOOP_DIR, fixtureFiles} from '@e2e/fixtures/plugin-packages'

import {buildPluginPackage} from '../plugins/package'
import type {PluginComponent, PluginHarnessId} from '../plugins/types'
import {PLUGIN_LAYOUTS} from '../plugins/types'
import {firstBodyLine, setFrontmatter} from './frontmatter'
import {COMPILE_SUPPORT} from './harness-data'
import {primaryFile, splitFrontmatter} from './link'
import {normalize} from './normalize'
import type {UnitComponent} from './types'
import {COMPILE_STATUSES, DIAGNOSTIC_CODES as D} from './types'

const enc = (text: string) => new TextEncoder().encode(text)
const dec = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const DROID = COMPILE_SUPPORT.droid!.normalize
const CLAUDE = COMPILE_SUPPORT['claude-code']!.normalize

function unit(
  kind: 'skill' | 'agent' | 'command',
  name: string,
  text: string,
  origin = '',
  dialect?: PluginHarnessId,
): UnitComponent {
  const path = kind === 'skill' ? `skills/${name}/SKILL.md` : `${kind}s/${name}.md`
  const component: PluginComponent = {
    kind,
    name,
    origin,
    root: kind === 'skill' ? `skills/${name}` : path,
    files: [{path, content: enc(text)}],
    ...(dialect && {dialect}),
  }
  return {id: `p/${kind}/${name}`, plugin: 'p', component, status: 'listed', reasons: [], diagnostics: [], emit: true}
}

const droid = (entry: UnitComponent) => normalize([entry], DROID, 'droid')[0]
const textOf = (entry: UnitComponent) => dec(primaryFile(entry.component)!.content)
const codes = (entry: UnitComponent) => entry.diagnostics.map((diagnostic) => diagnostic.code)

describe('setFrontmatter (targeted edits)', () => {
  it('replaces a key in place, block values included, and appends a new key, leaving every other byte', () => {
    const text = '---\nname: x\ntools:\n  - Bash\n  - Write\n# note\nmodel: sonnet\n---\n\nBody: keep\n'
    expect(setFrontmatter(text, {tools: ['Execute', 'Create'], description: 'Does: things'})).toBe(
      '---\nname: x\ntools: [Execute, Create]\n# note\nmodel: sonnet\ndescription: "Does: things"\n---\n\nBody: keep\n',
    )
  })

  it('fills an empty frontmatter block instead of adding a second one', () => {
    expect(setFrontmatter('---\n---\nBody\n---\n', {name: 'a'})).toBe('---\nname: a\n---\nBody\n---\n')
    expect(splitFrontmatter(enc('---\n---\nBody\n'))).toEqual({data: {}, body: 'Body\n', invalid: false})
  })

  it('replaces a block list across blank lines and a key written with a space before the colon', () => {
    expect(setFrontmatter('---\ntools:\n  - Read\n\n  - Bash\n\nmodel: x\n---\n', {tools: ['Read']})).toBe(
      '---\ntools: [Read]\n\nmodel: x\n---\n',
    )
    expect(setFrontmatter('---\ntools : Bash\n---\n', {tools: ['Execute']})).toBe('---\ntools: [Execute]\n---\n')
    expect(setFrontmatter('---\ntools:\n  - Read\n# c\n  - Bash\nmodel: x\n---\n', {tools: ['Read']})).toBe(
      '---\ntools: [Read]\nmodel: x\n---\n',
    )
  })

  it('keeps a leading byte order mark in front of the block', () => {
    expect(setFrontmatter('\uFEFF---\nname: a\n---\nBody\n', {model: 'inherit'})).toBe(
      '\uFEFF---\nname: a\nmodel: inherit\n---\nBody\n',
    )
    expect(setFrontmatter('\uFEFFBody\n', {name: 'a'})).toBe('\uFEFF---\nname: a\n---\nBody\n')
  })

  it('needs the closing --- to end its line', () => {
    expect(setFrontmatter('---\nname: a\n---x\n', {model: 'inherit'})).toBe(
      '---\nmodel: inherit\n---\n---\nname: a\n---x\n',
    )
    expect(splitFrontmatter(enc('---\nname: a\n---x\n')).data).toEqual({})
  })

  it('adds a frontmatter block to a file without one and keeps CRLF line endings', () => {
    expect(setFrontmatter('Hello\n', {name: 'hello'})).toBe('---\nname: hello\n---\nHello\n')
    expect(setFrontmatter('---\r\nname: a\r\n---\r\nBody\r\n', {model: 'inherit'})).toBe(
      '---\r\nname: a\r\nmodel: inherit\r\n---\r\nBody\r\n',
    )
  })

  it('quotes only values YAML would misread', () => {
    const out = setFrontmatter('', {a: 'plain words', b: 'yes', c: '- dash', d: true})!
    expect(splitFrontmatter(enc(out)).data).toEqual({a: 'plain words', b: 'yes', c: '- dash', d: true})
    expect(out).toContain('a: plain words\n')
  })

  it('finds a quoted key with the YAML parser instead of adding a second one', () => {
    expect(setFrontmatter('---\n"model": sonnet\n\'name\': a\n---\nBody\n', {model: 'inherit', name: 'b'})).toBe(
      '---\nmodel: inherit\nname: b\n---\nBody\n',
    )
  })

  it('edits a flow mapping in place, and a block mapping at its own indent', () => {
    expect(setFrontmatter('---\n{name: a, model: sonnet}\n---\nBody\n', {model: 'inherit', description: 'x, y'})).toBe(
      '---\n{name: a, model: "inherit", description: "x, y"}\n---\nBody\n',
    )
    expect(setFrontmatter('---\n{ }\n---\n', {name: 'a'})).toBe('---\n{ name: "a"}\n---\n')
    expect(setFrontmatter('---\n  name: a\n---\n', {model: 'inherit'})).toBe('---\n  name: a\n  model: inherit\n---\n')
  })

  it('keeps the line endings of every line it does not edit, delimiters included', () => {
    const mixed = '---\r\nname: a\ndescription: A.\nmodel: sonnet\r\n---\nBody\r\n'
    expect(setFrontmatter(mixed, {model: 'inherit'})).toBe(
      '---\r\nname: a\ndescription: A.\nmodel: inherit\r\n---\nBody\r\n',
    )
    expect(setFrontmatter(mixed, {name: 'b', tools: ['Read']})).toBe(
      '---\r\nname: b\ndescription: A.\nmodel: sonnet\r\ntools: [Read]\r\n---\nBody\r\n',
    )
    expect(setFrontmatter('---\ntools:\r\n  - Bash\n  - Read\r\nmodel: x\n---\r\n', {tools: ['Read']})).toBe(
      '---\ntools: [Read]\r\nmodel: x\n---\r\n',
    )
    expect(setFrontmatter('---\nname: a\n---', {model: 'inherit'})).toBe('---\nname: a\nmodel: inherit\n---')
  })

  it('keeps anchors where they are, so aliases elsewhere resolve to the same values', () => {
    const text = '---\n&key description: A.\nmodel: sonnet\nmetadata: {original-key: *key}\n---\nBody\n'
    const out = setFrontmatter(text, {model: 'inherit', name: 'a'})!
    expect(out).toBe('---\n&key description: A.\nmodel: inherit\nmetadata: {original-key: *key}\nname: a\n---\nBody\n')
    expect(splitFrontmatter(enc(out)).data.metadata).toEqual({'original-key': 'description'})
    // A replaced key keeps its own anchor.
    expect(setFrontmatter('---\n&k model: sonnet\nother: *k\n---\n', {model: 'inherit'})).toBe(
      '---\n&k model: inherit\nother: *k\n---\n',
    )
    // Replacing a value another key aliases would change that key, so the edit is refused.
    expect(setFrontmatter('---\nmodel: &m sonnet\nfallback: *m\n---\n', {model: 'inherit'})).toBeNull()
    expect(setFrontmatter('---\n{model: &m sonnet, fallback: *m}\n---\n', {model: 'inherit'})).toBeNull()
  })

  it('refuses frontmatter that is not a plain mapping: an explicit null, a list or a cyclic alias', () => {
    for (const yaml of ['null', '~', '[a, b]', 'metadata: &meta {self: *meta}', 'a: 1\na: 2']) {
      expect(setFrontmatter(`---\n${yaml}\n---\nBody\n`, {name: 'a'})).toBeNull()
      expect(splitFrontmatter(enc(`---\n${yaml}\n---\nBody\n`))).toEqual({data: {}, body: 'Body\n', invalid: true})
    }
    // A block holding only a comment is empty, not null: it can take keys.
    expect(splitFrontmatter(enc('---\n# draft\n---\n')).invalid).toBe(false)
    expect(setFrontmatter('---\n# draft\n---\n', {name: 'a'})).toBe('---\n# draft\nname: a\n---\n')
  })

  it('takes the first non-empty body line', () => {
    expect(firstBodyLine('\n\n  First line.  \nSecond.\n')).toBe('First line.')
    expect(firstBodyLine('\n \n')).toBe('')
  })
})

describe('AC-9 normalize tables (spec 0005 §3)', () => {
  it('leaves frontmatter that is not a YAML mapping alone, on either harness, with one warning', () => {
    const texts = [
      '---\ndescription: Use when: tests fail\n---\nBody line\n',
      '---\nnull\n---\nBody line\n',
      '---\n~\n---\nBody line\n',
      '---\nmetadata: &meta {self: *meta}\n---\nBody line\n',
    ]
    for (const text of texts)
      for (const [table, harness] of [
        [DROID, 'droid'],
        [CLAUDE, 'claude-code'],
      ] as const) {
        const input = unit('skill', 's', text)
        const [out] = normalize([input], table, harness)
        expect(out.component).toBe(input.component)
        expect(out.diagnostics).toEqual([
          {
            code: D.FRONTMATTER_INVALID,
            severity: 'warning',
            message: 'frontmatter is not a plain YAML mapping; left as is',
          },
        ])
      }
  })

  it('maps an agent model without moving an anchor, and leaves the file alone when an edit would change an alias', () => {
    const anchored = '---\n&key description: A.\nmodel: sonnet\nmetadata: {original-key: *key}\n---\nBody\n'
    const out = droid(unit('agent', 'a', anchored))
    expect(textOf(out)).toBe(anchored.replace('model: sonnet', 'model: inherit'))
    expect(codes(out)).toEqual([D.MODEL_MAPPED])

    const input = unit('agent', 'b', '---\ndescription: B.\nmodel: &m sonnet\nfallback: *m\n---\nBody\n')
    const kept = droid(input)
    expect(kept.component).toBe(input.component)
    expect(kept.diagnostics).toEqual([
      {
        code: D.FRONTMATTER_INVALID,
        severity: 'warning',
        message: 'frontmatter cannot be edited without changing other bytes; left as is',
      },
    ])
  })

  it('keeps a present name or description the author wrote, even when it is not a string', () => {
    const text = '---\nname: 123\ndescription: [a, b]\n---\nBody\n'
    const out = droid(unit('skill', 's', text))
    expect(textOf(out)).toBe(text)
    expect(out.diagnostics).toEqual([
      {code: D.DESCRIPTION_MISSING, severity: 'warning', message: 'description is not a string; left as is'},
    ])
  })

  it('Droid fills a skill name from its directory and a description from the first body line', () => {
    const out = droid(unit('skill', 'sql-format', '---\nallowed-tools: Read\ndescription: "  "\n---\n\nFormat SQL.\n'))
    expect(splitFrontmatter(primaryFile(out.component)!.content)).toEqual({
      data: {'allowed-tools': 'Read', description: 'Format SQL.', name: 'sql-format'},
      body: '\nFormat SQL.\n',
      invalid: false,
    })
    expect(codes(out)).toEqual([D.NAME_ADDED, D.DESCRIPTION_ADDED])
  })

  it('warns instead of editing when there is no body line to describe with, and never names agents', () => {
    const input = unit('agent', 'empty', '---\nmodel: inherit\n---\n')
    const out = droid(input)
    expect(out.component).toBe(input.component)
    expect(textOf(out)).not.toContain('name:')
    expect(out.diagnostics).toEqual([{code: D.DESCRIPTION_MISSING, severity: 'warning', message: 'no description'}])
  })

  it('maps model aliases to inherit and leaves full model ids and a missing model alone', () => {
    const aliased = droid(unit('agent', 'a', '---\nname: a\ndescription: A.\nmodel: opus[1m]\n---\nBody\n'))
    expect(splitFrontmatter(primaryFile(aliased.component)!.content).data.model).toBe('inherit')
    expect(codes(aliased)).toEqual([D.MODEL_MAPPED])
    for (const text of [
      '---\nname: a\ndescription: A.\nmodel: claude-opus-4-1\n---\nBody\n',
      '---\nname: a\ndescription: A.\n---\nBody\n',
    ]) {
      const out = droid(unit('agent', 'a', text))
      expect(textOf(out)).toBe(text)
      expect(out.diagnostics).toEqual([])
    }
  })

  it('maps Claude tool names to Droid tools, only ever narrowing', () => {
    const out = droid(
      unit(
        'agent',
        'a',
        '---\nname: a\ndescription: A.\ntools: Read, Write, Bash(git:*), Bash, WebFetch, Agent\n---\n',
      ),
    )
    expect(splitFrontmatter(primaryFile(out.component)!.content).data.tools).toEqual([
      'Read',
      'Create',
      'Execute',
      'FetchUrl',
    ])
    expect(out.diagnostics[0].message).toBe(
      'tools mapped to Read, Create, Execute, FetchUrl; dropped Bash(git:*), Agent (no tool of the same reach)',
    )
  })

  it('keeps a scoped entry with commas whole, so its contents never become tools of their own', () => {
    const scoped = droid(
      unit('agent', 'a', '---\nname: a\ndescription: A.\ntools: Agent(worker, Read, reviewer)\n---\n'),
    )
    expect(scoped).toMatchObject({status: COMPILE_STATUSES.INVALID, emit: false})
    expect(codes(scoped)).toEqual([D.TOOLS_UNMAPPED])
    const mixed = droid(
      unit('agent', 'b', '---\nname: b\ndescription: B.\ntools: Grep, Bash(git add, git commit)\n---\n'),
    )
    expect(splitFrontmatter(primaryFile(mixed.component)!.content).data.tools).toEqual(['Grep'])
    expect(mixed.diagnostics[0].message).toBe(
      'tools mapped to Grep; dropped Bash(git add, git commit) (no tool of the same reach)',
    )
  })

  it('drops delegation tools, which a Droid subagent cannot use, and an agent with nothing else is invalid', () => {
    const mixed = droid(unit('agent', 'a', '---\nname: a\ndescription: A.\ntools: [Read, Agent, Task]\n---\n'))
    expect(splitFrontmatter(primaryFile(mixed.component)!.content).data.tools).toEqual(['Read'])
    expect(mixed.diagnostics[0].message).toBe('tools mapped to Read; dropped Agent, Task (no tool of the same reach)')
    for (const tools of ['[Agent]', 'Task']) {
      const out = droid(unit('agent', 'd', `---\nname: d\ndescription: D.\ntools: ${tools}\n---\n`))
      expect(out).toMatchObject({status: COMPILE_STATUSES.INVALID, emit: false})
      expect(codes(out)).toEqual([D.TOOLS_UNMAPPED])
    }
  })

  it('leaves a file that is not valid UTF-8 byte-identical instead of re-encoding it', () => {
    const bytes = new Uint8Array([...enc('---\nname: a\ndescription: A.\nmodel: sonnet\n---\nCaf'), 0xe9, 0x0a])
    const input: UnitComponent = {
      ...unit('agent', 'a', ''),
      component: {...unit('agent', 'a', '').component, files: [{path: 'agents/a.md', content: bytes}]},
    }
    const out = droid(input)
    expect(out.component).toBe(input.component)
    expect(out.diagnostics.map((entry) => [entry.code, entry.message])).toEqual([
      [D.FRONTMATTER_INVALID, 'frontmatter cannot be edited without changing other bytes; left as is'],
    ])
  })

  it('rewrites a comma string of Droid tools as a list, and leaves a list already in Droid form or a category alone', () => {
    const string = droid(unit('agent', 'a', '---\nname: a\ndescription: A.\ntools: Read, Grep\n---\n'))
    expect(splitFrontmatter(primaryFile(string.component)!.content).data.tools).toEqual(['Read', 'Grep'])
    for (const tools of ['[Read, Grep]', 'read-only']) {
      const text = `---\nname: a\ndescription: A.\ntools: ${tools}\n---\n`
      expect(textOf(droid(unit('agent', 'a', text)))).toBe(text)
    }
  })

  it('marks an agent whose tools map to nothing invalid instead of emitting an empty list', () => {
    for (const tools of ['[NotebookEdit, Bash(npm test)]', '[]']) {
      const out = droid(unit('agent', 'nb', `---\nname: nb\ndescription: N.\ntools: ${tools}\n---\n`))
      expect(out).toMatchObject({status: COMPILE_STATUSES.INVALID, emit: false})
      expect(out.diagnostics).toEqual([expect.objectContaining({code: D.TOOLS_UNMAPPED, severity: 'error'})])
    }
  })

  it('leaves a component from the harness extension folder unmapped, and commands untouched', () => {
    const text = '---\nname: n\ndescription: N.\nmodel: sonnet\ntools: [Execute, mcp__notes__search]\n---\n'
    expect(textOf(droid(unit('agent', 'n', text, 'ai.factory')))).toBe(text)
    const command = '---\nmodel: sonnet\n---\nShip.\n'
    expect(droid(unit('command', 'ship', command))).toEqual(unit('command', 'ship', command))
  })

  it('Claude Code only warns on a missing description and edits nothing', () => {
    const entries = [
      unit('skill', 's', 'No frontmatter.\n'),
      unit('agent', 'a', '---\nname: a\nmodel: sonnet\ntools: Bash(git:*)\n---\nBody\n'),
    ]
    const out = normalize(entries, CLAUDE, 'claude-code')
    out.forEach((entry, index) => {
      expect(entry.component).toBe(entries[index].component)
      expect(entry.status).toBe('listed')
      expect(codes(entry)).toEqual([D.DESCRIPTION_MISSING])
    })
  })
})

describe('AC-17 a component in the target harness format is native (spec 0006 §5)', () => {
  it("delivers crucible-loop's droids byte-identical to Droid, verifier included", () => {
    const files = fixtureFiles(CRUCIBLE_LOOP_DIR)
    const manifest = {name: 'crucible-loop', version: '1.0.0', forge: {}}
    const pkg = buildPluginPackage(manifest, files, PLUGIN_LAYOUTS.DROID)
    const agents = pkg.components.droid.filter((component) => component.kind === 'agent')
    expect(agents.map((component) => component.name)).toContain('verifier')
    for (const component of agents) {
      const input: UnitComponent = {...unit('agent', component.name, ''), component}
      const out = droid(input)
      expect(out.component).toBe(component)
      expect(out.diagnostics).toEqual([])
    }
    const verifier = agents.find((component) => component.name === 'verifier')!
    expect(textOf({...unit('agent', 'verifier', ''), component: verifier})).toContain(
      'tools: ["Read", "Grep", "Glob", "LS", "Execute"]\n',
    )
  })

  it('keeps a Droid-format tools string with Task, which a Claude Code agent would lose', () => {
    const text = '---\nname: d\ndescription: D.\ntools: Read, Execute, Task\n---\nBody\n'
    const out = droid(unit('agent', 'd', text, '', 'droid'))
    expect(textOf(out)).toBe(text)
    expect(out.diagnostics).toEqual([])
    expect(codes(droid(unit('agent', 'd', text)))).toEqual([D.TOOLS_MAPPED])
  })
})

describe('AC-24 deny lists before mapping (spec 0006 §5)', () => {
  const agent = (frontmatter: string) => `---\nname: a\ndescription: A.\n${frontmatter}\n---\nBody\n`
  const cases: Array<[string, string, string]> = [
    [
      'a denied tool',
      'tools: Read, Bash\ndisallowedTools: Bash',
      'tools mapped to Read; removed Bash (disallowedTools)',
    ],
    [
      'a tool denied by a scoped entry',
      'tools: [Read, Bash]\ndisallowedTools: Bash(git push *)',
      'tools mapped to Read; removed Bash (disallowedTools)',
    ],
  ]
  it.each(cases)('removes %s before mapping, never mapping it to Execute', (_name, frontmatter, message) => {
    for (const dialect of [undefined, 'claude-code'] as const) {
      const out = droid(unit('agent', 'a', agent(frontmatter), '', dialect))
      expect(splitFrontmatter(primaryFile(out.component)!.content).data.tools).toEqual(['Read'])
      expect(out.diagnostics).toEqual([{code: D.TOOLS_MAPPED, severity: 'warning', message}])
    }
  })

  it('makes an agent whose every tool is denied invalid, with no emitted file', () => {
    const out = droid(unit('agent', 'a', agent('tools: Bash, Write\ndisallowedTools: [Bash, Write]')))
    expect(out).toMatchObject({status: COMPILE_STATUSES.INVALID, emit: false})
    expect(out.diagnostics).toEqual([
      {
        code: D.TOOLS_UNMAPPED,
        severity: 'error',
        message: 'every listed tool is denied by disallowedTools; an empty tools list would allow every tool',
      },
    ])
  })

  it('makes an agent invalid when its denied tools cannot be removed by a targeted edit', () => {
    const text = agent('tools: &t [Read, Grep]\ndisallowedTools: Read\nmetadata: {originalTools: *t}')
    const out = droid(unit('agent', 'a', text))
    expect(out).toMatchObject({status: COMPILE_STATUSES.INVALID, emit: false})
    expect(out.diagnostics.at(-1)).toEqual({
      code: D.TOOLS_UNMAPPED,
      severity: 'error',
      message:
        'disallowedTools Read cannot be removed from tools without changing other frontmatter bytes; delivered as ' +
        'is, the agent would be granted them',
    })
    const allowed = droid(unit('agent', 'a', agent('tools: &t [Read, Bash]\nmetadata: {originalTools: *t}')))
    expect(allowed).toMatchObject({status: COMPILE_STATUSES.LISTED, emit: true})
    expect(codes(allowed)).toContain(D.FRONTMATTER_INVALID)
  })

  it('warns that a deny list without tools is not enforced, and leaves the file alone', () => {
    const text = agent('disallowedTools: Bash, WebFetch')
    const out = droid(unit('agent', 'a', text))
    expect(textOf(out)).toBe(text)
    expect(out.diagnostics).toEqual([
      {
        code: D.DENY_LIST_IGNORED,
        severity: 'warning',
        message: 'disallowedTools Bash, WebFetch not enforced: Droid has no deny list',
      },
    ])
  })

  it('reaches Claude Code byte-identical in every case', () => {
    for (const frontmatter of [
      'tools: Read, Bash\ndisallowedTools: Bash',
      'tools: Bash\ndisallowedTools: Bash',
      'disallowedTools: Bash',
    ]) {
      const input = unit('agent', 'a', agent(frontmatter))
      const [out] = normalize([input], CLAUDE, 'claude-code')
      expect(out.component).toBe(input.component)
      expect(out.diagnostics).toEqual([])
    }
  })
})
