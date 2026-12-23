import type {CompileConfig} from '../config/types'
import type {PluginComponent, PluginHarnessId, PluginPackage, PluginScope} from '../plugins/types'
import {budget} from './budget'
import {dedupe} from './dedupe'
import {skillFeatureWarnings} from './features'
import type {CompileHarnessData} from './harness-data'
import {COMPILE_SUPPORT, withOverrides} from './harness-data'
import {linkComponents} from './link'
import type {ListingId} from './listing'
import {minify} from './minify'
import {normalize} from './normalize'
import {configDiagnostics, deferMatch, keepMatcher, priorityOrder} from './priority'
import type {CompileResult, ListingBudget, ManifestComponent, UnitComponent} from './types'
import {COMPILE_STATUSES} from './types'
import {compareIds} from './version'

const sameBytes = (a: PluginComponent, b: PluginComponent) =>
  a === b ||
  (a.files.length === b.files.length &&
    a.files.every((file, index) => Buffer.from(file.content).equals(Buffer.from(b.files[index].content))))

/**
 * The compile unit (spec 0005 §1): one compile per (harness, scope) over everything 0003 delivers to that
 * harness. Pure: no filesystem, process or network effects. Runs link → normalize → dedupe → minify → budget; profile
 * and guardian land in their own issues. A component no pass touches keeps v0.8's bytes, and a package is `changed`
 * only when one of its components was edited or left out.
 */
export function compile(input: {
  packages: PluginPackage[]
  harness: PluginHarnessId
  scope: PluginScope
  config: CompileConfig
  /** Defaults to the built-in harness data; the engine passes the data it hashed into the compile inputs. */
  harnessData?: CompileHarnessData
}): CompileResult {
  const {harness, config} = input
  const base = input.harnessData ?? COMPILE_SUPPORT[harness]
  const data = base && withOverrides(base, config.harnesses[harness])
  const linked = linkComponents(input.packages, harness)
  const links = Object.fromEntries(linked.map((component) => [component.id, component.deps]))
  const linkDiagnostics = new Map(linked.map((component) => [component.id, component.diagnostics]))
  const units: UnitComponent[] = input.packages.flatMap((pkg) =>
    pkg.components[harness].map((component) => {
      const id = `${pkg.manifest.name}/${component.kind}/${component.name}`
      const diagnostics = linkDiagnostics.get(id) ?? []
      return {
        id,
        plugin: pkg.manifest.name,
        component,
        status: COMPILE_STATUSES.LISTED,
        reasons: [],
        diagnostics,
        emit: true,
      }
    }),
  )
  const keep = keepMatcher(config)
  const order = priorityOrder(config, links)
  const listed = data
    ? budget(
        minify(
          dedupe(normalize(units, data.normalize, harness), {harness, keep, order}),
          harness,
          data.listings,
          config.minify,
        ),
        {
          harness,
          limits: data.listings,
          strategy: data.strategy,
          order,
          keep,
          defer: deferMatch(config),
          minify: config.minify,
        },
      )
    : null
  const compiled = listed ? skillFeatureWarnings(listed.units) : units

  const components: ManifestComponent[] = compiled
    .map(({id, status, reasons, diagnostics}) => ({
      id,
      status,
      reasons,
      cost: listed?.costs.get(id) ?? null,
      diagnostics,
    }))
    .sort((a, b) => compareIds(a.id, b.id))
  const byPlugin = Map.groupBy(compiled, (unit) => unit.plugin)
  return {
    packages: input.packages.map((pkg) => {
      const original = pkg.components[harness]
      const mine = byPlugin.get(pkg.manifest.name) ?? []
      // Compared by bytes: a pass may rebuild a component that comes out identical, and only a byte change may stamp
      // the emitted version (§5).
      const final = mine.map((unit, index) =>
        sameBytes(unit.component, original[index]) ? original[index] : unit.component,
      )
      const changed = mine.some((unit, index) => !unit.emit || final[index] !== original[index])
      if (!changed) return {pkg, changed}
      const emitted = final.filter((_component, index) => mine[index].emit)
      return {pkg: {...pkg, components: {...pkg.components, [harness]: emitted}}, changed}
    }),
    links,
    components,
    diagnostics: data
      ? [
          ...configDiagnostics(
            config,
            compiled.map((unit) => unit.id),
          ),
          ...listed!.diagnostics,
        ]
      : [],
    budget: listed?.budget ?? UNPRICED_BUDGET,
    stored: compiled
      .filter((unit) => unit.status === COMPILE_STATUSES.DEFERRED && !unit.emit)
      .map(({id, plugin, component}) => ({id, plugin, component})),
  }
}

/** The listing usage of a unit no budget pass priced: a harness without compile support. */
export const UNPRICED_BUDGET: Readonly<Record<ListingId, ListingBudget>> = {
  skills: {used: 0, limit: null, measuredCap: null},
  agents: {used: 0, limit: null, measuredCap: null},
}
