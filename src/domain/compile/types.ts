import type {PluginComponent, PluginHarnessId, PluginPackage, PluginScope} from '../plugins/types'
import type {CompileInputPart} from './inputs'
import type {ListingId} from './listing'

export const COMPILE_STATUSES = {LISTED: 'listed', DEFERRED: 'deferred', PRUNED: 'pruned', INVALID: 'invalid'} as const
export type CompileStatus = (typeof COMPILE_STATUSES)[keyof typeof COMPILE_STATUSES]

/**
 * The closed diagnostic code table (docs/schemas/compile-manifest.v1.json). Each pass adds its codes here and to the
 * schema in the same PR.
 */
export const DIAGNOSTIC_CODES = {
  LINK_UNRESOLVED: 'link-unresolved',
  FRONTMATTER_INVALID: 'frontmatter-invalid',
  NAME_ADDED: 'name-added',
  DESCRIPTION_ADDED: 'description-added',
  DESCRIPTION_MISSING: 'description-missing',
  MODEL_MAPPED: 'model-mapped',
  TOOLS_MAPPED: 'tools-mapped',
  TOOLS_UNMAPPED: 'tools-unmapped',
  DENY_LIST_IGNORED: 'deny-list-ignored',
  DUPLICATE: 'duplicate',
  NEAR_DUPLICATE: 'near-duplicate',
  DESCRIPTION_OVER_CAP: 'description-over-cap',
  DESCRIPTION_MINIFIED: 'description-minified',
  DESCRIPTION_SHRUNK: 'description-shrunk',
  BUDGET_OVERFLOW: 'budget-overflow',
  KEEP_OVER_BUDGET: 'keep-over-budget',
  KEEP_OVER_DEFER: 'keep-over-defer',
  DEFER_IGNORED: 'defer-ignored',
  CONFIG_UNMATCHED: 'config-unmatched',
  TRIGGERS_INVALID: 'triggers-invalid',
  REDUCED_FEATURES: 'reduced-features',
} as const
export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[keyof typeof DIAGNOSTIC_CODES]

export interface CompileDiagnostic {
  code: DiagnosticCode
  severity: 'error' | 'warning'
  message: string
}

/** One manifest row: a component of the unit with its compile outcome. */
export interface ManifestComponent {
  /** `<plugin>/<kind>/<name>`, stable across scopes and machines. */
  id: string
  status: CompileStatus
  reasons: string[]
  /** What its listing entry costs in characters, hidden or not; null for a kind the harness does not list. */
  cost: number | null
  diagnostics: CompileDiagnostic[]
}

/** The manifest document sync writes to `.crucible/compile/<harness>.json` (spec 0005 §5). */
export interface CompileManifest {
  schema: 1
  harness: PluginHarnessId
  scope: PluginScope
  enabled: boolean
  compiler: number
  /** `sha256:…` over the compile inputs (spec 0005 §5). */
  inputs: string
  /** The per-part hashes `inputs` covers, so a later sync can name the input that changed even when the lock's
   * plugin entries moved on while this harness was disabled. */
  inputParts: Record<CompileInputPart, string>
  components: ManifestComponent[]
  /** Diagnostics about the unit rather than one component, such as a `compile.keep` entry that matches nothing. */
  diagnostics: CompileDiagnostic[]
  /** Per listing: the characters forge's listed entries use, the budget (null: off) and the measured cap. */
  budget: Record<ListingId, ListingBudget>
  /** Profile evidence; null until issue 7. */
  profile: unknown | null
  /** The lock's `variants[<harness>]` this compile produced. */
  variant: string
}

/** A component of the unit as the passes see it: its current (possibly edited) definition and its outcome so far. */
export interface UnitComponent {
  /** `<plugin>/<kind>/<name>` */
  id: string
  plugin: string
  component: PluginComponent
  status: CompileStatus
  reasons: string[]
  diagnostics: CompileDiagnostic[]
  /** False when the component leaves its plugin: `invalid`, or a Claude rule file emitted once. */
  emit: boolean
}

/** A package after compile, with whether compile changed any byte of its output for the harness. */
export interface CompiledPackage {
  pkg: PluginPackage
  changed: boolean
}

export interface ListingBudget {
  used: number
  limit: number | null
  measuredCap: number | null
}

export interface CompileResult {
  packages: CompiledPackage[]
  /** Dependency edges from the link pass: component id → the ids it depends on, sorted. */
  links: Record<string, string[]>
  components: ManifestComponent[]
  diagnostics: CompileDiagnostic[]
  budget: Record<ListingId, ListingBudget>
  /**
   * Skills deferred under the `store` strategy: left out of their plugin, so the guardian store is their only
   * destination (spec 0005 §5).
   */
  stored: Array<{id: string; plugin: string; component: PluginComponent}>
}
