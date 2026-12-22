import {describe, expect, it} from 'bun:test'

import type {CompileConfig} from '../config/types'
import {COMPILE_CONFIG_DEFAULTS} from '../config/types'
import {emitClaude} from '../plugins/emit'
import {emitFactory} from '../plugins/emit/factory'
import type {PluginComponent, PluginHarnessId, PluginPackage} from '../plugins/types'
import {compile} from './compile'
import {contentKey, jaccard} from './dedupe'
import {primaryFile, splitFrontmatter} from './link'
import {DIAGNOSTIC_CODES as D} from './types'

const enc = (text: string) => new TextEncoder().encode(text)
const dec = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

const SKILL = '---\nname: lint\ndescription: Lint the changed files.\n---\n\nRun the linter.\n'

function skill(name: string, text = SKILL, bundled: Record<string, string> = {}): PluginComponent {
  const root = `skills/${name}`
  return {
    kind: 'skill',
    name,
    origin: '',
    root,
    files: [
      {path: `${root}/SKILL.md`, content: enc(text)},
      ...Object.entries(bundled).map(([path, content]) => ({path: `${root}/${path}`, content: enc(content)})),
    ],
  }
}

function single(kind: 'agent' | 'command' | 'rule', name: string, text: string): PluginComponent {
  const path = `${kind}s/${name}.md`
  return {kind, name, origin: '', root: path, files: [{path, content: enc(text)}]}
}

const pkg = (name: string, components: PluginComponent[]): PluginPackage => ({
  manifest: {name, version: '1.0.0', forge: {}},
  layout: 'agent-plugins',
  manifestPath: 'plugin.json',
  files: components.flatMap((entry) => entry.files),
  components: {droid: components, 'claude-code': components, codex: []},
  warnings: [],
})

const run = (packages: PluginPackage[], config: Partial<CompileConfig> = {}, harness: PluginHarnessId = 'droid') =>
  compile({packages, harness, scope: 'project', config: {...COMPILE_CONFIG_DEFAULTS, ...config}})

const row = (result: ReturnType<typeof run>, id: string) => result.components.find((entry) => entry.id === id)!
const codes = (result: ReturnType<typeof run>, id: string) => row(result, id).diagnostics.map((entry) => entry.code)

describe('AC-10 dedupe (spec 0005 §3)', () => {
  it('keeps the first identical skill by priority listed and defers the rest, naming the kept id', () => {
    const packages = [pkg('alpha', [skill('lint')]), pkg('bravo', [skill('lint')]), pkg('charlie', [skill('lint')])]
    const result = run(packages, {priority: ['charlie']})
    expect(row(result, 'charlie/skill/lint')).toMatchObject({status: 'listed', reasons: [], diagnostics: []})
    for (const id of ['alpha/skill/lint', 'bravo/skill/lint']) {
      expect(row(result, id)).toMatchObject({
        status: 'deferred',
        reasons: ['duplicate of `charlie/skill/lint`'],
        diagnostics: [{code: D.DUPLICATE, severity: 'warning', message: 'duplicate of `charlie/skill/lint`'}],
      })
    }
    // Deferred duplicates stay in their plugin, hidden from the model; nothing is renamed.
    const alpha = result.packages[0]
    expect(alpha.changed).toBe(true)
    expect(alpha.pkg.components.droid.map((entry) => entry.name)).toEqual(['lint'])
    const file = primaryFile(alpha.pkg.components.droid[0])!
    expect(splitFrontmatter(file.content).data).toMatchObject({name: 'lint', 'disable-model-invocation': true})
    expect(result.packages[2].changed).toBe(false)
  })

  it('without compile.priority, the plugin name breaks the tie', () => {
    const result = run([pkg('bravo', [skill('lint')]), pkg('alpha', [skill('lint')])])
    expect(row(result, 'alpha/skill/lint').status).toBe('listed')
    expect(row(result, 'bravo/skill/lint').reasons).toEqual(['duplicate of `alpha/skill/lint`'])
  })

  it('a skill with more in-unit dependents stays ahead of a lower plugin name', () => {
    const user = single('command', 'check', '---\ndescription: Check.\nrequires: [bravo:lint]\n---\n\nCheck.\n')
    const result = run([pkg('alpha', [skill('lint')]), pkg('bravo', [skill('lint'), user])])
    expect(row(result, 'bravo/skill/lint').status).toBe('listed')
    expect(row(result, 'alpha/skill/lint').reasons).toEqual(['duplicate of `bravo/skill/lint`'])
  })

  it('compile.keep matches stay listed with a warning, and a kept skill is the one others defer to', () => {
    const packages = [pkg('alpha', [skill('lint')]), pkg('bravo', [skill('lint')]), pkg('charlie', [skill('lint')])]
    const one = run(packages, {keep: ['bravo/skill/lint']})
    expect(row(one, 'bravo/skill/lint')).toMatchObject({status: 'listed', diagnostics: []})
    expect(row(one, 'alpha/skill/lint').reasons).toEqual(['duplicate of `bravo/skill/lint`'])

    const all = run(packages, {keep: ['*/skill/lint']})
    expect(all.components.every((entry) => entry.status === 'listed' && entry.reasons.length === 0)).toBe(true)
    expect(row(all, 'bravo/skill/lint').diagnostics).toEqual([
      {
        code: D.DUPLICATE,
        severity: 'warning',
        message: 'duplicate of `alpha/skill/lint`; stays listed because compile.keep matches it',
      },
    ])
    expect(all.packages.every((entry) => !entry.changed)).toBe(true)
  })

  it('compares every frontmatter key but name, the body and every bundled file', () => {
    const base = skill('lint', SKILL, {'scripts/run.sh': 'eslint .\n'})
    const renamed = skill('lint-all', SKILL.replace('name: lint', 'name: lint-all'), {'scripts/run.sh': 'eslint .\n'})
    const bundled = skill('lint', SKILL, {'scripts/run.sh': 'eslint --fix .\n'})
    const extra = skill('lint', SKILL, {'scripts/run.sh': 'eslint .\n', 'README.md': 'x'})
    const tools = skill('lint', SKILL.replace('name: lint\n', 'name: lint\nallowed-tools: Read\n'), {
      'scripts/run.sh': 'eslint .\n',
    })
    const body = skill('lint', SKILL.replace('Run the linter.', 'Run the linter twice.'), {
      'scripts/run.sh': 'eslint .\n',
    })
    expect(contentKey(renamed)).toBe(contentKey(base))
    for (const other of [bundled, extra, tools, body]) expect(contentKey(other)).not.toBe(contentKey(base))
    // A different kind is never the same component.
    expect(contentKey(single('command', 'lint', SKILL))).not.toBe(contentKey(single('agent', 'lint', SKILL)))

    const result = run([
      pkg('alpha', [base]),
      pkg('bravo', [bundled]),
      pkg('charlie', [tools]),
      pkg('delta', [renamed]),
    ])
    expect(row(result, 'bravo/skill/lint').status).toBe('listed')
    expect(row(result, 'charlie/skill/lint').status).toBe('listed')
    expect(row(result, 'delta/skill/lint-all').reasons).toEqual(['duplicate of `alpha/skill/lint`'])
  })

  it('identical components inside one plugin are not cross-plugin duplicates', () => {
    const result = run([pkg('alpha', [skill('lint'), skill('lint-copy')])])
    expect(result.components.every((entry) => entry.status === 'listed' && !codes(result, entry.id).length)).toBe(true)
  })

  it('emits identical Claude Code rule files once; on Droid both stay, reported', () => {
    const rule = single('rule', 'style', 'Explain why, not what.\n')
    const packages = [pkg('alpha', [rule]), pkg('bravo', [single('rule', 'tone', 'Explain why, not what.\n')])]
    const claude = run(packages, {}, 'claude-code')
    expect(row(claude, 'bravo/rule/tone')).toMatchObject({
      status: 'listed',
      diagnostics: [
        {
          code: D.DUPLICATE,
          severity: 'warning',
          message: 'duplicate of `alpha/rule/style`; its rule file is emitted once',
        },
      ],
    })
    const rules = claude.packages.flatMap((entry) => emitClaude(entry.pkg).claudeRules ?? [])
    expect(rules.map((file) => file.path)).toEqual(['alpha--style.md'])
    expect(claude.packages[1].changed).toBe(true)

    const droid = run(packages)
    expect(codes(droid, 'bravo/rule/tone')).toEqual([D.DUPLICATE])
    expect(droid.packages.every((entry) => !entry.changed)).toBe(true)
    expect(
      droid.packages.map((entry) => emitFactory(entry.pkg).plugin.some((f) => f.path === 'forge/rules.md')),
    ).toEqual([true, true])
  })

  it('reports duplicate agents and commands and still emits them', () => {
    const agent = '---\nname: reviewer\ndescription: Reviews diffs.\n---\n\nReview.\n'
    const command = '---\ndescription: Ship it.\n---\n\nShip.\n'
    const packages = ['alpha', 'bravo'].map((name) =>
      pkg(name, [single('agent', 'reviewer', agent), single('command', 'ship', command)]),
    )
    for (const harness of ['droid', 'claude-code'] as const) {
      const result = run(packages, {}, harness)
      for (const id of ['bravo/agent/reviewer', 'bravo/command/ship']) {
        expect(row(result, id).status).toBe('listed')
        expect(row(result, id).diagnostics[0].message).toEndWith("still emitted, under its own plugin's namespace")
      }
      expect(result.packages.map((entry) => entry.changed)).toEqual([false, false])
      expect(result.packages[1].pkg.components[harness].map((entry) => entry.name)).toEqual(['reviewer', 'ship'])
    }
  })

  it('near-duplicate descriptions only warn, from word-Jaccard 0.5 up', () => {
    const described = (name: string, description: string) =>
      skill(name, `---\nname: ${name}\ndescription: ${description}\n---\n\nBody of ${name}.\n`)
    const packages = [
      pkg('alpha', [described('pytest', 'Run pytest suites and explain failing tests.')]),
      pkg('bravo', [described('pytest-runner', 'Run pytest suites and explain flaky tests.')]),
      pkg('charlie', [described('jest', 'Debug jest snapshots in a React app.')]),
    ]
    const result = run(packages)
    expect(row(result, 'bravo/skill/pytest-runner')).toMatchObject({
      status: 'listed',
      diagnostics: [
        {
          code: D.NEAR_DUPLICATE,
          severity: 'warning',
          message: 'description overlaps `alpha/skill/pytest` (word Jaccard 0.71)',
        },
      ],
    })
    expect(codes(result, 'alpha/skill/pytest')).toEqual([])
    expect(codes(result, 'charlie/skill/jest')).toEqual([])
    expect(result.packages.every((entry) => !entry.changed)).toBe(true)
    expect(dec(primaryFile(result.packages[1].pkg.components.droid[0])!.content)).toContain('name: pytest-runner')

    // Exactly 0.5 warns (2 shared of 4 words); 0.4 does not.
    const edge = run([
      pkg('alpha', [described('fmt-py', 'Format Python code.')]),
      pkg('bravo', [described('py-fmt', 'Format python files.')]),
      pkg('charlie', [described('rs-fmt', 'Format Rust files quickly.')]),
    ])
    expect(row(edge, 'bravo/skill/py-fmt').diagnostics[0].message).toEndWith('(word Jaccard 0.50)')
    expect(codes(edge, 'charlie/skill/rs-fmt')).toEqual([])
  })

  it('compares normalized content, keeps on Claude Code too, and warns on overlapping agents and commands', () => {
    // On Droid a bare skill gains the same name and description as a described twin, so the two are duplicates.
    const bare = run([pkg('alpha', [skill('lint')]), pkg('bravo', [skill('lint', 'Lint the changed files.\n')])])
    expect(row(bare, 'bravo/skill/lint').reasons).toEqual([])
    const described = '---\nname: lint\ndescription: Lint the changed files.\n---\nLint the changed files.\n'
    const filled = run([
      pkg('alpha', [skill('lint', described)]),
      pkg('bravo', [skill('lint', 'Lint the changed files.\n')]),
    ])
    expect(row(filled, 'bravo/skill/lint').reasons).toEqual(['duplicate of `alpha/skill/lint`'])

    const kept = run(
      [pkg('alpha', [skill('lint')]), pkg('bravo', [skill('lint')])],
      {keep: ['*/skill/lint']},
      'claude-code',
    )
    expect(kept.components.map((entry) => entry.status)).toEqual(['listed', 'listed'])
    expect(codes(kept, 'bravo/skill/lint')).toEqual([D.DUPLICATE])

    const overlap = (kind: 'agent' | 'command', description: string, name: string) =>
      single(kind, name, `---\ndescription: ${description}\n---\n\n${name} body.\n`)
    const near = run([
      pkg('alpha', [
        overlap('agent', 'Review pull requests for bugs.', 'rev'),
        overlap('command', 'Ship the release build.', 'ship'),
      ]),
      pkg('bravo', [
        overlap('agent', 'Review pull requests for style.', 'look'),
        overlap('command', 'Ship the release notes.', 'go'),
      ]),
    ])
    expect(codes(near, 'bravo/agent/look')).toEqual([D.NEAR_DUPLICATE])
    expect(codes(near, 'bravo/command/go')).toEqual([D.NEAR_DUPLICATE])
  })

  it('leaves an already hidden duplicate byte-identical, so its plugin is not changed', () => {
    const hidden = SKILL.replace('name: lint\n', 'name: lint\ndisable-model-invocation: true\n')
    const result = run([pkg('alpha', [skill('lint', hidden)]), pkg('bravo', [skill('lint', hidden)])])
    expect(row(result, 'bravo/skill/lint').status).toBe('deferred')
    expect(result.packages.map((entry) => entry.changed)).toEqual([false, false])
  })

  it('a deferred duplicate no longer draws near-duplicate warnings', () => {
    const described = (name: string, description: string) =>
      skill(name, `---\nname: ${name}\ndescription: ${description}\n---\n\nBody.\n`)
    const result = run(
      [
        pkg('alpha', [described('pytest', 'Run pytest suites and explain failing tests.')]),
        pkg('bravo', [described('pytest', 'Run pytest suites and explain failing tests.')]),
        pkg('charlie', [described('pytest-runner', 'Run pytest suites and explain flaky tests.')]),
      ],
      {priority: ['charlie', 'bravo']},
    )
    expect(row(result, 'alpha/skill/pytest').status).toBe('deferred')
    expect(row(result, 'bravo/skill/pytest').diagnostics.map((entry) => entry.message)).toEqual([
      'description overlaps `charlie/skill/pytest-runner` (word Jaccard 0.71)',
    ])
    expect(codes(result, 'alpha/skill/pytest')).toEqual([D.DUPLICATE])
  })

  it('does not depend on the order the config lists the plugins', () => {
    const packages = [
      pkg('alpha', [skill('lint'), single('rule', 'style', 'Why, not what.\n')]),
      pkg('bravo', [skill('lint'), single('rule', 'style', 'Why, not what.\n')]),
      pkg('charlie', [skill('fmt', 'Format the changed files.\n')]),
    ]
    for (const harness of ['droid', 'claude-code'] as const) {
      const forward = run(packages, {}, harness)
      const backward = run([...packages].reverse(), {}, harness)
      expect(backward.components).toEqual(forward.components)
      const trees = (result: ReturnType<typeof run>) =>
        Object.fromEntries(result.packages.map((entry) => [entry.pkg.manifest.name, [entry.changed, entry.pkg]]))
      expect(trees(backward)).toEqual(trees(forward))
    }
  })

  it('leaves a duplicate skill whose frontmatter cannot be edited listed and byte-identical', () => {
    for (const text of ['---\nnull\n---\n\nRun the linter.\n', '---\n[lint]\n---\n\nRun the linter.\n'])
      for (const harness of ['droid', 'claude-code'] as const) {
        const packages = [pkg('alpha', [skill('lint', text)]), pkg('bravo', [skill('lint', text)])]
        const result = run(packages, {}, harness)
        expect(row(result, 'bravo/skill/lint')).toMatchObject({status: 'listed', reasons: []})
        expect(row(result, 'bravo/skill/lint').diagnostics.map((entry) => [entry.code, entry.message])).toEqual([
          [D.FRONTMATTER_INVALID, 'frontmatter is not a plain YAML mapping; left as is'],
          [
            D.DUPLICATE,
            'duplicate of `alpha/skill/lint`; stays listed because its frontmatter cannot be edited to hide it',
          ],
        ])
        expect(result.packages.map((entry) => entry.changed)).toEqual([false, false])
        expect(dec(primaryFile(result.packages[1].pkg.components[harness][0])!.content)).toBe(text)
      }
  })

  it('compares a file that is not valid UTF-8 by its bytes, and never re-encodes it to hide it', () => {
    const latin = (byte: number) => {
      const component = skill('lint')
      const content = new Uint8Array([...enc(SKILL.replace('linter.\n', 'linter caf')), byte, 0x0a])
      return {...component, files: [{...component.files[0], content}]}
    }
    // 0xE9 and 0xE8 both decode to U+FFFD, so only a byte comparison tells them apart.
    expect(contentKey(latin(0xe9))).not.toBe(contentKey(latin(0xe8)))
    const result = run([pkg('alpha', [latin(0xe9)]), pkg('bravo', [latin(0xe9)]), pkg('charlie', [latin(0xe8)])])
    expect(row(result, 'bravo/skill/lint')).toMatchObject({status: 'listed', reasons: []})
    expect(row(result, 'bravo/skill/lint').diagnostics.map((entry) => entry.message)).toEqual([
      'duplicate of `alpha/skill/lint`; stays listed because its frontmatter cannot be edited to hide it',
    ])
    // Same description, different bytes: a near-duplicate, not a duplicate.
    expect(codes(result, 'charlie/skill/lint')).toEqual([D.NEAR_DUPLICATE, D.NEAR_DUPLICATE])
    expect(result.packages.every((entry) => !entry.changed)).toBe(true)
  })

  it('compares frontmatter with a cyclic alias as raw text instead of crashing', () => {
    const cyclic = (description: string) =>
      `---\nname: lint\ndescription: ${description}\nmetadata: &meta {self: *meta}\n---\n\nRun the linter.\n`
    const result = run([
      pkg('alpha', [skill('lint', cyclic('Lint.'))]),
      pkg('bravo', [skill('lint', cyclic('Lint.'))]),
      pkg('charlie', [skill('lint', cyclic('Lint files.'))]),
    ])
    expect(codes(result, 'bravo/skill/lint')).toEqual([D.FRONTMATTER_INVALID, D.DUPLICATE])
    expect(codes(result, 'charlie/skill/lint')).toEqual([D.FRONTMATTER_INVALID])
    expect(result.components.every((entry) => entry.status === 'listed')).toBe(true)
    expect(result.packages.every((entry) => !entry.changed)).toBe(true)
  })

  it('word-Jaccard is the shared words over all words', () => {
    const words = (text: string) => new Set(text.split(' '))
    expect(jaccard(words('a b c'), words('a b d'))).toBe(0.5)
    expect(jaccard(new Set(), new Set())).toBe(0)
  })
})
