import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginHarnessId} from '../plugins/types'
import {editFrontmatter} from './frontmatter'
import type {DeferStrategy, ListingLimits} from './harness-data'
import {DEFER_STRATEGIES} from './harness-data'
import {primaryFile, splitFrontmatter} from './link'
import type {ListingId} from './listing'
import {entryCost, LISTING_DATA} from './listing'
import {cutAtWord} from './minify'
import {OVER_BUDGET} from './priority'
import type {CompileDiagnostic, ListingBudget, UnitComponent} from './types'
import {COMPILE_STATUSES, DIAGNOSTIC_CODES as D} from './types'

/** Agent descriptions shrink evenly to no less than this many characters (spec 0005 §3). */
export const AGENT_DESCRIPTION_FLOOR = 120
/** The reason a `store`-deferred skill carries (spec 0005 AC-13). */
export const STORE_REASON = 'store'

export interface BudgetOptions {
  harness: PluginHarnessId
  limits: Readonly<Record<ListingId, ListingLimits>>
  strategy: DeferStrategy
  order: (a: string, b: string) => number
  keep: (id: string) => boolean
  /** The `compile.defer` pattern an id matches, if any. */
  defer: (id: string) => string | undefined
}

export interface BudgetResult {
  units: UnitComponent[]
  budget: Record<ListingId, ListingBudget>
  /** Listing cost per component id; absent for kinds the harness does not list. */
  costs: Map<string, number>
  /** Unit-level warnings: `keep` alone over a budget, agents still over theirs at the floor. */
  diagnostics: CompileDiagnostic[]
}

const fmt = (count: number) => count.toLocaleString('en-US')
const warning = (code: CompileDiagnostic['code'], message: string): CompileDiagnostic => ({
  code,
  severity: 'warning',
  message,
})
const note = (unit: UnitComponent, diagnostic: CompileDiagnostic): UnitComponent => ({
  ...unit,
  diagnostics: [...unit.diagnostics, diagnostic],
})

function cost(unit: UnitComponent, harness: PluginHarnessId) {
  const file = primaryFile(unit.component)
  return file
    ? entryCost(harness, {kind: unit.component.kind, name: unit.component.name, content: file.content}, unit.plugin)
    : null
}

/**
 * Takes a component out of its listing (spec 0005 §5). A skill under `store` leaves its plugin for the guardian store;
 * everything else that can be hidden stays in its plugin with `disable-model-invocation: true`. A file whose
 * frontmatter cannot be edited stays listed with a warning.
 */
function deferUnit(unit: UnitComponent, reason: string, strategy: DeferStrategy): UnitComponent {
  if (strategy === DEFER_STRATEGIES.STORE && unit.component.kind === K.SKILL)
    return {...unit, status: COMPILE_STATUSES.DEFERRED, reasons: [...unit.reasons, reason, STORE_REASON], emit: false}
  const file = primaryFile(unit.component)
  const hidden = file && editFrontmatter(unit.component, file, {'disable-model-invocation': true})
  if (!hidden)
    return note(
      unit,
      warning(D.FRONTMATTER_INVALID, `${reason}, but its frontmatter cannot be edited to hide it; stays listed`),
    )
  return {...unit, component: hidden, status: COMPILE_STATUSES.DEFERRED, reasons: [...unit.reasons, reason]}
}

/**
 * Shrinks agent descriptions evenly (spec 0005 §3): the longest descriptions are cut to one common length, the
 * largest that fits the budget, and never below the floor. Agents have no hide flag, so none is removed.
 */
function shrinkAgents(
  units: Map<string, UnitComponent>,
  entries: Array<{id: string; cost: number; description: number}>,
  label: string,
  limit: number,
  diagnostics: CompileDiagnostic[],
) {
  const total = (length: number) =>
    entries.reduce((sum, entry) => sum + entry.cost - entry.description + Math.min(entry.description, length), 0)
  const longest = Math.max(0, ...entries.map((entry) => entry.description))
  if (total(longest) <= limit) return
  let [low, high] = [AGENT_DESCRIPTION_FLOOR, longest]
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (total(mid) <= limit) low = mid
    else high = mid - 1
  }
  const length = low
  for (const entry of entries) {
    if (entry.description <= length) continue
    const unit = units.get(entry.id)!
    const file = primaryFile(unit.component)!
    const description = splitFrontmatter(file.content).data.description
    if (typeof description !== 'string') continue
    const shrunk = editFrontmatter(unit.component, file, {description: cutAtWord(description, length)})
    units.set(
      entry.id,
      shrunk
        ? note(
            {...unit, component: shrunk},
            warning(D.DESCRIPTION_SHRUNK, `description cut to ${length} characters to fit the ${label} budget`),
          )
        : note(unit, warning(D.FRONTMATTER_INVALID, 'description over the agent budget cannot be edited; left as is')),
    )
  }
  if (total(length) > limit)
    diagnostics.push(
      warning(
        D.BUDGET_OVERFLOW,
        `the ${label} listing needs ${fmt(total(length))} characters with every description at ` +
          `${AGENT_DESCRIPTION_FLOOR}, over its ${fmt(limit)} budget by ${fmt(total(length) - limit)}`,
      ),
    )
}

/**
 * The defer and budget passes (spec 0005 §3). `compile.defer` matches leave the listing unless `keep` also matches
 * them. Then, for each listing whose harness data sets a budget, first-fit in priority order: `keep` matches are
 * always listed, an entry that does not fit is deferred and a smaller later one may still fit. A listing without a
 * hide flag (agents) instead has its descriptions shrunk evenly. Every listing gets its usage recorded.
 */
export function budget(input: readonly UnitComponent[], options: BudgetOptions): BudgetResult {
  const {harness, limits, strategy} = options
  const units = new Map(input.map((unit) => [unit.id, unit]))
  const entries = new Map<string, {listing: ListingId; cost: number; description: number; hidden: boolean}>()
  for (const unit of input) {
    const entry = cost(unit, harness)
    if (entry) entries.set(unit.id, entry)
  }
  const hides = (unit: UnitComponent, listing: ListingId) =>
    LISTING_DATA[harness][listing].kinds[unit.component.kind]?.hide === true
  // Entries the harness shows now: listed, emitted and not hidden by their own frontmatter.
  const showing = (id: string) => {
    const unit = units.get(id)!
    return unit.emit && unit.status === COMPILE_STATUSES.LISTED && !entries.get(id)!.hidden
  }

  for (const id of [...entries.keys()].sort(options.order)) {
    const pattern = options.defer(id)
    if (pattern === undefined || !showing(id)) continue
    const unit = units.get(id)!
    if (options.keep(id))
      units.set(
        id,
        note(unit, warning(D.KEEP_OVER_DEFER, `compile.defer \`${pattern}\` matches it, but compile.keep wins`)),
      )
    else if (!hides(unit, entries.get(id)!.listing))
      units.set(
        id,
        note(
          unit,
          warning(
            D.DEFER_IGNORED,
            `compile.defer \`${pattern}\` matches it, but this kind has no hide flag; stays listed`,
          ),
        ),
      )
    else units.set(id, deferUnit(unit, `matches compile.defer \`${pattern}\``, strategy))
  }

  const diagnostics: CompileDiagnostic[] = []
  const usage = {} as Record<ListingId, ListingBudget>
  for (const listing of Object.keys(LISTING_DATA[harness]) as ListingId[]) {
    const limit = limits[listing].budget
    const label = LISTING_DATA[harness][listing].label
    const members = () =>
      [...entries]
        .filter(([id, entry]) => entry.listing === listing && showing(id))
        .map(([id, entry]) => ({id, ...entry}))
        .sort((a, b) => options.order(a.id, b.id))
    const kinds = Object.values(LISTING_DATA[harness][listing].kinds)
    if (limit !== null && kinds.every((rules) => !rules.hide)) shrinkAgents(units, members(), label, limit, diagnostics)
    else if (limit !== null) {
      let used = 0
      const kept = members().filter((entry) => options.keep(entry.id))
      for (const entry of kept) used += entry.cost
      if (used > limit)
        diagnostics.push(
          warning(
            D.KEEP_OVER_BUDGET,
            `compile.keep alone needs ${fmt(used)} characters of the ${fmt(limit)}-character ${label} budget`,
          ),
        )
      for (const entry of members().filter((member) => !options.keep(member.id))) {
        if (used + entry.cost <= limit) {
          used += entry.cost
          continue
        }
        const reason = `${OVER_BUDGET}: costs ${fmt(entry.cost)} characters, ${fmt(Math.max(0, limit - used))} of the ${fmt(limit)}-character ${label} budget left`
        units.set(entry.id, deferUnit(units.get(entry.id)!, reason, strategy))
      }
    }
    const listed = members().map((entry) => cost(units.get(entry.id)!, harness)?.cost ?? 0)
    usage[listing] = {
      used: listed.reduce((sum, value) => sum + value, 0),
      limit,
      measuredCap: LISTING_DATA[harness][listing].measuredCap,
    }
  }
  const final = input.map((unit) => units.get(unit.id)!)
  const costs = new Map<string, number>()
  for (const unit of final) {
    const entry = cost(unit, harness)
    if (entry) costs.set(unit.id, entry.cost)
  }
  return {units: final, budget: usage, costs, diagnostics}
}
