import {COMPONENT_KINDS as K} from '../harnesses/types'
import {primaryFile, splitFrontmatter} from './link'
import type {CompileDiagnostic, UnitComponent} from './types'
import {COMPILE_STATUSES, DIAGNOSTIC_CODES as D} from './types'

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/**
 * A skill's `metadata.triggers` (spec 0005 §3): a comma-separated string, split and trimmed. Agent Skills types
 * `metadata` as a string map, so any other value is `invalid` and ignored. Triggers feed the guardian router and the
 * profile matcher; they never enter an emitted description.
 */
export function skillTriggers(frontmatter: Record<string, unknown>): {triggers: string[]; invalid: boolean} {
  const metadata = frontmatter.metadata
  if (!isMap(metadata) || !Object.hasOwn(metadata, 'triggers')) return {triggers: [], invalid: false}
  if (typeof metadata.triggers !== 'string') return {triggers: [], invalid: true}
  return {
    triggers: metadata.triggers
      .split(',')
      .map((trigger) => trigger.trim())
      .filter(Boolean),
    invalid: false,
  }
}

/** Skill features a skill read through the guardian loses (spec 0005 §3), each with how to spot it. */
const REDUCED_FEATURES: ReadonlyArray<{name: string; uses: (data: Record<string, unknown>, body: string) => boolean}> =
  [
    {name: 'allowed-tools', uses: (data) => data['allowed-tools'] !== undefined && data['allowed-tools'] !== null},
    {name: 'context: fork', uses: (data) => data.context === 'fork'},
    {name: '$ARGUMENTS', uses: (_data, body) => body.includes('$ARGUMENTS')},
    {name: '${CLAUDE_SKILL_DIR}', uses: (_data, body) => body.includes('${CLAUDE_SKILL_DIR}')},
    {name: '! injection', uses: (_data, body) => /!`[^`\n]+`/.test(body)},
  ]

const isDuplicate = (unit: UnitComponent) => unit.diagnostics.some((diagnostic) => diagnostic.code === D.DUPLICATE)

/**
 * Skill warnings that need the final statuses: a `metadata.triggers` that is not a string, and, for each skill
 * deferred into the guardian's reach (not as a duplicate, which the guardian does not index), the skill features it
 * loses when read through the guardian.
 */
export function skillFeatureWarnings(units: readonly UnitComponent[]): UnitComponent[] {
  return units.map((unit) => {
    if (unit.component.kind !== K.SKILL) return unit
    const file = primaryFile(unit.component)
    if (!file) return unit
    const {data, body, invalid} = splitFrontmatter(file.content)
    if (invalid) return unit
    const diagnostics: CompileDiagnostic[] = []
    if (skillTriggers(data).invalid)
      diagnostics.push({
        code: D.TRIGGERS_INVALID,
        severity: 'warning',
        message: 'metadata.triggers is not a comma-separated string; ignored',
      })
    if (unit.status === COMPILE_STATUSES.DEFERRED && !isDuplicate(unit)) {
      const lost = REDUCED_FEATURES.filter((feature) => feature.uses(data, body)).map((feature) => feature.name)
      if (lost.length)
        diagnostics.push({
          code: D.REDUCED_FEATURES,
          severity: 'warning',
          message: `read through the guardian, this skill loses ${lost.join(', ')}`,
        })
    }
    return diagnostics.length ? {...unit, diagnostics: [...unit.diagnostics, ...diagnostics]} : unit
  })
}
