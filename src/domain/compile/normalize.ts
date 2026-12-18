import {COMPONENT_KINDS as K} from '../harnesses/types'
import {applyMatcherPlans, planMatchers, toolList, toolName} from '../plugins/dialect'
import type {PluginHarnessId} from '../plugins/types'
import {VENDOR_NAMESPACES} from '../plugins/types'
import {editFrontmatter, firstBodyLine} from './frontmatter'
import type {DialectTable, NormalizeTable} from './harness-data'
import {primaryFile, splitFrontmatter} from './link'
import type {CompileDiagnostic, DiagnosticCode, UnitComponent} from './types'
import {COMPILE_STATUSES, DIAGNOSTIC_CODES as D} from './types'

type Warn = (code: DiagnosticCode, message: string) => void
type Edits = Record<string, string | string[]>
/** Frontmatter edits, with the denied tools they remove from `tools`. */
interface AgentEdits {
  edits: Edits
  removed: string[]
}

const decoder = new TextDecoder()
const encoder = new TextEncoder()

/** A key that is absent, null or blank; any other value is the author's, even one the harness may not accept. */
const missing = (value: unknown) =>
  value === undefined || value === null || (typeof value === 'string' && !value.trim())

/** Droid's tool categories: a `tools` string naming one is already Droid's own form. */
const TOOL_CATEGORIES = new Set(['read-only', 'edit', 'execute', 'web', 'mcp'])

const UNMAPPED = 'no listed tool maps to a tool of this harness; an empty tools list would allow every tool'
const ALL_DENIED = 'every listed tool is denied by disallowedTools; an empty tools list would allow every tool'

/**
 * An agent's `tools` through `lookup`. Claude Code applies `disallowedTools` before `tools`, so denied tools leave
 * the list before it is mapped (spec 0006 §5). Returns the edit, or the reason the agent is `invalid` when no tool is
 * left: an empty list would allow every tool.
 */
function mapTools(
  data: Record<string, unknown>,
  lookup: (tool: string) => readonly string[] | undefined,
  warn: Warn,
): AgentEdits | string {
  const denied = [...new Set(toolList(data.disallowedTools).map(toolName))]
  const listed = toolList(data.tools)
  const allowed = listed.filter((tool) => !denied.includes(toolName(tool)))
  if (!allowed.length) return ALL_DENIED
  const mapped = [...new Set(allowed.flatMap((tool) => lookup(tool) ?? []))]
  if (!mapped.length) return UNMAPPED
  const removed = denied.filter((name) => listed.some((tool) => toolName(tool) === name))
  const dropped = allowed.filter((tool) => !lookup(tool))
  if (typeof data.tools !== 'string' && mapped.join() === listed.join()) return {edits: {}, removed}
  warn(
    D.TOOLS_MAPPED,
    `tools mapped to ${mapped.join(', ')}` +
      (removed.length ? `; removed ${removed.join(', ')} (disallowedTools)` : '') +
      (dropped.length ? `; dropped ${dropped.join(', ')} (no tool of the same reach)` : ''),
  )
  return {edits: {tools: mapped}, removed}
}

const withEdits = (edits: Edits, mapped: AgentEdits | string) =>
  typeof mapped === 'string' ? mapped : {...mapped, edits: {...edits, ...mapped.edits}}

/** Spec 0005 §3 model and tool mapping for an agent without a dialect, or a Claude Code agent reaching Droid. */
function mapAgent(data: Record<string, unknown>, table: NormalizeTable, warn: Warn): AgentEdits | string {
  const edits: Edits = {}
  if (table.modelAliases && typeof data.model === 'string' && table.modelAliases.includes(data.model)) {
    edits.model = 'inherit'
    warn(D.MODEL_MAPPED, `model "${data.model}" is a Claude Code alias; set to inherit`)
  }
  const tools = table.tools
  if (!tools) return {edits, removed: []}
  if (data.tools === undefined || data.tools === null) {
    const denied = [...new Set(toolList(data.disallowedTools).map(toolName))]
    if (denied.length)
      warn(D.DENY_LIST_IGNORED, `disallowedTools ${denied.join(', ')} not enforced: Droid has no deny list`)
    return {edits, removed: []}
  }
  if (typeof data.tools === 'string' && TOOL_CATEGORIES.has(data.tools.trim())) return {edits, removed: []}
  return withEdits(
    edits,
    mapTools(data, (tool) => (Object.hasOwn(tools, tool) ? [tools[tool]] : undefined), warn),
  )
}

/** Spec 0006 §5: an agent written in another harness's dialect, through that dialect's table. */
function mapDialectAgent(
  data: Record<string, unknown>,
  dialect: DialectTable,
  harness: PluginHarnessId,
  warn: Warn,
): AgentEdits | string {
  const edits: Edits = {}
  const {models, tools} = dialect
  const model = data.model
  if (
    models &&
    typeof model === 'string' &&
    !models.names.includes(model) &&
    !models.prefixes.some((prefix) => model.startsWith(prefix))
  ) {
    edits.model = 'inherit'
    warn(D.MODEL_MAPPED, `model "${model}" is not a ${harness} model; set to inherit`)
  }
  if (!tools || data.tools === undefined || data.tools === null) return {edits, removed: []}
  return withEdits(
    edits,
    mapTools(data, (tool) => (Object.hasOwn(tools, tool) ? tools[tool] : undefined), warn),
  )
}

const uneditable = (unit: UnitComponent, message: string): UnitComponent => ({
  ...unit,
  diagnostics: [...unit.diagnostics, {code: D.FRONTMATTER_INVALID, severity: 'warning', message}],
})

const invalidUnit = (unit: UnitComponent, diagnostics: CompileDiagnostic[], reason: string): UnitComponent => ({
  ...unit,
  status: COMPILE_STATUSES.INVALID,
  reasons: [...unit.reasons, reason],
  diagnostics: [...unit.diagnostics, ...diagnostics, {code: D.TOOLS_UNMAPPED, severity: 'error', message: reason}],
  emit: false,
})

/** The dialect table for a component written for another harness, when this harness has one. */
const dialectOf = (unit: UnitComponent, table: NormalizeTable, harness: PluginHarnessId) => {
  const {dialect} = unit.component
  return dialect && dialect !== harness ? table.dialects[dialect] : undefined
}

/**
 * Spec 0006 §5: the matchers of a hooks file written in another harness's dialect, rewritten by targeted edit, and
 * a group left with no tool removed. Each change is a diagnostic.
 */
function normalizeHooks(unit: UnitComponent, table: NormalizeTable, harness: PluginHarnessId): UnitComponent {
  const dialect = dialectOf(unit, table, harness)
  const {component} = unit
  const file = component.files.find((candidate) => candidate.path === `${component.root}/hooks.json`)
  if (!dialect || !file) return unit
  const text = decoder.decode(file.content)
  let document: unknown
  try {
    document = JSON.parse(text)
  } catch {
    return unit
  }
  const plans = planMatchers(document, dialect, component.dialect!, harness)
  if (!plans.length) return unit
  const content = encoder.encode(applyMatcherPlans(text, plans))
  return {
    ...unit,
    component: {...component, files: component.files.map((each) => (each === file ? {...each, content} : each))},
    diagnostics: [
      ...unit.diagnostics,
      ...plans.map(({name, to}): CompileDiagnostic => ({
        code: D.TOOLS_MAPPED,
        severity: 'warning',
        message:
          to === null
            ? `hook ${name}: no listed tool has a ${harness} counterpart; group not delivered`
            : `hook ${name}: matcher mapped to ${to}`,
      })),
    ],
  }
}

function normalizeOne(unit: UnitComponent, table: NormalizeTable, harness: PluginHarnessId): UnitComponent {
  const {kind, name} = unit.component
  if (kind === K.HOOK) return normalizeHooks(unit, table, harness)
  const file = kind === K.SKILL || kind === K.AGENT ? primaryFile(unit.component) : undefined
  if (!file) return unit
  const {data, body, invalid} = splitFrontmatter(file.content)
  const diagnostics: CompileDiagnostic[] = []
  const warn: Warn = (code, message) => diagnostics.push({code, severity: 'warning', message})
  // Its keys cannot be read, so filling one could overwrite what the author wrote.
  if (invalid) return uneditable(unit, 'frontmatter is not a plain YAML mapping; left as is')
  let edits: Edits = {}
  if (kind === K.SKILL && table.fillSkillName && missing(data.name)) {
    edits.name = name
    warn(D.NAME_ADDED, `added name "${name}" from the directory name`)
  }
  if (missing(data.description)) {
    const line = firstBodyLine(body)
    if (table.fillDescription && line) {
      edits.description = line
      warn(D.DESCRIPTION_ADDED, 'added description from the first body line')
    } else warn(D.DESCRIPTION_MISSING, 'no description')
  } else if (typeof data.description !== 'string')
    warn(D.DESCRIPTION_MISSING, 'description is not a string; left as is')
  // A component from the harness's own extension folder, or a native file in its format, is written for it already.
  const native = unit.component.origin === VENDOR_NAMESPACES[harness] || unit.component.dialect === harness
  const dialect = dialectOf(unit, table, harness)
  const mapped =
    kind !== K.AGENT || native
      ? {edits: {}, removed: []}
      : dialect?.tools
        ? mapDialectAgent(data, dialect, harness, warn)
        : mapAgent(data, table, warn)
  if (typeof mapped === 'string') return invalidUnit(unit, diagnostics, mapped)
  edits = {...edits, ...mapped.edits}
  if (!Object.keys(edits).length)
    return diagnostics.length ? {...unit, diagnostics: [...unit.diagnostics, ...diagnostics]} : unit
  const component = editFrontmatter(unit.component, file, edits)
  // Left as is, the agent would keep tools its deny list removes, and the target has no deny list to stop them.
  if (!component && mapped.removed.length)
    return invalidUnit(
      unit,
      diagnostics,
      `disallowedTools ${mapped.removed.join(', ')} cannot be removed from tools without changing other frontmatter ` +
        'bytes; delivered as is, the agent would be granted them',
    )
  if (!component) return uneditable(unit, 'frontmatter cannot be edited without changing other bytes; left as is')
  return {...unit, component, diagnostics: [...unit.diagnostics, ...diagnostics]}
}

/**
 * The normalize pass (spec 0005 §3, spec 0006 §5): applies the harness's normalize table to skills and agents, and
 * its dialect tables to components written for another harness. Every edit is targeted, with a diagnostic; bodies
 * are never touched, no `model:` is added, and an agent's tools only narrow.
 */
export function normalize(units: readonly UnitComponent[], table: NormalizeTable, harness: PluginHarnessId) {
  return units.map((unit) => normalizeOne(unit, table, harness))
}
