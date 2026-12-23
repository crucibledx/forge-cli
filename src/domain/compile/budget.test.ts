import {describe, expect, it} from 'bun:test'

import type {CompileConfig, CompileHarnessOverride} from '../config/types'
import {COMPILE_CONFIG_DEFAULTS} from '../config/types'
import type {PluginComponent, PluginHarnessId, PluginPackage} from '../plugins/types'
import {AGENT_DESCRIPTION_FLOOR, shrinkDescription, STORE_REASON} from './budget'
import {compile} from './compile'
import {skillTriggers} from './features'
import type {CompileHarnessData} from './harness-data'
import {COMPILE_SUPPORT, DEFER_STRATEGIES, DROID_SKILLS_DEFAULTS, withOverrides} from './harness-data'
import {primaryFile, splitFrontmatter} from './link'
import {cutAtWord, minifyDescription} from './minify'
import {priorityHint} from './priority'
import {DIAGNOSTIC_CODES as D} from './types'

const enc = (text: string) => new TextEncoder().encode(text)
const dec = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const len = (text: string) => [...text].length

function skill(name: string, frontmatter: string, body = 'Body.\n'): PluginComponent {
  const root = `skills/${name}`
  return {
    kind: 'skill',
    name,
    origin: '',
    root,
    files: [{path: `${root}/SKILL.md`, content: enc(`---\n${frontmatter}\n---\n\n${body}`)}],
  }
}
const describedSkill = (name: string, description: string, extra = '') =>
  skill(name, `name: ${name}\ndescription: ${description}${extra}`)
function single(kind: 'agent' | 'command', name: string, frontmatter: string): PluginComponent {
  const path = `${kind}s/${name}.md`
  return {kind, name, origin: '', root: path, files: [{path, content: enc(`---\n${frontmatter}\n---\n\nBody.\n`)}]}
}

const pkg = (name: string, components: PluginComponent[]): PluginPackage => ({
  manifest: {name, version: '1.0.0', forge: {}},
  layout: 'agent-plugins',
  manifestPath: 'plugin.json',
  files: components.flatMap((entry) => entry.files),
  components: {droid: components, 'claude-code': components, codex: []},
  warnings: [],
})

const run = (
  packages: PluginPackage[],
  config: Partial<CompileConfig> = {},
  harness: PluginHarnessId = 'droid',
  harnessData?: CompileHarnessData,
) => compile({packages, harness, scope: 'project', config: {...COMPILE_CONFIG_DEFAULTS, ...config}, harnessData})
type Result = ReturnType<typeof run>

const row = (result: Result, id: string) => result.components.find((entry) => entry.id === id)!
const codes = (result: Result, id: string) => row(result, id).diagnostics.map((entry) => entry.code)
const emitted = (result: Result, plugin: string, harness: PluginHarnessId = 'droid') =>
  result.packages.find((entry) => entry.pkg.manifest.name === plugin)!.pkg.components[harness]
const frontmatter = (component: PluginComponent) => splitFrontmatter(primaryFile(component)!.content).data
const store = (harness: PluginHarnessId): CompileHarnessData => ({
  ...COMPILE_SUPPORT[harness]!,
  strategy: DEFER_STRATEGIES.STORE,
})
const budgetOf = (harness: PluginHarnessId, override: CompileHarnessOverride) => ({harnesses: {[harness]: override}})

describe('AC-11 over-cap descriptions by default (spec 0005 §3, §4)', () => {
  const over = `Format SQL files. ${'Handles dialects. '.repeat(20)}Use when a query is hard to read.`

  it('delivers every over-cap description byte for byte with one description-over-cap warning', () => {
    const packages = [
      pkg('p', [
        describedSkill('sql', over),
        single('agent', 'rev', `name: rev\ndescription: Review code. ${'Checks style and naming. '.repeat(30)}`),
        single('command', 'go', `description: ${'Go on. '.repeat(300)}`),
      ]),
    ]
    for (const harness of ['droid', 'claude-code'] as const) {
      const result = run(packages, {}, harness)
      expect(result.packages[0].changed).toBe(false)
      for (const id of result.components.map((entry) => entry.id))
        expect(codes(result, id).filter((code) => code === D.DESCRIPTION_MINIFIED)).toEqual([])
    }
    const droid = run(packages)
    expect(codes(droid, 'p/skill/sql')).toEqual([D.DESCRIPTION_OVER_CAP])
    expect(row(droid, 'p/skill/sql').diagnostics[0]).toEqual({
      code: D.DESCRIPTION_OVER_CAP,
      severity: 'warning',
      message:
        `description is ${len(over)} characters, over the 200-character cap (Droid shows its first 199 characters ` +
        'and `…`); delivered unchanged, set compile.minify: true to shorten it',
    })
    expect(codes(droid, 'p/agent/rev')).toEqual([D.DESCRIPTION_OVER_CAP])
    const claude = run(packages, {}, 'claude-code')
    expect(codes(claude, 'p/command/go')).toEqual([D.DESCRIPTION_OVER_CAP])
    expect(row(claude, 'p/command/go').diagnostics[0].message).toContain(
      'over the 1,536-character cap (Claude Code cuts the combined text to its first 1,536 characters)',
    )
    expect(codes(claude, 'p/skill/sql')).toEqual([])
  })

  it('counts a Droid skill description as Droid does: whitespace runs collapsed, trimmed, in code points, cap 200', () => {
    const quoted = (text: string) => JSON.stringify(text)
    const packages = [
      pkg('p', [
        describedSkill('exact', 'x'.repeat(200)),
        describedSkill('over', 'x'.repeat(201)),
        describedSkill('wide', 'é'.repeat(200)),
        // 300 raw characters, 200 once trimmed and with its whitespace run as one space.
        describedSkill('spaced', quoted(`  ${'x'.repeat(100)}${' '.repeat(97)}${'x'.repeat(99)}\t `)),
      ]),
    ]
    const result = run(packages)
    expect(codes(result, 'p/skill/exact')).toEqual([])
    expect(codes(result, 'p/skill/wide')).toEqual([])
    expect(codes(result, 'p/skill/spaced')).toEqual([])
    expect(codes(result, 'p/skill/over')).toEqual([D.DESCRIPTION_OVER_CAP])
    expect(row(result, 'p/skill/over').diagnostics[0].message).toStartWith('description is 201 characters')
    // Whitespace is collapsed only for Droid skills: Claude Code counts it all.
    const claude = run(packages, budgetOf('claude-code', {skill_description: 200}), 'claude-code')
    expect(codes(claude, 'p/skill/spaced')).toEqual([D.DESCRIPTION_OVER_CAP])
    // minify keeps the same count, so a description Droid shows whole is never shortened.
    const minified = run(packages, {minify: true})
    expect(codes(minified, 'p/skill/exact')).toEqual([])
    expect(codes(minified, 'p/skill/spaced')).toEqual([])
    expect(codes(minified, 'p/skill/over')).toEqual([D.DESCRIPTION_MINIFIED])
  })
})

describe('AC-11 minify with compile.minify: true (spec 0005 §3)', () => {
  it('keeps the first sentence plus the first "Use when" sentence, within the cap', () => {
    const long = `Format SQL files. ${'It handles many dialects and options. '.repeat(8)}Use when a query is hard to read. Also more.`
    expect(minifyDescription(long, undefined, 200)).toEqual({
      description: 'Format SQL files. Use when a query is hard to read.',
      whenToUse: undefined,
    })
    expect(minifyDescription('Short. Use when needed.', undefined, 200)).toBeNull()
  })

  it('cuts at a word boundary with an ellipsis when the kept sentences are still over the cap', () => {
    const result = minifyDescription(`${'word '.repeat(60)}end.`, undefined, 50)!
    expect(len(result.description)).toBeLessThanOrEqual(50)
    expect(result.description).toMatch(/^(word )+word…$/)
    expect(cutAtWord('abcdefghij', 5)).toBe('abcd…')
    expect(cutAtWord('fits', 5)).toBe('fits')
  })

  it('on Claude Code, counts when_to_use against the cap and keeps its trigger sentence', () => {
    const description = `Write release notes. ${'Groups changes by area and calls out breaking changes. '.repeat(20)}`
    const whenToUse = `Use when a release is cut. ${'Or when asked for a changelog. '.repeat(20)}`
    const result = minifyDescription(description, whenToUse, 1_536)!
    expect(result).toEqual({description: 'Write release notes.', whenToUse: 'Use when a release is cut.'})
    // Under the cap counted together: untouched.
    expect(minifyDescription('Short.', 'Use when short.', 1_536)).toBeNull()
  })

  it('edits only the description key, leaves under-cap text and every body byte-identical, and reports it', () => {
    const long = `Format SQL files. ${'Handles dialects. '.repeat(20)}Use when a query is hard to read.`
    const packages = [pkg('p', [describedSkill('sql', long), describedSkill('short', 'Short.')])]
    const result = run(packages, {minify: true})
    const [sql, short] = emitted(result, 'p')
    expect(frontmatter(sql).description).toBe('Format SQL files. Use when a query is hard to read.')
    expect(splitFrontmatter(primaryFile(sql)!.content).body).toBe(
      splitFrontmatter(primaryFile(packages[0].components.droid[0])!.content).body,
    )
    expect(short).toBe(packages[0].components.droid[1])
    expect(codes(result, 'p/skill/sql')).toEqual([D.DESCRIPTION_MINIFIED])
    // The skill fits Claude Code's larger cap, so nothing changes there.
    expect(run(packages, {minify: true}, 'claude-code').packages[0].changed).toBe(false)
  })

  it('minifies an agent against the agent cap, and a Claude Code command against the skills cap', () => {
    const long = `Review code. ${'Checks style and naming. '.repeat(30)}`
    const packages = [
      pkg('p', [
        single('agent', 'rev', `name: rev\ndescription: ${long}`),
        single('command', 'go', `description: ${'Go on. '.repeat(300)}`),
      ]),
    ]
    const droid = run(packages, {minify: true})
    expect(frontmatter(emitted(droid, 'p')[0]).description).toBe('Review code.')
    expect(codes(droid, 'p/command/go')).toEqual([])
    const claude = run(packages, {minify: true}, 'claude-code')
    expect(codes(claude, 'p/command/go')).toEqual([D.DESCRIPTION_MINIFIED])
    expect(codes(claude, 'p/agent/rev')).toEqual([])
  })
})

describe('AC-11 compile.harnesses overrides (spec 0005 §2)', () => {
  it('changes caps and budgets, and `off` turns a budget off', () => {
    const droid = COMPILE_SUPPORT.droid!
    expect(withOverrides(droid, undefined)).toBe(droid)
    expect(
      withOverrides(droid, {skills: 'off', skill_description: 80, agents: 100, agent_description: 150}).listings,
    ).toEqual({
      skills: {budget: null, descriptionCap: 80},
      agents: {budget: 100, descriptionCap: 150},
    })
    expect(droid.listings.skills.budget).toBe(DROID_SKILLS_DEFAULTS.budget)
    expect(droid.strategy).toBe(DROID_SKILLS_DEFAULTS.strategy)
  })

  it('a lower description cap warns or minifies more; a number turns the Claude Code skills budget on', () => {
    const packages = [
      pkg('p', [
        describedSkill('a', 'First sentence here. Second sentence here.'),
        describedSkill('b', 'Another skill entirely.'),
      ]),
    ]
    expect(codes(run(packages, budgetOf('droid', {skill_description: 25})), 'p/skill/a')).toEqual([
      D.DESCRIPTION_OVER_CAP,
    ])
    expect(codes(run(packages, {...budgetOf('droid', {skill_description: 25}), minify: true}), 'p/skill/a')).toEqual([
      D.DESCRIPTION_MINIFIED,
    ])
    expect(run(packages, {}, 'claude-code').budget.skills.limit).toBeNull()
    // Claude Code entry: plugin:name + 4 + description. `p:a` costs 3 + 4 + 42 = 49, `p:b` 3 + 4 + 23 = 30.
    const on = run(packages, budgetOf('claude-code', {skills: 60}), 'claude-code')
    expect(on.budget.skills).toEqual({used: 49, limit: 60, measuredCap: null})
    expect(row(on, 'p/skill/b').status).toBe('deferred')
  })
})

/** A deterministic PRNG, so a failing case reproduces. */
function random(seed: number) {
  let state = seed
  return () => {
    state = (state * 1_103_515_245 + 12_345) % 2 ** 31
    return state / 2 ** 31
  }
}

interface Generated {
  packages: PluginPackage[]
  config: Partial<CompileConfig>
  limit: number | null
  /** Each skill's id, cost and dependents, as the test computes them from what it generated. */
  skills: Array<{id: string; plugin: string; name: string; cost: number; dependents: number}>
}

function generate(seed: number): Generated {
  const next = random(seed)
  const pick = (count: number) => Math.floor(next() * count)
  const plugins = Array.from({length: 2 + pick(4)}, (_, index) => `p${String.fromCharCode(97 + pick(26))}${index}`)
  const skills: Generated['skills'] = []
  const specs = plugins.map((plugin) =>
    Array.from({length: 1 + pick(8)}, (_, index) => {
      const name = `s${String.fromCharCode(97 + pick(26))}${index}`
      // Unique, under Droid's 200 cap, so minify and dedupe leave the costs alone.
      const description = `Skill ${plugin} ${name} ${'x'.repeat(pick(150))}`.trim()
      skills.push({id: `${plugin}/skill/${name}`, plugin, name, cost: len(name) + 3 + len(description), dependents: 0})
      return {name, description}
    }),
  )
  const packages = plugins.map((plugin, index) =>
    pkg(
      plugin,
      specs[index].map(({name, description}) => {
        // Some skills require another skill in the unit, so dependents counts vary.
        const target = next() < 0.3 ? skills[pick(skills.length)] : undefined
        if (target && target.name !== name) target.dependents++
        const requires = target && target.name !== name ? `\nrequires: [${target.plugin}:${target.name}]` : ''
        return describedSkill(name, description, requires)
      }),
    ),
  )
  const total = skills.reduce((sum, entry) => sum + entry.cost, 0)
  const limit = next() < 0.15 ? null : Math.floor(total * (0.2 + next() * 0.7))
  const config: Partial<CompileConfig> = {
    priority: next() < 0.5 ? [plugins[pick(plugins.length)]] : [],
    keep: next() < 0.4 ? [skills[pick(skills.length)].id] : [],
    ...budgetOf('droid', {skills: limit ?? 'off'}),
  }
  return {packages, config, limit, skills}
}

/** First-fit over the §2 order, computed from the generated data only. */
function expectedListed({config, limit, skills}: Generated): Set<string> {
  const priority = config.priority ?? []
  const keep = new Set(config.keep ?? [])
  const rank = (plugin: string) => (priority.includes(plugin) ? priority.indexOf(plugin) : priority.length)
  const cmp = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
  const ordered = [...skills].sort(
    (a, b) =>
      Number(keep.has(b.id)) - Number(keep.has(a.id)) ||
      rank(a.plugin) - rank(b.plugin) ||
      b.dependents - a.dependents ||
      cmp(a.plugin, b.plugin) ||
      cmp(a.name, b.name),
  )
  if (limit === null) return new Set(skills.map((entry) => entry.id))
  const listed = new Set<string>()
  let used = 0
  for (const entry of ordered)
    if (keep.has(entry.id) || used + entry.cost <= limit) {
      listed.add(entry.id)
      used += entry.cost
    }
  return listed
}

describe('AC-12 budget pass over generated corpora (spec 0005 §3)', () => {
  for (const strategy of [DEFER_STRATEGIES.FLAG, DEFER_STRATEGIES.STORE])
    it(`lists first-fit in priority order within the budget (${strategy})`, () => {
      for (let seed = 1; seed <= 150; seed++) {
        const generated = generate(seed)
        const data = strategy === DEFER_STRATEGIES.STORE ? store('droid') : undefined
        const result = run(generated.packages, generated.config, 'droid', data)
        const listed = result.components.filter((entry) => entry.status === 'listed').map((entry) => entry.id)
        const expected = expectedListed(generated)
        expect({seed, listed: new Set(listed)}).toEqual({seed, listed: expected})
        const cost = (id: string) => generated.skills.find((entry) => entry.id === id)!.cost
        const used = listed.reduce((sum, id) => sum + cost(id), 0)
        expect(result.budget.skills.used).toBe(used)
        const keepCost = (generated.config.keep ?? []).reduce((sum, id) => sum + cost(id), 0)
        if (generated.limit === null) expect(listed).toHaveLength(generated.skills.length)
        else {
          expect(used).toBeLessThanOrEqual(Math.max(generated.limit, keepCost))
          expect(result.diagnostics.some((entry) => entry.code === D.KEEP_OVER_BUDGET)).toBe(keepCost > generated.limit)
        }
        // Nothing is lost: every skill is in its plugin (flag) or in the store (store).
        for (const entry of generated.skills) {
          const inPlugin = emitted(result, entry.plugin).some((component) => component.name === entry.name)
          const stored = result.stored.some((component) => component.id === entry.id)
          const deferred = row(result, entry.id).status === 'deferred'
          if (strategy === DEFER_STRATEGIES.FLAG) expect(inPlugin && !stored).toBe(true)
          else expect([inPlugin, stored]).toEqual([!deferred, deferred])
        }
      }
    })

  it('defers nothing for budget when the listing has no budget', () => {
    const packages = [
      pkg(
        'p',
        Array.from({length: 40}, (_, index) => describedSkill(`s${index}`, 'x'.repeat(190))),
      ),
    ]
    const result = run(packages, {}, 'claude-code')
    expect(result.components.every((entry) => entry.status === 'listed')).toBe(true)
    expect(result.budget.skills.limit).toBeNull()
  })

  it('lets a later, smaller entry fit after a larger one is deferred, and gives the reason', () => {
    const packages = [
      pkg('p', [
        describedSkill('a', 'x'.repeat(10)),
        describedSkill('b', 'x'.repeat(50)),
        describedSkill('c', 'x'.repeat(5)),
      ]),
    ]
    // Costs: a 14, b 54, c 9.
    const result = run(packages, budgetOf('droid', {skills: 30}))
    expect(result.components.map((entry) => [entry.id, entry.status, entry.cost])).toEqual([
      ['p/skill/a', 'listed', 14],
      ['p/skill/b', 'deferred', 54],
      ['p/skill/c', 'listed', 9],
    ])
    expect(row(result, 'p/skill/b').reasons).toEqual([
      'over budget: costs 54 characters, 16 of the 30-character skills budget left',
    ])
    expect(result.budget.skills).toEqual({used: 23, limit: 30, measuredCap: 15_000})
  })

  it('reserves the cost of a skill that cannot be hidden before filling the rest', () => {
    // Setting the flag would change `x-flag`, which aliases it: the skill stays listed whatever its order.
    const stuck = describedSkill('a', 'x'.repeat(60), '\ndisable-model-invocation: &f false\nx-flag: *f')
    const packages = [pkg('p', [stuck, describedSkill('b', 'x'.repeat(10))])]
    // Costs: a 64, b 14; a sorts first, so a first fit that ignored it would admit b too.
    const result = run(packages, budgetOf('droid', {skills: 30}))
    expect(row(result, 'p/skill/a')).toMatchObject({status: 'listed', cost: 64})
    expect(codes(result, 'p/skill/a')).toEqual([D.FRONTMATTER_INVALID])
    expect(emitted(result, 'p')[0]).toBe(stuck)
    expect(row(result, 'p/skill/b').status).toBe('deferred')
    expect(result.budget.skills.used).toBe(64)
    expect(result.diagnostics).toEqual([
      expect.objectContaining({code: D.BUDGET_OVERFLOW, message: expect.stringContaining('over its 30 budget by 34')}),
    ])
    // With room for both, nothing is deferred and nothing warns.
    const roomy = run(packages, budgetOf('droid', {skills: 100}))
    expect(roomy.components.every((entry) => entry.status === 'listed' && !entry.diagnostics.length)).toBe(true)
  })
  it('does not count a skill its author already hid, and leaves it alone', () => {
    const hidden = describedSkill('h', 'x'.repeat(50), '\ndisable-model-invocation: true')
    const packages = [pkg('p', [hidden, describedSkill('a', 'x'.repeat(10))])]
    const result = run(packages, budgetOf('droid', {skills: 20}))
    expect(row(result, 'p/skill/h')).toMatchObject({status: 'listed', cost: 54})
    expect(result.budget.skills.used).toBe(14)
    expect(result.packages[0].changed).toBe(false)
  })
})

describe('AC-13 deferral strategies (spec 0005 §5)', () => {
  const packages = () => [
    pkg('p', [
      describedSkill('a', 'x'.repeat(10)),
      describedSkill('big', 'x'.repeat(60)),
      describedSkill('d', 'Deferred by config.'),
    ]),
  ]
  const config = {...budgetOf('droid', {skills: 30}), defer: ['p/skill/d']}

  it('flag: over-budget and defer-matched skills stay in their plugin with disable-model-invocation: true', () => {
    const source = packages()
    const result = run(source, config)
    const [a, big, d] = emitted(result, 'p')
    expect(a).toBe(source[0].components.droid[0])
    for (const [component, original] of [
      [big, source[0].components.droid[1]],
      [d, source[0].components.droid[2]],
    ] as const)
      expect(dec(primaryFile(component)!.content)).toBe(
        dec(primaryFile(original)!.content).replace('\n---\n', '\ndisable-model-invocation: true\n---\n'),
      )
    expect(row(result, 'p/skill/d').reasons).toEqual(['matches compile.defer `p/skill/d`'])
    expect(result.stored).toEqual([])
    // Claude Code always uses flag.
    expect(COMPILE_SUPPORT['claude-code']!.strategy).toBe(DEFER_STRATEGIES.FLAG)
  })

  it('store: they leave their plugin for the guardian store, with reason `store`', () => {
    const source = packages()
    const result = run(source, config, 'droid', store('droid'))
    expect(emitted(result, 'p').map((component) => component.name)).toEqual(['a'])
    expect(result.stored.map((entry) => [entry.id, entry.component])).toEqual([
      ['p/skill/big', source[0].components.droid[1]],
      ['p/skill/d', source[0].components.droid[2]],
    ])
    expect(row(result, 'p/skill/big').reasons.at(-1)).toBe(STORE_REASON)
    expect(row(result, 'p/skill/d').reasons).toEqual(['matches compile.defer `p/skill/d`', STORE_REASON])
  })

  it('no shipped harness defers with `store` until the guardian package installs a store', () => {
    // A `store` skill leaves its plugin; only the guardian package (spec 0005 §5) gives it an installed home.
    for (const data of Object.values(COMPILE_SUPPORT)) expect(data!.strategy).toBe(DEFER_STRATEGIES.FLAG)
  })
  it('store: a Claude Code command over budget is hidden in place, since the store holds skills', () => {
    const packages = [pkg('p', [single('command', 'go', `description: ${'x'.repeat(40)}`)])]
    const result = run(packages, budgetOf('claude-code', {skills: 10}), 'claude-code', store('claude-code'))
    expect(row(result, 'p/command/go').status).toBe('deferred')
    expect(frontmatter(emitted(result, 'p', 'claude-code')[0])['disable-model-invocation']).toBe(true)
    expect(result.stored).toEqual([])
  })
})

describe('AC-14 agent budget (spec 0005 §3)', () => {
  const agents = (count: number, length: number) =>
    Array.from({length: count}, (_, index) =>
      single('agent', `a${index}`, `name: a${index}\ndescription: ${'word '.repeat(length / 5).trim()}`),
    )

  it('by default leaves every agent description byte for byte and warns with the overflow', () => {
    // Ten agents: 2 + 25 + 399 = 426 each, 4,260 in all.
    const packages = [pkg('p', agents(10, 400))]
    const result = run(packages, budgetOf('droid', {agents: 2_500}))
    expect(result.packages[0].changed).toBe(false)
    expect(result.components.every((entry) => entry.diagnostics.length === 0 && entry.status === 'listed')).toBe(true)
    expect(result.budget.agents.used).toBe(4_260)
    expect(result.diagnostics).toEqual([
      {
        code: D.BUDGET_OVERFLOW,
        severity: 'warning',
        message:
          'the droids listing needs 4,260 characters, over its 2,500 budget by 1,760; descriptions are delivered ' +
          'unchanged, set compile.minify: true to shrink them',
      },
    ])
    expect(run(packages, budgetOf('droid', {agents: 4_260})).diagnostics).toEqual([])
  })

  it('with compile.minify: true shrinks descriptions evenly to fit, never below the floor, and removes no agent', () => {
    // Ten agents: 2 + 25 + 399 = 426 each, 4,260 in all.
    const packages = [pkg('p', [...agents(10, 400), single('agent', 'short', 'name: short\ndescription: Brief.')])]
    const result = run(packages, {...budgetOf('droid', {agents: 2_500}), minify: true})
    const descriptions = emitted(result, 'p').map((component) => frontmatter(component).description as string)
    expect(descriptions).toHaveLength(11)
    expect(descriptions.at(-1)).toBe('Brief.')
    const lengths = descriptions.slice(0, 10).map(len)
    expect(new Set(lengths).size).toBe(1)
    expect(lengths[0]).toBeGreaterThanOrEqual(AGENT_DESCRIPTION_FLOOR)
    expect(result.budget.agents.used).toBeLessThanOrEqual(2_500)
    expect(codes(result, 'p/agent/a0')).toEqual([D.DESCRIPTION_SHRUNK])
    expect(result.diagnostics).toEqual([])
    expect(result.components.every((entry) => entry.status === 'listed')).toBe(true)
  })

  it('stops at the floor and warns with the overflow', () => {
    const packages = [pkg('p', agents(10, 400))]
    const result = run(packages, {...budgetOf('droid', {agents: 500}), minify: true})
    for (const component of emitted(result, 'p'))
      expect(len(frontmatter(component).description as string)).toBe(AGENT_DESCRIPTION_FLOOR)
    expect(result.diagnostics).toEqual([
      expect.objectContaining({code: D.BUDGET_OVERFLOW, message: expect.stringContaining('over its 500 budget')}),
    ])
    expect(emitted(result, 'p')).toHaveLength(10)
  })

  it('never cuts below the floor, even when the last word boundary is further back', () => {
    // A word cut at 120 would leave 110 characters plus the ellipsis.
    const description = `${'a'.repeat(110)} ${'b'.repeat(20)}`
    expect(len(shrinkDescription(description, AGENT_DESCRIPTION_FLOOR))).toBe(AGENT_DESCRIPTION_FLOOR)
    expect(shrinkDescription(`${'word '.repeat(40)}end`, 150)).toMatch(/^(word )+word…$/)
    expect(shrinkDescription('short', 150)).toBe('short')
    const result = run([pkg('p', [single('agent', 'a', `name: a\ndescription: ${description}`)])], {
      ...budgetOf('droid', {agents: 100}),
      minify: true,
    })
    const shrunk = frontmatter(emitted(result, 'p')[0]).description as string
    expect(len(shrunk)).toBe(AGENT_DESCRIPTION_FLOOR)
    expect(result.diagnostics.map((entry) => entry.code)).toEqual([D.BUDGET_OVERFLOW])
  })

  it('counts a description it cannot edit at full length and reports the real overflow', () => {
    // `summary` aliases the description, so cutting it would change another key: name 1 + 25 + 200 = 226.
    const agent = single('agent', 'a', `name: a\ndescription: &d ${'x'.repeat(200)}\nsummary: *d`)
    const result = run([pkg('p', [agent])], {...budgetOf('droid', {agents: 150}), minify: true})
    expect(emitted(result, 'p')[0]).toBe(agent)
    expect(codes(result, 'p/agent/a')).toEqual([D.FRONTMATTER_INVALID])
    expect(result.budget.agents.used).toBe(226)
    expect(result.diagnostics).toEqual([
      expect.objectContaining({code: D.BUDGET_OVERFLOW, message: expect.stringContaining('needs 226 characters')}),
    ])
    expect(result.diagnostics[0].message).toContain('over its 150 budget by 76')
  })
  it('leaves agents alone under budget', () => {
    expect(run([pkg('p', agents(3, 100))]).packages[0].changed).toBe(false)
  })
})

describe('AC-15 triggers, keep and defer, reduced features, priority hint (spec 0005 §2–§3)', () => {
  it('reads a string metadata.triggers and warns on any other value, never touching the description', () => {
    expect(skillTriggers({metadata: {triggers: 'pytest failure, flaky test, ,conftest'}})).toEqual({
      triggers: ['pytest failure', 'flaky test', 'conftest'],
      invalid: false,
    })
    expect(skillTriggers({metadata: {triggers: ['a']}})).toEqual({triggers: [], invalid: true})
    expect(skillTriggers({metadata: 'x'})).toEqual({triggers: [], invalid: false})
    const long = `Run pytest. ${'Handles fixtures. '.repeat(20)}`
    const packages = [
      pkg('p', [
        skill('good', `name: good\ndescription: ${long}\nmetadata:\n  triggers: pytest failure, flaky test`),
        skill('bad', 'name: bad\ndescription: Bad.\nmetadata:\n  triggers: [a, b]'),
      ]),
    ]
    const result = run(packages, {minify: true})
    expect(codes(result, 'p/skill/bad')).toEqual([D.TRIGGERS_INVALID])
    expect(frontmatter(emitted(result, 'p')[0]).description).toBe('Run pytest.')
  })

  it('globs keep and defer over whole ids; keep wins over defer with a warning; unmatched entries warn', () => {
    const packages = [
      pkg('big', [
        describedSkill('a', 'A.'),
        describedSkill('b', 'B.'),
        single('agent', 'r', 'name: r\ndescription: R.'),
      ]),
    ]
    const result = run(packages, {
      defer: ['big/**', 'big/*', 'nothing/**'],
      keep: ['big/skill/a', 'skill/a'],
      priority: ['ghost'],
    })
    expect(row(result, 'big/skill/a')).toMatchObject({status: 'listed'})
    expect(codes(result, 'big/skill/a')).toEqual([D.KEEP_OVER_DEFER])
    expect(row(result, 'big/skill/b')).toMatchObject({status: 'deferred', reasons: ['matches compile.defer `big/**`']})
    expect(row(result, 'big/agent/r')).toMatchObject({status: 'listed'})
    expect(codes(result, 'big/agent/r')).toEqual([D.DEFER_IGNORED])
    // `big/*` cannot cross a `/`, so it matches no whole id.
    expect(result.diagnostics.map((entry) => entry.message)).toEqual([
      'compile.keep entry `skill/a` matches nothing in this unit',
      'compile.defer entry `big/*` matches nothing in this unit',
      'compile.defer entry `nothing/**` matches nothing in this unit',
      'compile.priority entry `ghost` matches nothing in this unit',
    ])
  })

  it('warns, per deferred skill, about each skill feature the guardian cannot carry', () => {
    const rich = skill(
      'rich',
      'name: rich\ndescription: Rich.\nallowed-tools: Read\ncontext: fork',
      'Use $ARGUMENTS in ${CLAUDE_SKILL_DIR} with !`git status`.\n',
    )
    const packages = [pkg('p', [rich, describedSkill('plain', 'Plain.')])]
    const result = run(packages, {defer: ['p/**']})
    expect(row(result, 'p/skill/rich').diagnostics).toEqual([
      {
        code: D.REDUCED_FEATURES,
        severity: 'warning',
        message:
          'read through the guardian, this skill loses allowed-tools, context: fork, $ARGUMENTS, ${CLAUDE_SKILL_DIR}, ! injection',
      },
    ])
    expect(codes(result, 'p/skill/plain')).toEqual([])
    // Listed, the skill keeps every feature: no warning.
    expect(codes(run(packages), 'p/skill/rich')).toEqual([])
  })

  it('names the plugins that lost the most listing slots when priority is empty', () => {
    const packages = [
      pkg('alpha', [describedSkill('a', 'x'.repeat(20))]),
      pkg('bravo', [describedSkill('b1', 'x'.repeat(30)), describedSkill('b2', 'x'.repeat(30))]),
      pkg('charlie', [describedSkill('c', 'x'.repeat(40))]),
    ]
    const config = {...COMPILE_CONFIG_DEFAULTS, ...budgetOf('droid', {skills: 30})}
    const result = run(packages, config)
    expect(priorityHint(config, result.components)).toEqual([
      {plugin: 'bravo', deferred: 2},
      {plugin: 'charlie', deferred: 1},
    ])
    expect(priorityHint({...config, priority: ['bravo']}, result.components)).toBeNull()
    expect(priorityHint(COMPILE_CONFIG_DEFAULTS, run(packages).components)).toBeNull()
  })
})
