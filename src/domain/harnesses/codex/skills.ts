import type {Document, YAMLMap} from 'yaml'
import {isAlias, isMap, isScalar, parse, parseDocument, Scalar, visit} from 'yaml'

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

const parses = (text: string) => {
  try {
    parse(text)
    return true
  } catch {
    return false
  }
}

/** A `key: value` line split as Codex does: the value without its trailing `# comment`, which is kept apart. */
function scalarLine(line: string) {
  const colon = line.indexOf(':')
  if (colon < 0) return null
  const key = line.slice(0, colon)
  const value = line.slice(colon + 1)
  if (!key.trim() || (value !== '' && !/^\s/.test(value))) return null
  const trimmedStart = value.trimStart()
  const leading = value.slice(0, value.length - trimmedStart.length)
  const hash = trimmedStart.search(/(^|\s)#/)
  const commentStart =
    hash < 0 ? trimmedStart.length : trimmedStart.slice(0, trimmedStart.indexOf('#', hash)).trimEnd().length
  return {
    key,
    leading,
    scalar: trimmedStart.slice(0, commentStart).trimEnd(),
    comment: trimmedStart.slice(commentStart),
  }
}

/**
 * Codex's `repair_frontmatter_scalar_fields`: outside block scalars, quotes a plain scalar holding `: ` (prose such as
 * `description: Build for AWS: ECS`) or an invalid one that starts like a flow value. Null when nothing changed.
 */
function repaired(frontmatter: string): string | null {
  let changed = false
  let blockIndent: number | null = null
  const lines = frontmatter.split('\n').map((line) => {
    const indent = /^ */.exec(line)![0].length
    if (blockIndent !== null) {
      if (!line.trim() || indent > blockIndent) return line
      blockIndent = null
    }
    const parts = scalarLine(line)
    const first = parts?.scalar[0]
    if (!parts || first === undefined || first === "'" || first === '"') return line
    if (first === '|' || first === '>') {
      blockIndent = indent
      return line
    }
    const invalidFlowLike = '[{@`'.includes(first) && !parses(parts.scalar)
    if (!/:\s/.test(parts.scalar) && !invalidFlowLike) return line
    changed = true
    return `${parts.key}:${parts.leading}'${parts.scalar.replaceAll("'", "''")}'${parts.comment}`
  })
  return changed ? lines.join('\n') : null
}

/** serde_yaml reads a struct from a map, or from nothing: a missing value or an empty plain scalar. */
const isEmptyValue = (node: unknown) =>
  node === null || (isScalar(node) && node.value === null && node.source === '' && node.type === Scalar.PLAIN)

/**
 * serde_yaml's `Option<String>`: absent or null is None (''); any other scalar is its source text; a list or a map
 * fails (undefined).
 */
function optionalText(node: unknown): string | undefined {
  if (node === undefined || node === null) return ''
  if (!isScalar(node)) return undefined
  if (node.value === null) return ''
  return typeof node.value === 'string' ? node.value : (node.source ?? String(node.value))
}

/**
 * serde_yaml rejects the whole document when an alias names no earlier anchor, even under a key it ignores. The yaml
 * package keeps such an alias without an error and resolves it to undefined.
 */
function hasUnresolvedAlias(doc: Document): boolean {
  let unresolved = false
  visit(doc, {
    Alias(_, alias) {
      if (alias.resolve(doc) !== undefined) return undefined
      unresolved = true
      return visit.BREAK
    },
  })
  return unresolved
}

/** Codex's typed `SkillFrontmatter` (optional string `name` and `description`, a `metadata` struct), or null. */
function frontmatterFields(text: string): {name: string; description: string} | null {
  const doc = parseDocument(text)
  if (doc.errors.length) return null
  const root = doc.contents
  if (isEmptyValue(root)) return {name: '', description: ''}
  if (!isMap(root) || hasUnresolvedAlias(doc)) return null
  // serde_yaml follows an alias to the node it names, so a field is checked as that node.
  const field = (map: YAMLMap, key: string) => {
    const node: unknown = map.get(key, true)
    return isAlias(node) ? node.resolve(doc) : node
  }
  const name = optionalText(field(root, 'name'))
  const description = optionalText(field(root, 'description'))
  if (name === undefined || description === undefined) return null
  const metadata = field(root, 'metadata')
  if (metadata === undefined || isEmptyValue(metadata)) return {name, description}
  return isMap(metadata) && optionalText(field(metadata, 'short-description')) !== undefined
    ? {name, description}
    : null
}

const singleLine = (value: string) => value.split(/\s+/).filter(Boolean).join(' ')

/**
 * Why Codex 0.179.0 skips a skill (`parse_skill_frontmatter_metadata`), or null when it loads it. `directory` is the
 * skill folder's name, Codex's default name when the frontmatter sets none.
 */
export function codexSkillProblem(content: string, directory: string): CodexSkillProblem | null {
  const frontmatter = frontmatterOf(content)
  if (frontmatter === null) return CODEX_SKILL_PROBLEMS.NO_FRONTMATTER
  let metadata = frontmatterFields(frontmatter)
  if (metadata === null) {
    const repair = repaired(frontmatter)
    metadata = repair === null ? null : frontmatterFields(repair)
  }
  if (metadata === null) return CODEX_SKILL_PROBLEMS.INVALID_YAML
  const name = singleLine(metadata.name) || directory
  if ([...name].length > CODEX_SKILL_NAME_MAX) return CODEX_SKILL_PROBLEMS.NAME_TOO_LONG
  return singleLine(metadata.description) ? null : CODEX_SKILL_PROBLEMS.NO_DESCRIPTION
}
