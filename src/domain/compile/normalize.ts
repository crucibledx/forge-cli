import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginHarnessId} from '../plugins/types'
import {VENDOR_NAMESPACES} from '../plugins/types'
import {editFrontmatter, firstBodyLine} from './frontmatter'
import type {NormalizeTable} from './harness-data'
import {primaryFile, splitFrontmatter} from './link'
import type {CompileDiagnostic, DiagnosticCode, UnitComponent} from './types'
import {COMPILE_STATUSES, DIAGNOSTIC_CODES as D} from './types'

/** A key that is absent, null or blank; any other value is the author's, even one the harness may not accept. */
const missing = (value: unknown) =>
  value === undefined || value === null || (typeof value === 'string' && !value.trim())

/** Droid's tool categories: a `tools` string naming one is already Droid's own form. */
const TOOL_CATEGORIES = new Set(['read-only', 'edit', 'execute', 'web', 'mcp'])

/** A comma-separated tools string split at top-level commas: a scoped entry such as `Agent(a, b)` stays one entry. */
function splitTools(text: string): string[] {
  const entries: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '(') depth++
    else if (text[index] === ')') depth = Math.max(0, depth - 1)
    else if (text[index] === ',' && depth === 0) {
      entries.push(text.slice(start, index))
      start = index + 1
    }
  }
  return [...entries, text.slice(start)]
}

/** Claude Code writes `tools` as a comma-separated string or a list. */
const toolList = (value: unknown): string[] =>
  (Array.isArray(value) ? value.map(String) : splitTools(String(value))).map((tool) => tool.trim()).filter(Boolean)

/** A tool entry's name: a deny entry with a specifier (`Bash(git push *)`) denies the whole tool. */
const toolName = (entry: string) => entry.replace(/\(.*$/s, '').trim()

const UNMAPPED = 'no listed tool maps to a tool of this harness; an empty tools list would allow every tool'
const ALL_DENIED = 'every listed tool is denied by disallowedTools; an empty tools list would allow every tool'

/**
 * Model and tool mapping for an agent: `model` alias to `inherit`, `tools` through the harness's tool table. Claude
 * Code applies `disallowedTools` before `tools` and the target has no deny list, so denied tools leave the list
 * before it is mapped (spec 0006 §5). Returns the frontmatter edits, or the reason the agent is `invalid` when no
 * tool is left: an empty list would allow every tool.
 */
function mapAgent(
  data: Record<string, unknown>,
  table: NormalizeTable,
  warn: (code: DiagnosticCode, message: string) => void,
): {edits: Record<string, string | string[]>; removed: string[]} | string {
  const edits: Record<string, string | string[]> = {}
  if (table.modelAliases && typeof data.model === 'string' && table.modelAliases.includes(data.model)) {
    edits.model = 'inherit'
    warn(D.MODEL_MAPPED, `model "${data.model}" is a Claude Code alias; set to inherit`)
  }
  const tools = table.tools
  if (!tools) return {edits, removed: []}
  const denied = missing(data.disallowedTools) ? [] : [...new Set(toolList(data.disallowedTools).map(toolName))]
  if (data.tools === undefined || data.tools === null) {
    if (denied.length)
      warn(D.DENY_LIST_IGNORED, `disallowedTools ${denied.join(', ')} not enforced: Droid has no deny list`)
    return {edits, removed: []}
  }
  if (typeof data.tools === 'string' && TOOL_CATEGORIES.has(data.tools.trim())) return {edits, removed: []}
  const listed = toolList(data.tools)
  const allowed = listed.filter((tool) => !denied.includes(toolName(tool)))
  if (!allowed.length) return ALL_DENIED
  const mapped = [...new Set(allowed.flatMap((tool) => (Object.hasOwn(tools, tool) ? [tools[tool]] : [])))]
  if (!mapped.length) return UNMAPPED
  const removed = denied.filter((name) => listed.some((tool) => toolName(tool) === name))
  const dropped = allowed.filter((tool) => !Object.hasOwn(tools, tool))
  if (typeof data.tools === 'string' || mapped.join() !== listed.join()) {
    edits.tools = mapped
    warn(
      D.TOOLS_MAPPED,
      `tools mapped to ${mapped.join(', ')}` +
        (removed.length ? `; removed ${removed.join(', ')} (disallowedTools)` : '') +
        (dropped.length ? `; dropped ${dropped.join(', ')} (no tool of the same reach)` : ''),
    )
  }
  return {edits, removed}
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

function normalizeOne(unit: UnitComponent, table: NormalizeTable, harness: PluginHarnessId): UnitComponent {
  const {kind, name} = unit.component
  const file = kind === K.SKILL || kind === K.AGENT ? primaryFile(unit.component) : undefined
  if (!file) return unit
  const {data, body, invalid} = splitFrontmatter(file.content)
  const diagnostics: CompileDiagnostic[] = []
  const warn = (code: DiagnosticCode, message: string) => diagnostics.push({code, severity: 'warning', message})
  // Its keys cannot be read, so filling one could overwrite what the author wrote.
  if (invalid) return uneditable(unit, 'frontmatter is not a plain YAML mapping; left as is')
  let edits: Record<string, string | string[]> = {}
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
  const mapped = kind === K.AGENT && !native ? mapAgent(data, table, warn) : {edits: {}, removed: []}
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
 * The normalize pass (spec 0005 §3): applies the harness's normalize table to skills and agents. Every edit is a
 * targeted frontmatter edit with a diagnostic; bodies are never touched, no `model:` is added, and an agent's tools
 * only narrow.
 */
export function normalize(units: readonly UnitComponent[], table: NormalizeTable, harness: PluginHarnessId) {
  return units.map((unit) => normalizeOne(unit, table, harness))
}
