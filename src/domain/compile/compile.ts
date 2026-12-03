import type {CompileConfig} from '../config/types'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginComponent, PluginHarnessId, PluginPackage, PluginScope} from '../plugins/types'
import {dedupe} from './dedupe'
import {setFrontmatter} from './frontmatter'
import type {CompileHarnessData} from './harness-data'
import {COMPILE_SUPPORT} from './harness-data'
import {linkComponents, primaryFile} from './link'
import {normalize} from './normalize'
import {keepMatcher, priorityOrder} from './priority'
import type {CompileResult, ManifestComponent, UnitComponent} from './types'
import {COMPILE_STATUSES} from './types'
import {compareIds} from './version'

const decoder = new TextDecoder('utf-8', {ignoreBOM: true})
const encoder = new TextEncoder()

const sameBytes = (a: PluginComponent, b: PluginComponent) =>
  a === b ||
  (a.files.length === b.files.length &&
    a.files.every((file, index) => Buffer.from(file.content).equals(Buffer.from(b.files[index].content))))

/**
 * A deferred skill stays in its plugin hidden from the model with `disable-model-invocation: true`, the documented
 * knob on both harnesses (spec 0005 §4, `flag` strategy). The `store` strategy arrives with the budget pass.
 */
function hideDeferred(unit: UnitComponent): UnitComponent {
  if (unit.status !== COMPILE_STATUSES.DEFERRED || unit.component.kind !== K.SKILL) return unit
  const file = primaryFile(unit.component)
  if (!file) return unit
  const content = encoder.encode(setFrontmatter(decoder.decode(file.content), {'disable-model-invocation': true}))
  const files = unit.component.files.map((entry) => (entry === file ? {...entry, content} : entry))
  return {...unit, component: {...unit.component, files}}
}

/**
 * The compile unit (spec 0005 §1): one compile per (harness, scope) over everything 0003 delivers to that
 * harness. Pure: no filesystem, process or network effects. Runs link → normalize → dedupe; profile, minify, budget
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
  const data = input.harnessData ?? COMPILE_SUPPORT[harness]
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
  const compiled = data
    ? dedupe(normalize(units, data.normalize, harness), {
        harness,
        keep: keepMatcher(config),
        order: priorityOrder(config, links),
      }).map(hideDeferred)
    : units

  const components: ManifestComponent[] = compiled
    .map(({id, status, reasons, diagnostics}) => ({id, status, reasons, cost: null, diagnostics}))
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
  }
}
