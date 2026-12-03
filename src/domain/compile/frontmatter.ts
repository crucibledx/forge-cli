import {stringify} from 'yaml'

/**
 * A markdown file's frontmatter block: group 1 is the line ending, group 2 the YAML (absent for an empty block). The
 * closing `---` must end its line.
 */
export const FRONTMATTER = /^---(\r?\n)(?:([\s\S]*?)\r?\n)??---(?:\r?\n|$)/
const BOM = '\uFEFF'

/** A frontmatter value rendered as YAML on one line: a scalar quoted only when it must be, a list in flow style. */
function render(value: string | boolean | readonly string[]): string {
  return stringify(value, {lineWidth: 0, flow: true, flowCollectionPadding: false}).trimEnd()
}

const continues = (line: string) => /^(\s|-\s|-$)/.test(line)

/**
 * The lines a top-level key spans: its own line plus the indented or `- ` lines of a block value below it, blank and
 * comment lines inside that value included.
 */
function keySpan(lines: readonly string[], key: string): [number, number] | null {
  const own = new RegExp(`^${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`)
  const start = lines.findIndex((line) => own.test(line))
  if (start < 0) return null
  let end = start + 1
  for (let next = end; next < lines.length; next++) {
    if (lines[next].trim() === '' || lines[next].startsWith('#')) continue
    if (!continues(lines[next])) break
    end = next + 1
  }
  return [start, end]
}

/**
 * Sets top-level frontmatter keys in a markdown file and leaves every other byte alone (spec 0005 §3: frontmatter
 * edits are targeted). A key that exists is replaced in place, a new key is appended to the block, and a file
 * without frontmatter gains one. Line endings and a leading byte order mark follow the file's own.
 */
export function setFrontmatter(text: string, values: Readonly<Record<string, string | boolean | readonly string[]>>) {
  const bom = text.startsWith(BOM) ? BOM : ''
  const source = text.slice(bom.length)
  const match = FRONTMATTER.exec(source)
  const eol = match?.[1] ?? (source.includes('\r\n') ? '\r\n' : '\n')
  const lines = match?.[2] === undefined ? [] : match[2].split(/\r?\n/)
  for (const [key, value] of Object.entries(values)) {
    const line = `${key}: ${render(value)}`
    const span = keySpan(lines, key)
    if (span) lines.splice(span[0], span[1] - span[0], line)
    else lines.push(line)
  }
  const block = `---${eol}${lines.join(eol)}${eol}---${eol}`
  return bom + block + (match ? source.slice(match[0].length) : source)
}

/** The first non-empty line of a markdown body, trimmed; Claude Code's fallback when `description` is missing. */
export function firstBodyLine(body: string): string {
  return (
    body
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find(Boolean) ?? ''
  )
}
