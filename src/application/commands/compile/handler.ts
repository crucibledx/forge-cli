import {readFile} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'

import type {compile as compileUnit, ListingEntry, ManifestComponent} from '@domain/compile'
import {
  COMPILE_SUPPORT,
  foreignListingDirs,
  listingEntry,
  serializeCompileManifest,
  STORE_REASON,
} from '@domain/compile'
import {effectiveCompileConfig} from '@domain/config/types'
import {getHarness} from '@domain/harnesses'
import type {PluginHarnessId, PluginScope} from '@domain/plugins'
import {LOCK_ACTIONS, PLUGIN_HARNESS_IDS, PLUGIN_HARNESSES, PLUGIN_SCOPES} from '@domain/plugins'
import {redact} from '@domain/redact'
import {isGlobalMode, setGlobalMode} from '@domain/scope'
import * as renderer from '@infrastructure/cli/renderer'
import {createConfinement} from '@infrastructure/fs/confinement'
import type {IOService} from '@infrastructure/io'
import io from '@infrastructure/io'
import {PLUGIN_LOCK_PATHS, readListingSources} from '@infrastructure/plugins'

import {pluginActivation} from '../sync/activation'
import type {HarnessSummary} from '../sync/compile-summary'
import {harnessSummaries} from '../sync/compile-summary'
import {validateConfig} from '../sync/handler'
import {priorityHintLines} from '../sync/messages'
import type {PluginPlan, PluginReport} from '../sync/plugins'
import {planPlugins, pluginInstallExists, validatePluginScopes} from '../sync/plugins'
import {CommandError} from '../types'
import {COMPILE_MESSAGES as M} from './messages'
import type {CompileCommandAction, CompileOptions} from './types'

/**
 * `forge compile` (spec 0005 §10). Under `--json` stdout carries only the manifest document, so every other line,
 * errors included, goes to stderr.
 */
export const runCompile: CompileCommandAction = (options) => runCompileWithDependencies(options)

export interface CompileDependencies {
  io?: Pick<IOService, 'resolveProjectRoot' | 'buildContext'>
  /** Test seam: the compile function sync planning runs. */
  compileRun?: typeof compileUnit
}

export async function runCompileWithDependencies(
  options: CompileOptions,
  dependencies: CompileDependencies = {},
): Promise<void> {
  if (!options.json) return compile(options, dependencies)
  try {
    await compile(options, dependencies)
  } catch (error) {
    process.exitCode = 1
    console.error(redact(error instanceof Error ? error.message : String(error)))
    if (error instanceof CommandError && error.suggestion) console.error(error.suggestion)
  }
}

function resolveScope(option: string | undefined): PluginScope {
  if (option === undefined) return isGlobalMode() ? PLUGIN_SCOPES.USER : PLUGIN_SCOPES.PROJECT
  if (option === PLUGIN_SCOPES.PROJECT || option === PLUGIN_SCOPES.USER) return option
  throw new CommandError(M.errors.badScope(option), M.errors.badScopeHint)
}

async function compile(options: CompileOptions, dependencies: CompileDependencies): Promise<void> {
  const scope = resolveScope(options.scope)
  if (options.explain !== undefined && options.json)
    throw new CommandError(M.errors.explainWithJson, M.errors.explainWithJsonHint)
  if (options.explain !== undefined && options.check)
    throw new CommandError(M.errors.explainWithCheck, M.errors.explainWithCheckHint)
  if (options.strictCap && !options.check)
    throw new CommandError(M.errors.strictCapWithoutCheck, M.errors.strictCapWithoutCheckHint)
  const only = options.harness
  const compileHarnesses = Object.keys(COMPILE_SUPPORT)
  if (only !== undefined && !compileHarnesses.includes(only))
    throw new CommandError(
      PLUGIN_HARNESS_IDS.includes(only as PluginHarnessId) ? M.errors.notSupported(only) : M.errors.badHarness(only),
      M.errors.badHarnessHint(compileHarnesses),
    )
  // The scope decides the sync root (home for user scope) and the harness destinations the foreign scan reads.
  setGlobalMode(scope === PLUGIN_SCOPES.USER)
  const service = dependencies.io ?? io
  const root = (await createConfinement(service.resolveProjectRoot())).root
  const config = (await service.buildContext(root)).projectConfig
  if (!config) throw new CommandError(M.errors.noConfig, M.errors.noConfigHint)
  validateConfig(config, true, await pluginInstallExists(root, scope))
  validatePluginScopes(config.plugins ?? [], scope)

  const say = options.json ? (line: string) => console.error(line) : (line: string) => console.log(line)
  say(M.planOnly)
  const home = homedir()
  // Sync's own planning: sources are read or fetched into temporary storage, and nothing is written.
  const plan = await planPlugins({
    root,
    home,
    scope,
    plugins: config.plugins ?? [],
    enabled: new Set(config.harnesses.filter((harness) => harness.enabled).map((harness) => harness.id)),
    compile: config.compile,
    compileRun: dependencies.compileRun,
    activation: pluginActivation(config),
  })
  const report = plan.report
  if (!report) {
    if (options.json) throw new CommandError(M.errors.nothingCompiled(scope), M.errors.nothingCompiledHint)
    renderer.render(M.noPlugins(scope))
    if (options.check) renderer.renderSuccess(M.checkPassed)
    return
  }
  const harnesses = report.manifests
    .map((manifest) => manifest.harness)
    .filter((harness) => only === undefined || harness === only)
  if (only !== undefined && !harnesses.length)
    throw new CommandError(
      M.errors.harnessNotCompiled(only, scope),
      M.errors.harnessNotCompiledHint(report.manifests.map((manifest) => manifest.harness)),
    )
  // The scan reads the harness's own directories for the report only; it never reaches the compile.
  const foreign: Partial<Record<PluginHarnessId, ListingEntry[]>> = {}
  if (!options.json || options.strictCap)
    for (const harness of harnesses) {
      const sources = await readListingSources(foreignListingDirs(getHarness(harness), scope), {root, home})
      foreign[harness] = sources.flatMap((source) => listingEntry(harness, source) ?? [])
    }
  const summaries = harnessSummaries(report, foreign).filter((summary) => harnesses.includes(summary.harness))

  if (options.explain !== undefined) return explain(options.explain, summaries, scope)
  if (options.json) {
    if (!summaries.length) throw new CommandError(M.errors.nothingCompiled(scope), M.errors.nothingCompiledHint)
    if (summaries.length > 1)
      throw new CommandError(M.errors.jsonNeedsHarness(harnesses), M.errors.jsonNeedsHarnessHint(harnesses))
    process.stdout.write(serializeCompileManifest(summaries[0].manifest))
  } else {
    if (!effectiveCompileConfig(config.compile).enabled) renderer.render(M.compileDisabled)
    for (const note of report.compile)
      if (note.unsupported && (only === undefined || note.harness === only))
        renderer.render(M.notSupported(note.harness))
    summaries.forEach((summary) => renderSummary(summary, scope, report.priorityHints[summary.harness]))
  }
  if (options.check) await check({plan, report, summaries, root, scope, strictCap: Boolean(options.strictCap), say})
}

function renderSummary(
  {harness, counts, listings, manifest}: HarnessSummary,
  scope: PluginScope,
  hint: PluginReport['priorityHints'][PluginHarnessId],
): void {
  renderer.render(M.harnessHeader(harness, scope))
  renderer.render(`  ${M.counts(counts)}`)
  for (const listing of listings) {
    renderer.render(
      `  ${M.listing(listing.label, listing.forge.chars, listing.forge.entries, manifest.budget[listing.listing].limit)}`,
    )
    const outside = listing.foreign?.chars ?? 0
    if (listing.foreign) renderer.renderDim(`    ${M.foreign(listing.foreign.chars, listing.foreign.entries)}`)
    if (listing.measuredCap === null) {
      if (harness === PLUGIN_HARNESSES.CLAUDE_CODE) renderer.renderDim(`    ${M.contextHint}`)
    } else if (listing.overCap)
      renderer.renderWarning(M.overCap(listing.label, listing.forge.chars + outside, listing.measuredCap))
    else renderer.renderDim(`    ${M.measuredCap(listing.forge.chars + outside, listing.measuredCap)}`)
  }
  if (hint) priorityHintLines(harness, hint).forEach((line) => renderer.renderDim(`  ${line}`))
  const diagnosed = manifest.components.filter((component) => component.diagnostics.length)
  if (!diagnosed.length && !manifest.diagnostics.length) {
    renderer.render(`  ${M.diagnosticsNone}`)
    return
  }
  renderer.render(`  ${M.diagnosticsHeader}`)
  for (const diagnostic of manifest.diagnostics)
    renderer.render(`    ${M.unitDiagnostic(diagnostic.severity, diagnostic.code, diagnostic.message)}`)
  for (const component of diagnosed)
    for (const diagnostic of component.diagnostics)
      renderer.render(`    ${M.diagnostic(diagnostic.severity, diagnostic.code, component.id, diagnostic.message)}`)
}

/** Why the plan differs from the lock, one line per plugin or harness that sync would relock. */
function driftDetails(report: PluginReport): string[] {
  return [
    ...report.plugins
      .filter((plugin) => plugin.action !== LOCK_ACTIONS.LOCKED)
      .map((plugin) =>
        M.driftPlugin(
          plugin.entry.name,
          plugin.action === LOCK_ACTIONS.RESOLVE ? M.driftNew : M.driftRelock(plugin.reason ?? M.driftDescriptor),
        ),
      ),
    ...report.removed.map((name) => M.driftPlugin(name, M.driftRemoved)),
    ...report.compile.flatMap((note) =>
      note.upgrade
        ? [M.driftPlugin(note.harness, M.driftUpgrade)]
        : note.recompiled
          ? [M.driftPlugin(note.harness, M.driftRecompile(note.recompiled))]
          : [],
    ),
  ]
}

async function check(input: {
  plan: PluginPlan
  report: PluginReport
  summaries: HarnessSummary[]
  root: string
  scope: PluginScope
  strictCap: boolean
  say: (line: string) => void
}): Promise<void> {
  const failures: string[] = []
  const lockPath = PLUGIN_LOCK_PATHS[input.scope]
  const planned = input.plan.files.find((file) => file.path === lockPath)
  const current = await readFile(join(input.root, lockPath), 'utf8').catch(() => null)
  // A checkout with autocrlf has CRLF line endings; sync writes LF and reads both.
  if (planned && Buffer.from(planned.content).toString('utf8') !== current?.replace(/\r\n/g, '\n')) {
    failures.push(M.drift(lockPath))
    failures.push(...driftDetails(input.report).map((line) => `  ${line}`))
  }
  const errors = input.summaries.flatMap(({manifest}) =>
    manifest.components.flatMap((component) =>
      component.diagnostics.filter((diagnostic) => diagnostic.severity === 'error'),
    ),
  ).length
  if (errors) failures.push(M.errorDiagnostics(errors))
  if (input.strictCap)
    for (const {harness, listings} of input.summaries)
      for (const listing of listings) if (listing.overCap) failures.push(M.capFailed(listing.label, harness))
  if (!failures.length) {
    input.say(M.checkPassed)
    return
  }
  process.exitCode = 1
  input.say(M.checkFailed)
  failures.forEach((line) => input.say(`  ${line}`))
}

function explain(id: string, summaries: readonly HarnessSummary[], scope: PluginScope): void {
  const hits = summaries.flatMap(({harness, manifest}) =>
    manifest.components
      .filter((component) => component.id === id)
      .map((component): [string, ManifestComponent] => [harness, component]),
  )
  if (!hits.length) {
    const name = id.split('/').pop() ?? id
    const similar = [
      ...new Set(
        summaries.flatMap(({manifest}) =>
          manifest.components.map((component) => component.id).filter((other) => other.endsWith(`/${name}`)),
        ),
      ),
    ].slice(0, 3)
    throw new CommandError(M.errors.unknownComponent(id, scope), M.errors.unknownComponentHint(similar))
  }
  for (const [harness, component] of hits) {
    renderer.render(M.explain.header(id, harness, scope, component.status))
    if (!component.reasons.length) renderer.render(`  ${M.explain.reasonsNone}`)
    else {
      renderer.render(`  ${M.explain.reasonsHeader}`)
      component.reasons.forEach((reason, index) => renderer.render(`    ${index + 1}. ${reason}`))
    }
    if (!component.diagnostics.length) renderer.render(`  ${M.diagnosticsNone}`)
    else {
      renderer.render(`  ${M.diagnosticsHeader}`)
      for (const diagnostic of component.diagnostics)
        renderer.render(`    ${diagnostic.severity} ${diagnostic.code}: ${diagnostic.message}`)
    }
    const stored = component.reasons.includes(STORE_REASON)
    renderer.render(
      `  ${M.explain.remedy(stored ? M.explain.storedRemedy(harness) : M.explain.remedies[component.status])}`,
    )
  }
}
