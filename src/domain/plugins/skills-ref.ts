import type {Node} from 'yaml'
import {isAlias, isCollection, isMap, LineCounter, parseDocument, visit} from 'yaml'

/**
 * The Agent Skills reference validator (`skills-ref`, agentskills/agentskills `skills-ref/src/skills_ref/validator.py`
 * and `parser.py` at 547831f), ported rule for rule with its messages. Frontmatter parses as `strictyaml.load`
 * (1.7.3) reads it: every scalar is a string, and flow style, anchors, aliases, tags, duplicate keys and sibling
 * mappings at different indents are rejected with strictyaml's messages.
 */
export const SKILL_NAME_MAX = 64
export const SKILL_DESCRIPTION_MAX = 1024
export const SKILL_COMPATIBILITY_MAX = 500
const ALLOWED_FIELDS = ['allowed-tools', 'compatibility', 'description', 'license', 'metadata', 'name']

/** Python `len`: code points, not UTF-16 units. */
const length = (text: string) => [...text].length

export function parseSkillFrontmatter(content: string): {metadata: Record<string, unknown>} | {error: string} {
  if (!content.startsWith('---')) return {error: 'SKILL.md must start with YAML frontmatter (---)'}
  const parts = content.split('---')
  if (parts.length < 3) return {error: 'SKILL.md frontmatter not properly closed with ---'}
  const lines = new LineCounter()
  const document = parseDocument(parts[1], {schema: 'failsafe', uniqueKeys: false, lineCounter: lines})
  const problem = document.errors[0]?.message ?? strictProblem(document.contents, lines)
  if (problem) return {error: `Invalid YAML in frontmatter: ${problem}`}
  const metadata: unknown = document.toJS()
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata))
    return {error: 'SKILL.md frontmatter must be a YAML mapping'}
  return {metadata: metadata as Record<string, unknown>}
}

const STRICT = {
  flow: "Found ugly disallowed JSONesque flow mapping (surround with ' and ' to make text appear literally)",
  anchor: "Found confusing disallowed anchor token (surround with ' and ' to make text appear literally)",
  tag: 'Found disallowed tag tokens (do not specify types in markup)',
  alias: (name: string) => `found undefined alias '${name}'`,
  duplicate: (key: unknown) => `Duplicate key '${String(key)}' found`,
  indent: 'Found mapping with indentation inconsistent with previous mapping',
}

/**
 * strictyaml's scanner rejects flow, anchor and tag tokens in source order while the document is read; its
 * constructor then rejects duplicate keys and, within one mapping, nested mappings that start at different columns.
 */
function strictProblem(root: Node | null, lines: LineCounter): string | null {
  let problem: string | null = null
  const mappings: Node[] = []
  visit(root, {
    Node(_, node) {
      // Every anchor is refused, so any alias that is reached names one that was never set.
      if (isAlias(node)) problem = STRICT.alias(node.source)
      else if (node.tag) problem = STRICT.tag
      else if (node.anchor) problem = STRICT.anchor
      else if (isCollection(node) && node.flow) problem = STRICT.flow
      else if (isMap(node)) mappings.push(node)
      return problem ? visit.BREAK : undefined
    },
  })
  if (problem) return problem
  for (const mapping of mappings) {
    if (!isMap(mapping)) continue
    const keys = new Set<unknown>()
    for (const {key} of mapping.items) {
      const value = (key as {value?: unknown} | null)?.value ?? key
      if (keys.has(value)) return STRICT.duplicate(value)
      keys.add(value)
    }
    const columns = mapping.items.flatMap(({value}) => (isMap(value) ? [lines.linePos(value.range![0]).col] : []))
    if (columns.some((column) => column !== columns[0])) return STRICT.indent
  }
  return null
}

function validateName(value: unknown, directory: string | undefined): string[] {
  if (typeof value !== 'string' || !value.trim()) return ["Field 'name' must be a non-empty string"]
  const name = value.trim().normalize('NFKC')
  const errors: string[] = []
  if (length(name) > SKILL_NAME_MAX)
    errors.push(`Skill name '${name}' exceeds ${SKILL_NAME_MAX} character limit (${length(name)} chars)`)
  if (name !== name.toLowerCase()) errors.push(`Skill name '${name}' must be lowercase`)
  if (name.startsWith('-') || name.endsWith('-')) errors.push('Skill name cannot start or end with a hyphen')
  if (name.includes('--')) errors.push('Skill name cannot contain consecutive hyphens')
  if (!/^[\p{L}\p{N}-]*$/u.test(name))
    errors.push(`Skill name '${name}' contains invalid characters. Only letters, digits, and hyphens are allowed.`)
  if (directory !== undefined && directory.normalize('NFKC') !== name)
    errors.push(`Directory name '${directory}' must match skill name '${name}'`)
  return errors
}

function validateDescription(value: unknown): string[] {
  if (typeof value !== 'string' || !value.trim()) return ["Field 'description' must be a non-empty string"]
  return length(value) > SKILL_DESCRIPTION_MAX
    ? [`Description exceeds ${SKILL_DESCRIPTION_MAX} character limit (${length(value)} chars)`]
    : []
}

function validateCompatibility(value: unknown): string[] {
  if (typeof value !== 'string') return ["Field 'compatibility' must be a string"]
  return length(value) > SKILL_COMPATIBILITY_MAX
    ? [`Compatibility exceeds ${SKILL_COMPATIBILITY_MAX} character limit (${length(value)} chars)`]
    : []
}

/** `validate_metadata`: `directory`, when given, is the skill directory's name, which must equal `name`. */
export function validateSkillMetadata(metadata: Record<string, unknown>, directory?: string): string[] {
  const errors: string[] = []
  const extra = Object.keys(metadata)
    .filter((key) => !ALLOWED_FIELDS.includes(key))
    .sort()
  if (extra.length)
    errors.push(
      `Unexpected fields in frontmatter: ${extra.join(', ')}. Only [${ALLOWED_FIELDS.map((f) => `'${f}'`).join(', ')}] are allowed.`,
    )
  if (!('name' in metadata)) errors.push('Missing required field in frontmatter: name')
  else errors.push(...validateName(metadata.name, directory))
  if (!('description' in metadata)) errors.push('Missing required field in frontmatter: description')
  else errors.push(...validateDescription(metadata.description))
  if ('compatibility' in metadata) errors.push(...validateCompatibility(metadata.compatibility))
  return errors
}

/** `validate` on a SKILL.md's content; an empty list means valid. */
export function validateSkill(content: string, directory?: string): string[] {
  const parsed = parseSkillFrontmatter(content)
  return 'error' in parsed ? [parsed.error] : validateSkillMetadata(parsed.metadata, directory)
}
