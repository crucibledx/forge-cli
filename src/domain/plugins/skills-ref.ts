import {parse} from 'yaml'

/**
 * The Agent Skills reference validator (`skills-ref`, agentskills/agentskills `skills-ref/src/skills_ref/validator.py`
 * and `parser.py` at 547831f), ported rule for rule with its messages. Frontmatter parses with the failsafe schema,
 * so every scalar is a string, as `strictyaml` reads it there.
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
  let metadata: unknown
  try {
    metadata = parse(parts[1], {schema: 'failsafe'})
  } catch (error) {
    return {error: `Invalid YAML in frontmatter: ${error instanceof Error ? error.message : String(error)}`}
  }
  if (typeof metadata !== 'object' || metadata === null || Array.isArray(metadata))
    return {error: 'SKILL.md frontmatter must be a YAML mapping'}
  return {metadata: metadata as Record<string, unknown>}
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
