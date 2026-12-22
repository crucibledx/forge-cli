import {readFileSync} from 'node:fs'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {COMPILE_CONFIG_DEFAULTS, effectiveCompileConfig} from '../config/types'
import type {PluginComponent, PluginPackage} from '../plugins/types'
import {canonicalDocument, canonicalJson} from './canonical'
import {compile, UNPRICED_BUDGET} from './compile'
import {goldenGuardDocument, goldenManifestDocument} from './golden-fixture'
import {COMPILE_SUPPORT} from './harness-data'
import {COMPILE_INPUT_PARTS, compileInputs} from './inputs'
import {linkComponents} from './link'
import {compileManifestDocument, serializeCompileManifest} from './manifest'
import {DIAGNOSTIC_CODES} from './types'
import {applyEmittedVersion, COMPILER_VERSION, emittedVersion, versionSuffix} from './version'

const enc = (text: string) => new TextEncoder().encode(text)
const dec = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

const component = (
  kind: PluginComponent['kind'],
  name: string,
  text: string,
  path = `${kind}s/${name}.md`,
): PluginComponent => ({
  kind,
  name,
  origin: '',
  // A skill's root is its directory; every other markdown kind is a single file.
  root: kind === 'skill' ? path.slice(0, path.lastIndexOf('/')) : path,
  files: [{path, content: enc(text)}],
})

const pkg = (name: string, version: string, components: PluginComponent[]): PluginPackage => ({
  manifest: {name, version, forge: {}},
  layout: 'agent-plugins',
  manifestPath: 'plugin.json',
  files: components.flatMap((entry) => entry.files),
  components: {droid: components, 'claude-code': [], codex: []},
  warnings: [],
})

describe('canonical JSON (spec 0005 §5)', () => {
  it('sorts object keys at every depth and drops undefined', () => {
    expect(canonicalJson({b: 1, a: {d: [3, {z: 1, y: 2}], c: undefined}})).toBe('{"a":{"d":[3,{"y":2,"z":1}]},"b":1}')
    expect(canonicalDocument({b: 1})).toBe('{"b":1}\n')
  })
})

describe('emitted version (spec 0005 §5)', () => {
  it('build style appends to build metadata and keeps precedence', () => {
    expect(emittedVersion('1.2.3', 'deadbee5', 'build')).toBe('1.2.3+c.deadbee5')
    expect(emittedVersion('1.2.3+vendor.1', 'deadbee5', 'build')).toBe('1.2.3+vendor.1.c.deadbee5')
    expect(emittedVersion('1.2.3-rc.1', 'deadbee5', 'build')).toBe('1.2.3-rc.1+c.deadbee5')
  })

  it('prerelease style appends to the prerelease and keeps source build metadata', () => {
    expect(emittedVersion('1.2.3', 'deadbee5', 'prerelease')).toBe('1.2.3-c-deadbee5')
    expect(emittedVersion('1.2.3-rc.1+vendor.1', 'deadbee5', 'prerelease')).toBe('1.2.3-rc.1.c-deadbee5+vendor.1')
  })

  it('stays SemVer for an all-digit suffix with a leading zero, in both styles', () => {
    // The regular expression suggested at semver.org, independent of the plugin schema's SEMVER.
    const semver =
      /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/
    const cases: Array<[string, string, 'build' | 'prerelease', string]> = [
      ['1.0.0', '01234567', 'prerelease', '1.0.0-c-01234567'],
      ['1.0.0-rc.1+vendor.1', '00000000', 'prerelease', '1.0.0-rc.1.c-00000000+vendor.1'],
      ['1.0.0', '01234567', 'build', '1.0.0+c.01234567'],
    ]
    for (const [source, suffix, style, expected] of cases) {
      expect(emittedVersion(source, suffix, style)).toBe(expected)
      expect(semver.test(expected)).toBe(true)
    }
    expect(semver.test('1.0.0-c.01234567')).toBe(false)
  })

  it('refuses a non-SemVer source version', () => {
    expect(() => emittedVersion('one', 'deadbee5', 'build')).toThrow('non-SemVer')
  })

  it('takes the first 8 hex of a hash as the suffix', () => {
    expect(versionSuffix('0123456789abcdef')).toBe('01234567')
  })

  it('stamps only the canonical manifest of a delivered tree', () => {
    const files = [
      {path: '.claude-plugin/plugin.json', content: enc('{\n  "name": "hello",\n  "version": "1.0.0"\n}\n')},
      {path: 'skills/hello/SKILL.md', content: enc('Hello\n')},
    ]
    const stamped = applyEmittedVersion(files, '1.0.0+c.deadbee5')
    expect(JSON.parse(dec(stamped[0].content))).toEqual({name: 'hello', version: '1.0.0+c.deadbee5'})
    expect(stamped[1]).toBe(files[1])
  })
})

describe('compile inputs (spec 0005 §5)', () => {
  const plugins = [
    {name: 'zeta', contentHash: 'z'.repeat(64)},
    {name: 'alpha', contentHash: 'a'.repeat(64)},
  ]
  const inputs = (over: Parameters<typeof compileInputs>[0]) => compileInputs(over)

  it('is a sha256 over the canonical parts and keeps the per-part hashes', () => {
    const result = inputs({
      config: COMPILE_CONFIG_DEFAULTS,
      harnessData: COMPILE_SUPPORT.droid,
      compilerVersion: 1,
      plugins,
    })
    expect(result.hash).toMatch(/^sha256:[a-f0-9]{64}$/)
    expect(Object.keys(result.parts).sort()).toEqual(
      [COMPILE_INPUT_PARTS.COMPILER, COMPILE_INPUT_PARTS.CONFIG, COMPILE_INPUT_PARTS.PLUGINS].sort(),
    )
  })

  it('is stable under plugin order, but changes with the config, compiler or plugin set', () => {
    const base = {config: COMPILE_CONFIG_DEFAULTS, harnessData: COMPILE_SUPPORT.droid, compilerVersion: 1}
    const a = inputs({...base, plugins})
    expect(inputs({...base, plugins: [...plugins].reverse()}).hash).toBe(a.hash)
    expect(inputs({...base, compilerVersion: 2, plugins}).hash).not.toBe(a.hash)
    expect(inputs({...base, plugins: plugins.slice(1)}).hash).not.toBe(a.hash)
    const config = effectiveCompileConfig({defer: ['x']})
    expect(inputs({config, harnessData: COMPILE_SUPPORT.droid, compilerVersion: 1, plugins}).hash).not.toBe(a.hash)
    // The config part is the one that moved.
    expect(inputs({config, harnessData: COMPILE_SUPPORT.droid, compilerVersion: 1, plugins}).parts.plugins).toBe(
      a.parts.plugins,
    )
  })

  it('hashes the detected profile tags when a profile is set, order-insensitively', () => {
    const base = {harnessData: COMPILE_SUPPORT.droid, compilerVersion: 1, plugins}
    const profile = effectiveCompileConfig({profile: 'rank'})
    const tagged = inputs({...base, config: profile, profileTags: ['typescript', 'react']})
    expect(inputs({...base, config: profile, profileTags: ['react', 'typescript']}).hash).toBe(tagged.hash)
    expect(inputs({...base, config: profile, profileTags: ['typescript']}).hash).not.toBe(tagged.hash)
    // Without a profile the tags never enter the hash.
    expect(inputs({...base, config: COMPILE_CONFIG_DEFAULTS, profileTags: ['react']}).hash).toBe(
      inputs({...base, config: COMPILE_CONFIG_DEFAULTS}).hash,
    )
  })
})

describe('link pass (spec 0005 §3)', () => {
  const setupAgent = component(
    'agent',
    'setup',
    '---\nname: setup\ndescription: Set up.\n---\n\nSetup.\n',
    'agents/setup.md',
  )

  it('links requires (array or string), subagent_type and explicit /<name> mentions inside the unit', () => {
    const skill = component(
      'skill',
      'deploy',
      '---\nname: deploy\ndescription: Deploy.\nrequires: [setup]\n---\n\nAlso run /setup and subagent_type: setup.\n',
      'skills/deploy/SKILL.md',
    )
    const caller = component('command', 'go', '---\nname: go\nrequires: setup\n---\n', 'commands/go.md')
    const linked = linkComponents([pkg('p', '1.0.0', [skill, caller, setupAgent])], 'droid')
    const byId = new Map(linked.map((entry) => [entry.id, entry]))
    expect(byId.get('p/skill/deploy')?.deps).toEqual(['p/agent/setup'])
    expect(byId.get('p/command/go')?.deps).toEqual(['p/agent/setup'])
    expect(byId.get('p/agent/setup')?.deps).toEqual([])
    expect(linked.every((entry) => entry.diagnostics.length === 0)).toBe(true)
  })

  it('warns on an unresolved requires or subagent_type, but a /<name> miss is prose', () => {
    const skill = component(
      'skill',
      'deploy',
      '---\nname: deploy\nrequires: [missing]\n---\n\nDelegates to subagent_type: ghost and mentions /nothing-here.\n',
      'skills/deploy/SKILL.md',
    )
    const [linked] = linkComponents([pkg('p', '1.0.0', [skill])], 'droid')
    expect(linked.deps).toEqual([])
    expect(linked.diagnostics.map((entry) => entry.code)).toEqual([
      DIAGNOSTIC_CODES.LINK_UNRESOLVED,
      DIAGNOSTIC_CODES.LINK_UNRESOLVED,
    ])
    expect(linked.diagnostics.every((entry) => entry.severity === 'warning')).toBe(true)
    expect(linked.diagnostics.map((entry) => entry.message).join(' ')).not.toContain('nothing-here')
  })

  it('links across packages of the unit; a shared name resolves to the smallest component id in any config order', () => {
    const a = pkg('a', '1.0.0', [component('agent', 'shared', '---\nname: shared\n---\n', 'agents/shared.md')])
    const b = pkg('b', '1.0.0', [
      component('agent', 'shared', '---\nname: shared\n---\n', 'agents/shared.md'),
      component('skill', 'use', '---\nname: use\nrequires: [shared]\n---\n', 'skills/use/SKILL.md'),
    ])
    // Deterministic: the edge lands on the smallest component id regardless of package order.
    for (const order of [
      [a, b],
      [b, a],
    ]) {
      const linked = linkComponents(order, 'droid')
      const use = linked.find((entry) => entry.id === 'b/skill/use')
      expect(use?.deps).toEqual(['a/agent/shared'])
    }
  })

  it('resolves subagent_type against agents only, while requires may target any named kind', () => {
    const agentSetup = component('agent', 'setup', '---\nname: setup\n---\n', 'agents/setup.md')
    const skillSetup = component('skill', 'setup', '---\nname: setup\n---\n', 'skills/setup/SKILL.md')
    const delegating = component('command', 'go', '---\nname: go\n---\n\nRun subagent_type: setup.\n', 'commands/go.md')
    const linked = linkComponents([pkg('p', '1.0.0', [skillSetup, agentSetup, delegating])], 'droid')
    // The skill shares the name but is not a delegation target: the edge lands on the agent.
    expect(linked.find((entry) => entry.id === 'p/command/go')?.deps).toEqual(['p/agent/setup'])

    const helper = component('skill', 'helper', '---\nname: helper\n---\n', 'skills/helper/SKILL.md')
    const needing = component('command', 'need', '---\nname: need\nrequires: [helper]\n---\n', 'commands/need.md')
    const required = linkComponents([pkg('p', '1.0.0', [helper, needing])], 'droid')
    expect(required.find((entry) => entry.id === 'p/command/need')?.deps).toEqual(['p/skill/helper'])
  })

  it('reads a skill from its SKILL.md even when a bundled file sorts before it', () => {
    const skill: PluginComponent = {
      kind: 'skill',
      name: 'deploy',
      origin: '',
      root: 'skills/deploy',
      files: [
        {path: 'skills/deploy/README.md', content: enc('See /ghost-helper and requires nothing.\n')},
        {path: 'skills/deploy/SKILL.md', content: enc('---\nname: deploy\nrequires: [setup]\n---\n\nBody.\n')},
      ],
    }
    const [linked] = linkComponents([pkg('p', '1.0.0', [skill, setupAgent])], 'droid')
    expect(linked.deps).toEqual(['p/agent/setup'])
    expect(linked.diagnostics).toEqual([])
  })

  it('reads subagent_type from frontmatter and from quoted JSON keys in the body, warning on misses in both', () => {
    const frontmatter = component('command', 'fm', '---\nname: fm\nsubagent_type: setup\n---\n', 'commands/fm.md')
    const json = component('command', 'js', '---\nname: js\n---\n\n{"subagent_type": "setup"}\n', 'commands/js.md')
    const missing = component(
      'command',
      'miss',
      '---\nname: miss\nsubagent_type: ghost\n---\n\n{"subagent_type": "phantom"}\n',
      'commands/miss.md',
    )
    const linked = linkComponents([pkg('p', '1.0.0', [frontmatter, json, missing, setupAgent])], 'droid')
    const byId = new Map(linked.map((entry) => [entry.id, entry]))
    expect(byId.get('p/command/fm')?.deps).toEqual(['p/agent/setup'])
    expect(byId.get('p/command/js')?.deps).toEqual(['p/agent/setup'])
    expect(byId.get('p/command/miss')?.diagnostics.map((entry) => entry.message)).toEqual([
      'unresolved subagent_type: ghost',
      'unresolved subagent_type: phantom',
    ])
  })

  it('resolves a plugin-qualified reference only inside the named plugin', () => {
    const review = (plugin: string) =>
      pkg(plugin, '1.0.0', [component('agent', 'review', '---\nname: review\n---\n', 'agents/review.md')])
    const caller = pkg('c', '1.0.0', [
      component('command', 'go', '---\nname: go\n---\n\nsubagent_type: b:review\n', 'commands/go.md'),
      component('command', 'lost', '---\nname: lost\n---\n\nsubagent_type: z:review\n', 'commands/lost.md'),
    ])
    const linked = linkComponents([review('a'), review('b'), caller], 'droid')
    expect(linked.find((entry) => entry.id === 'c/command/go')?.deps).toEqual(['b/agent/review'])
    const lost = linked.find((entry) => entry.id === 'c/command/lost')
    expect(lost?.deps).toEqual([])
    expect(lost?.diagnostics.map((entry) => entry.message)).toEqual(['unresolved subagent_type: z:review'])
  })

  it('matches the whole /<name> token, so a hyphenated name never links to its prefix', () => {
    const setupSkill = component('skill', 'setup', '---\nname: setup\n---\n', 'skills/setup/SKILL.md')
    const extra = component('skill', 'setup-extra', '---\nname: setup-extra\n---\n', 'skills/setup-extra/SKILL.md')
    const caller = component('command', 'go', '---\nname: go\n---\n\nRun /setup-extra now.\n', 'commands/go.md')
    const both = linkComponents([pkg('p', '1.0.0', [setupSkill, extra, caller])], 'droid')
    expect(both.find((entry) => entry.id === 'p/command/go')?.deps).toEqual(['p/skill/setup-extra'])
    const prefixOnly = linkComponents([pkg('p', '1.0.0', [setupSkill, caller])], 'droid')
    expect(prefixOnly.find((entry) => entry.id === 'p/command/go')?.deps).toEqual([])
  })

  it('resolves the names the package reader accepts, dotted and non-ASCII included, and whole slash tokens', () => {
    const review = component('command', 'review', '---\nname: review\n---\n', 'commands/review.md')
    const reviewV2 = component('command', 'review.v2', '---\nname: review.v2\n---\n', 'commands/review.v2.md')
    const revision = component('agent', 'révision', '---\nname: révision\n---\n', 'agents/révision.md')
    const caller = component(
      'command',
      'go',
      '---\nname: go\nrequires: [review.v2]\n---\n\nsubagent_type: révision. Then /review.v2 and /review.\n',
      'commands/go.md',
    )
    const all = linkComponents([pkg('p', '1.0.0', [review, reviewV2, revision, caller])], 'droid')
    const go = all.find((entry) => entry.id === 'p/command/go')
    expect(go?.deps).toEqual(['p/agent/révision', 'p/command/review', 'p/command/review.v2'])
    expect(go?.diagnostics).toEqual([])

    // Without review.v2 in the unit, its mention never shortens to review, and the requires warns.
    const dotted = component('command', 'go', '---\nname: go\nrequires: [review.v2]\n---\n\nRun /review.v2.\n')
    const [, linked] = linkComponents([pkg('p', '1.0.0', [review, dotted])], 'droid')
    expect(linked.deps).toEqual([])
    expect(linked.diagnostics.map((entry) => entry.message)).toEqual(['unresolved requires: review.v2'])
  })

  it('takes a mention token up to punctuation and Markdown, without shortening it to a prefix name', () => {
    const review = component('command', 'review', '---\nname: review\n---\n', 'commands/review.md')
    const deploy = component('skill', 'deploy', '---\nname: deploy\n---\n', 'skills/deploy/SKILL.md')
    const deps = (body: string) => {
      const caller = component('command', 'go', `---\nname: go\n---\n\n${body}\n`, 'commands/go.md')
      return linkComponents([pkg('p', '1.0.0', [review, deploy, caller])], 'droid').find(
        (entry) => entry.id === 'p/command/go',
      )?.deps
    }
    const both = ['p/command/review', 'p/skill/deploy']
    expect(deps('Run /review,/deploy now.')).toEqual(both)
    expect(deps('Run /review;/deploy.')).toEqual(both)
    expect(deps('(/review) and [/deploy]')).toEqual(both)
    expect(deps('**/review** then _/deploy_ and `/review`')).toEqual(both)
    expect(deps('Finish with /review.')).toEqual(['p/command/review'])
    expect(deps('Ask "/deploy"? Or /review!')).toEqual(both)
    expect(deps('Not /review.v2, not /reviewer, not /deploy-prod.')).toEqual([])
  })

  it('never reads a path or URL segment as a mention', () => {
    const setup = component('skill', 'setup', '---\nname: setup\n---\n', 'skills/setup/SKILL.md')
    const caller = component(
      'command',
      'go',
      '---\nname: go\n---\n\nSee ./setup, ~/setup, https://example.com/setup and /setup/x.\n',
      'commands/go.md',
    )
    const linked = linkComponents([pkg('p', '1.0.0', [setup, caller])], 'droid')
    expect(linked.find((entry) => entry.id === 'p/command/go')?.deps).toEqual([])
  })

  it('scans rules and output styles as reference sources, though they are never targets', () => {
    const deploy = component('skill', 'deploy', '---\nname: deploy\n---\n', 'skills/deploy/SKILL.md')
    const rule = component('rule', 'style', '---\nrequires: missing\n---\n\nRun /deploy first.\n', 'rules/style.md')
    const output = component('output-style', 'terse', 'Prefer /deploy.\n', 'output-styles/terse.md')
    const naming = component('command', 'go', '---\nname: go\nrequires: [style]\n---\n', 'commands/go.md')
    const linked = linkComponents([pkg('p', '1.0.0', [deploy, rule, output, naming])], 'droid')
    const byId = new Map(linked.map((entry) => [entry.id, entry]))
    expect(byId.get('p/rule/style')?.deps).toEqual(['p/skill/deploy'])
    expect(byId.get('p/rule/style')?.diagnostics.map((entry) => entry.message)).toEqual([
      'unresolved requires: missing',
    ])
    expect(byId.get('p/output-style/terse')?.deps).toEqual(['p/skill/deploy'])
    expect(byId.get('p/command/go')?.diagnostics.map((entry) => entry.message)).toEqual(['unresolved requires: style'])
  })
})

describe('compile unit (spec 0005 §1)', () => {
  it('lists every component of the unit, changed: false for every package, sorted by id', () => {
    const setup = component('agent', 'setup', '---\nname: setup\n---\n', 'agents/setup.md')
    const packages = [
      pkg('b', '1.0.0', [component('skill', 'two', '---\nname: two\n---\n', 'skills/two/SKILL.md'), setup]),
      pkg('a', '1.0.0', [component('command', 'one', '---\nname: one\n---\n')]),
    ]
    const result = compile({packages, harness: 'droid', scope: 'project', config: COMPILE_CONFIG_DEFAULTS})
    expect(result.packages.map((entry) => entry.changed)).toEqual([false, false])
    expect(result.components.map((entry) => entry.id)).toEqual(['a/command/one', 'b/agent/setup', 'b/skill/two'])
    expect(result.components.every((entry) => entry.status === 'listed' && entry.reasons.length === 0)).toBe(true)
    // Droid lists skills and droids, not commands: name + 3 + description, name + 25 + description.
    expect(result.components.map((entry) => entry.cost)).toEqual([null, 5 + 25, 3 + 3])
    expect(result.links['b/skill/two']).toEqual([])
  })
})

describe('compile manifest (spec 0005 §2)', () => {
  it('serializes canonical JSON with a trailing newline and no timestamps', () => {
    const manifest = compileManifestDocument({
      harness: 'droid',
      scope: 'project',
      enabled: true,
      compiler: 1,
      inputs: compileInputs({
        config: COMPILE_CONFIG_DEFAULTS,
        harnessData: COMPILE_SUPPORT.droid,
        compilerVersion: 1,
        plugins: [],
      }),
      components: [],
      diagnostics: [],
      budget: UNPRICED_BUDGET,
      variant: 'sha256:' + '1'.repeat(64),
    })
    const text = serializeCompileManifest(manifest)
    expect(text.endsWith('\n')).toBe(true)
    expect(text).not.toMatch(/time|date/i)
    expect(Object.keys(JSON.parse(text))).toEqual([...Object.keys(JSON.parse(text))].sort())
    expect(manifest.budget).toEqual(UNPRICED_BUDGET)
    expect(manifest.profile).toBeNull()
    expect(manifest.schema).toBe(1)
  })
})

describe('COMPILER_VERSION guard (spec 0005 §5)', () => {
  it('covers stamped emitted trees even while compile changes no byte', () => {
    const {harnesses} = goldenGuardDocument() as {
      harnesses: Record<string, {stamped: Array<{name: string; version: string; files: string[]}>}>
    }
    expect(harnesses.droid.stamped.map((entry) => entry.version)).toEqual([
      expect.stringMatching(/^2\.1\.0\+c\.[0-9a-f]{8}$/),
      expect.stringMatching(/^1\.0\.0\+vendor\.1\.c\.[0-9a-f]{8}$/),
      expect.stringMatching(/^1\.0\.0\+c\.[0-9a-f]{8}$/),
      expect.stringMatching(/^1\.0\.0\+c\.[0-9a-f]{8}$/),
      expect.stringMatching(/^1\.0\.0\+c\.[0-9a-f]{8}$/),
    ])
    expect(harnesses['claude-code'].stamped.map((entry) => entry.version)).toEqual([
      expect.stringMatching(/^2\.1\.0-c-[0-9a-f]{8}$/),
      expect.stringMatching(/^1\.0\.0-c-[0-9a-f]{8}\+vendor\.1$/),
      expect.stringMatching(/^1\.0\.0-c-[0-9a-f]{8}$/),
      expect.stringMatching(/^1\.0\.0-c-[0-9a-f]{8}$/),
      expect.stringMatching(/^1\.0\.0-c-[0-9a-f]{8}$/),
    ])
    for (const entry of harnesses.droid.stamped)
      expect(entry.files.some((line) => line.startsWith('plugin/.claude-plugin/plugin.json '))).toBe(true)
  })

  it('matches the golden for the current compiler version', () => {
    const goldenPath = join(import.meta.dir, 'golden', `compiler-${COMPILER_VERSION}.json`)
    let golden: string
    try {
      golden = readFileSync(goldenPath, 'utf8')
    } catch {
      throw new Error(
        `No golden for compiler ${COMPILER_VERSION}: regenerate with \`bun scripts/gen-compile-golden.ts\` and review the diff`,
      )
    }
    const actual = canonicalDocument(goldenGuardDocument())
    if (actual !== golden)
      throw new Error(
        'Compile output changed without a COMPILER_VERSION bump: bump COMPILER_VERSION in src/domain/compile/version.ts, ' +
          'regenerate with `bun scripts/gen-compile-golden.ts` and review the golden diff',
      )
  })
})

describe('manifest schema (AC-5)', () => {
  const root = join(import.meta.dir, '..', '..', '..')
  const shipped = join(root, 'src', 'infrastructure', 'plugins', 'schemas', 'compile-manifest.v1.json')

  it('the documented schema is byte-identical to the one sync validates with', () => {
    expect(readFileSync(join(root, 'docs', 'schemas', 'compile-manifest.v1.json'), 'utf8')).toBe(
      readFileSync(shipped, 'utf8'),
    )
  })

  it('the manifest a compile produces validates against the manifest schema', async () => {
    const {default: Ajv} = await import('ajv/dist/2020')
    const schema = JSON.parse(readFileSync(shipped, 'utf8'))
    const validate = new Ajv({strict: false}).compile(schema)
    const manifest = JSON.parse(serializeCompileManifest(goldenManifestDocument()))
    expect(validate(manifest)).toBe(true)
    // And the closed diagnostic table in the schema matches the domain's.
    const codes = schema.$defs.diagnostic.properties.code.enum
    expect(codes).toEqual(Object.values(DIAGNOSTIC_CODES))
  })
})
