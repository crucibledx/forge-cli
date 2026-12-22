import {createHash} from 'node:crypto'

import {COMPILE_CONFIG_DEFAULTS} from '../config/types'
import {getHarness} from '../harnesses'
import {PLUGIN_EMITTERS} from '../plugins/emitters'
import {hashDelivered, hashPluginFiles} from '../plugins/hash'
import type {PluginLockEntry} from '../plugins/lock'
import {computeVariants} from '../plugins/lock'
import type {DeliveredFiles, PluginComponent, PluginDialect, PluginPackage} from '../plugins/types'
import {CODEX_DIALECT, FORGE_NAMESPACE, PLUGIN_HARNESS_IDS, PLUGIN_HARNESSES} from '../plugins/types'
import {compile} from './compile'
import {COMPILE_SUPPORT} from './harness-data'
import {COMPILE_INPUT_PARTS, compileInputs} from './inputs'
import {compileManifestDocument} from './manifest'
import {COMPILER_VERSION, stampEmitted} from './version'

const enc = (text: string) => new TextEncoder().encode(text)

const component = (
  kind: PluginComponent['kind'],
  name: string,
  text: string,
  root: string,
  path: string,
): PluginComponent => ({kind, name, origin: '', root, files: [{path, content: enc(text)}]})

const deploySkill = () =>
  component(
    'skill',
    'deploy',
    '---\nname: deploy\ndescription: Deploy.\nrequires: [setup]\n---\n\nRun /setup first.\n',
    'skills/deploy',
    'skills/deploy/SKILL.md',
  )
const setupAgent = () =>
  component(
    'agent',
    'setup',
    '---\nname: setup\ndescription: Set up.\n---\n\nSetup.\n',
    'agents/setup.md',
    'agents/setup.md',
  )
const buildCommand = () =>
  component(
    'command',
    'build',
    '---\nname: build\ndescription: Build.\n---\n\nBuild it.\n',
    'commands/build.md',
    'commands/build.md',
  )

/** No frontmatter: Droid's normalize table fills `name` and `description`. */
const lintSkill = () => component('skill', 'lint', 'Lint the changed files.\n', 'skills/lint', 'skills/lint/SKILL.md')

/** A native file: forge layer, written in `dialect`'s format (spec 0006 §3). */
const native = (component: PluginComponent, dialect: PluginDialect): PluginComponent => ({
  ...component,
  origin: FORGE_NAMESPACE,
  dialect,
})
/** Droid tools, a category-free list and a non-Claude model: Claude Code's dialect table maps all three. */
const scoutDroid = () =>
  native(
    component(
      'agent',
      'scout',
      '---\nname: scout\ndescription: Scout.\nmodel: gpt-5\ntools: [Read, LS, Execute]\n---\n\nScout.\n',
      'droids/scout.md',
      'droids/scout.md',
    ),
    PLUGIN_HARNESSES.DROID,
  )
const guardHooks = (dialect: PluginDialect, matcher: string) =>
  native(
    component(
      'hook',
      'hooks',
      `{\n  "PreToolUse": [\n    {"matcher": "${matcher}", "hooks": [{"type": "command", "command": "true"}]}\n  ]\n}\n`,
      'hooks',
      'hooks/hooks.json',
    ),
    dialect,
  )

/**
 * The fixed compile input of the COMPILER_VERSION guard (compile.test.ts): any change to the bytes compile and
 * emit produce shows up in the golden compiled from this fixture, so the guard fails until COMPILER_VERSION is
 * bumped and the golden regenerated (`bun scripts/gen-compile-golden.ts`).
 */
export const GOLDEN_PACKAGES: PluginPackage[] = [
  {
    manifest: {name: 'bravo', version: '2.1.0', forge: {}},
    layout: 'agent-plugins',
    manifestPath: 'plugin.json',
    files: [deploySkill().files[0], setupAgent().files[0]],
    components: {
      droid: [deploySkill(), setupAgent()],
      'claude-code': [deploySkill(), setupAgent()],
      codex: [],
    },
    warnings: [],
  },
  {
    manifest: {name: 'alpha', version: '1.0.0+vendor.1', forge: {}},
    layout: 'agent-plugins',
    manifestPath: 'plugin.json',
    // alpha's deploy repeats bravo's and comes first by plugin name, so dedupe defers bravo's.
    files: [buildCommand().files[0], deploySkill().files[0], lintSkill().files[0]],
    components: {
      droid: [buildCommand(), deploySkill(), lintSkill()],
      'claude-code': [buildCommand(), deploySkill(), lintSkill()],
      codex: [],
    },
    warnings: [],
  },
  {
    manifest: {name: 'charlie', version: '1.0.0', forge: {}},
    layout: 'droid',
    manifestPath: '.factory-plugin/plugin.json',
    files: [scoutDroid().files[0], guardHooks(PLUGIN_HARNESSES.DROID, 'Execute|LS').files[0]],
    components: {
      droid: [scoutDroid(), guardHooks(PLUGIN_HARNESSES.DROID, 'Execute|LS')],
      'claude-code': [scoutDroid(), guardHooks(PLUGIN_HARNESSES.DROID, 'Execute|LS')],
      codex: [],
    },
    warnings: [],
  },
  {
    manifest: {name: 'delta', version: '1.0.0', forge: {}},
    layout: 'claude-code',
    manifestPath: '.claude-plugin/plugin.json',
    files: [guardHooks(PLUGIN_HARNESSES.CLAUDE_CODE, 'Write|Edit').files[0]],
    components: {
      droid: [guardHooks(PLUGIN_HARNESSES.CLAUDE_CODE, 'Write|Edit')],
      'claude-code': [guardHooks(PLUGIN_HARNESSES.CLAUDE_CODE, 'Write|Edit')],
      codex: [],
    },
    warnings: [],
  },
  {
    // Codex names: anchors go, apply_patch covers each harness's file edits and update_plan drops out (spec 0007 §5).
    manifest: {name: 'echo', version: '1.0.0', forge: {}},
    layout: 'codex',
    manifestPath: '.codex-plugin/plugin.json',
    files: [guardHooks(CODEX_DIALECT, '^apply_patch|update_plan$').files[0]],
    components: {
      droid: [guardHooks(CODEX_DIALECT, '^apply_patch|update_plan$')],
      'claude-code': [guardHooks(CODEX_DIALECT, '^apply_patch|update_plan$')],
      codex: [],
    },
    warnings: [],
  },
]

/** The golden document's manifest: the droid unit's manifest over the golden packages, with the real inputs hash. */
export function goldenManifestDocument() {
  const result = compile({
    packages: GOLDEN_PACKAGES,
    harness: 'droid',
    scope: 'project',
    config: COMPILE_CONFIG_DEFAULTS,
  })
  const inputs = compileInputs({
    config: COMPILE_CONFIG_DEFAULTS,
    harnessData: COMPILE_SUPPORT.droid,
    compilerVersion: COMPILER_VERSION,
    plugins: GOLDEN_PACKAGES.map((pkg) => ({name: pkg.manifest.name, contentHash: '0'.repeat(64)})),
  })
  if (
    Object.keys(inputs.parts).sort().join(',') !==
    [COMPILE_INPUT_PARTS.COMPILER, COMPILE_INPUT_PARTS.CONFIG, COMPILE_INPUT_PARTS.PLUGINS].sort().join(',')
  )
    throw new Error('compile input parts drifted from the documented table')
  return compileManifestDocument({
    harness: 'droid',
    scope: 'project',
    enabled: true,
    compiler: COMPILER_VERSION,
    inputs,
    components: result.components,
    diagnostics: result.diagnostics,
    budget: result.budget,
    variant: 'sha256:' + '0'.repeat(64),
  })
}

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

/** Canonical `path sha256` lines of a delivered tree: plugin files under plugin/, Claude rules under rules/. */
const treeLines = (delivered: DeliveredFiles) =>
  [
    ...delivered.plugin.map((file) => `plugin/${file.path} ${sha256(file.content)}`),
    ...(delivered.claudeRules ?? []).map((file) => `rules/${file.path} ${sha256(file.content)}`),
  ].sort()

/**
 * The document the COMPILER_VERSION guard compares against the golden. For every harness with compile support it
 * compiles the golden packages, emits the packages compile returned, stamps the emitted version where compile
 * reports a change (as the engine does), and records the manifest rows, link edges, each final tree, its output
 * hash and the unit's variant. `stamped` stamps every compiled package as changed, so the emitted-version bytes stay
 * covered even while no pass changes any byte. Any change to the bytes compile and emit produce changes this
 * document, failing the guard until COMPILER_VERSION is bumped (§5).
 */
export function goldenGuardDocument() {
  const harnesses: Record<string, unknown> = {}
  for (const harness of PLUGIN_HARNESS_IDS) {
    const support = COMPILE_SUPPORT[harness]
    const emitterName = getHarness(harness).plugin?.emit
    if (!support || !emitterName) continue
    const emitter = PLUGIN_EMITTERS[emitterName]
    const result = compile({packages: GOLDEN_PACKAGES, harness, scope: 'project', config: COMPILE_CONFIG_DEFAULTS})
    const emitted = result.packages.map(({pkg, changed}) => {
      const delivered = emitter(pkg)
      const {version, delivered: final} = changed
        ? stampEmitted(delivered, pkg.manifest.version, support.versionSuffix)
        : {version: pkg.manifest.version, delivered}
      return {pkg, changed, version, final, output: hashDelivered(final)}
    })
    const stamped = result.packages.map(({pkg}) => {
      const {version, delivered} = stampEmitted(emitter(pkg), pkg.manifest.version, support.versionSuffix)
      return {name: pkg.manifest.name, version, files: treeLines(delivered), output: hashDelivered(delivered)}
    })
    const entries: PluginLockEntry[] = emitted.map(({pkg, output}) => ({
      name: pkg.manifest.name,
      version: pkg.manifest.version,
      source: {type: 'generated'},
      contentHash: hashPluginFiles(pkg.files),
      outputs: {[harness]: output},
    }))
    harnesses[harness] = {
      components: result.components,
      links: result.links,
      packages: emitted.map(({pkg, changed, version, final, output}) => ({
        name: pkg.manifest.name,
        changed,
        version,
        files: treeLines(final),
        output,
      })),
      variant: computeVariants(entries)[harness],
      stamped,
    }
  }
  return {compiler: COMPILER_VERSION, manifest: goldenManifestDocument(), harnesses}
}
