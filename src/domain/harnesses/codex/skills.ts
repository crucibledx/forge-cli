import {parse} from 'yaml'

/** Codex's `MAX_NAME_LEN` (`codex-rs/skills/src/parser.rs`, rust-v0.179.0). */
export const CODEX_SKILL_NAME_MAX = 64

export const CODEX_SKILL_PROBLEMS = {
  NO_FRONTMATTER: 'no frontmatter',
  INVALID_YAML: 'frontmatter is not valid YAML',
  NAME_TOO_LONG: `name is over ${CODEX_SKILL_NAME_MAX} characters`,
  NO_DESCRIPTION: 'no description',
} as const
export type CodexSkillProblem = (typeof CODEX_SKILL_PROBLEMS)[keyof typeof CODEX_SKILL_PROBLEMS]

const isDelimiter = (line: string) => line.trim() === '---'

/** Codex's `extract_frontmatter`: a `---` first line, at least one line, then a closing `---`. */
function frontmatterOf(content: string): string | null {
  // Rust's `str::trim` keeps U+FEFF, which JavaScript's `trim` removes, so Codex finds no frontmatter after a BOM.
  if (content.startsWith('\uFEFF')) return null
  const lines = content.split(/\r?\n/)
  if (!isDelimiter(lines[0] ?? '')) return null
  const end = lines.findIndex((line, index) => index > 0 && isDelimiter(line))
  return end > 1 ? lines.slice(1, end).join('\n') : null
}

/**
 * Codex's `repair_frontmatter_scalar_fields`, simplified: a plain scalar holding `: ` (prose such as
 * `description: Build for AWS: ECS`) is quoted, so Codex accepts what strict YAML rejects.
 */
function repaired(frontmatter: string): string {
  return frontmatter
    .split('\n')
    .map((line) => {
      const match = /^(\s*[^\s:#][^:]*):(\s+)(\S.*)$/.exec(line)
      if (!match) return line
      const [, key, space, value] = match
      if (/^['"|>]/.test(value) || !/:\s/.test(value)) return line
      return `${key}:${space}'${value.replaceAll("'", "''")}'`
    })
    .join('\n')
}

function parseMapping(frontmatter: string): Record<string, unknown> | null {
  for (const text of [frontmatter, repaired(frontmatter)]) {
    try {
      const value: unknown = parse(text)
      if (typeof value === 'object' && value !== null && !Array.isArray(value)) return value as Record<string, unknown>
    } catch {
      // Try the repaired text, as Codex does.
    }
  }
  return null
}

const singleLine = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value).split(/\s+/).filter(Boolean).join(' ') : ''

/**
 * Why Codex 0.179.0 skips a skill (`parse_skill_frontmatter_metadata`), or null when it loads it. `directory` is the
 * skill folder's name, Codex's default name when the frontmatter sets none.
 */
export function codexSkillProblem(content: string, directory: string): CodexSkillProblem | null {
  const frontmatter = frontmatterOf(content)
  if (frontmatter === null) return CODEX_SKILL_PROBLEMS.NO_FRONTMATTER
  const metadata = parseMapping(frontmatter)
  if (metadata === null) return CODEX_SKILL_PROBLEMS.INVALID_YAML
  const name = singleLine(metadata.name) || directory
  if ([...name].length > CODEX_SKILL_NAME_MAX) return CODEX_SKILL_PROBLEMS.NAME_TOO_LONG
  return singleLine(metadata.description) ? null : CODEX_SKILL_PROBLEMS.NO_DESCRIPTION
}
