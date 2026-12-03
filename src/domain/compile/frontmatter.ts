import type {Pair, ParsedNode, YAMLMap} from 'yaml'
import {isMap, isScalar, parseDocument, stringify} from 'yaml'

import type {PluginComponent, PluginFile} from '../plugins/types'

/**
 * A markdown file's frontmatter block: group 1 is the line ending, group 2 the YAML (absent for an empty block). The
 * closing `---` must end its line.
 */
export const FRONTMATTER = /^---(\r?\n)(?:([\s\S]*?)\r?\n)??---(?:\r?\n|$)/
const BOM = '\uFEFF'
// Keeps a byte order mark, so an edited file differs only in the keys it reports.
const decoder = new TextDecoder('utf-8', {ignoreBOM: true})
const encoder = new TextEncoder()

type FrontmatterValue = string | boolean | readonly string[]
type Mapping = {node: YAMLMap.Parsed | null; data: Record<string, unknown>}

function cyclic(value: unknown, path = new Set<object>()): boolean {
  if (typeof value !== 'object' || value === null) return false
  if (path.has(value)) return true
  path.add(value)
  const found = Object.values(value).some((child) => cyclic(child, path))
  path.delete(value)
  return found
}

/**
 * Frontmatter YAML read as a mapping, or null when it is not one: a parse error or duplicate key, a scalar (an explicit
 * `null` or `~` included), a list, or an alias that refers back into itself, which no plain mapping can hold. A block
 * with no content is an empty mapping.
 */
export function parseMapping(yaml: string): Mapping | null {
  const doc = parseDocument(yaml)
  if (doc.errors.length) return null
  if (doc.contents === null) return {node: null, data: {}}
  if (!isMap(doc.contents)) return null
  try {
    const data = doc.toJS() as Record<string, unknown>
    return cyclic(data) ? null : {node: doc.contents, data}
  } catch {
    // Too many aliases (the parser's guard against alias expansion attacks).
    return null
  }
}

/** A frontmatter value rendered as YAML on one line: a scalar quoted only when it must be, a list in flow style. */
function render(value: FrontmatterValue): string {
  return stringify(value, {lineWidth: 0, flow: true, flowCollectionPadding: false}).trimEnd()
}

const end = (pair: Pair<ParsedNode, ParsedNode | null>) => (pair.value ?? pair.key).range[1]

/** Sets one top-level key of a flow mapping (`{a: 1}`): the pair is replaced or appended, JSON being flow-safe YAML. */
function setFlowKey(yaml: string, node: YAMLMap.Parsed, key: string, value: FrontmatterValue): string {
  const entry = `${key}: ${JSON.stringify(value)}`
  const pair = node.items.find((item) => isScalar(item.key) && item.key.value === key)
  if (pair) return yaml.slice(0, pair.key.range[0]) + entry + yaml.slice(end(pair))
  const last = node.items.at(-1)
  if (last) return `${yaml.slice(0, end(last))}, ${entry}${yaml.slice(end(last))}`
  const close = yaml.lastIndexOf('}', node.range[1])
  return yaml.slice(0, close) + entry + yaml.slice(close)
}

/**
 * Sets one top-level key of a block mapping: the lines the parser places its pair on are replaced (trailing blank and
 * comment lines kept) and the key keeps its own anchor or tag, or a line is appended at the mapping's indent.
 */
function setBlockKey(yaml: string, node: YAMLMap.Parsed | null, key: string, value: FrontmatterValue, eol: string) {
  const lines = yaml === '' ? [] : yaml.split(/\r?\n/)
  const lineAt = (offset: number) => yaml.slice(0, offset).split('\n').length - 1
  // Text in front of a key on its line: indentation, then any anchor or tag the key carries.
  const lead = (offset: number) => yaml.slice(yaml.lastIndexOf('\n', offset - 1) + 1, offset)
  const pair = node?.items.find((item) => isScalar(item.key) && item.key.value === key)
  if (!pair) {
    const first = node?.items[0]?.key.range[0]
    const indent = first === undefined ? '' : /^\s*/.exec(lead(first))![0]
    return [...lines, `${indent}${key}: ${render(value)}`].join(eol)
  }
  const start = lineAt(pair.key.range[0])
  let stop = lineAt(Math.max(end(pair) - 1, pair.key.range[0])) + 1
  while (stop - 1 > start && /^\s*(#.*)?$/.test(lines[stop - 1])) stop--
  lines.splice(start, stop - start, `${lead(pair.key.range[0])}${key}: ${render(value)}`)
  return lines.join(eol)
}

/**
 * Sets top-level frontmatter keys in a markdown file and leaves every other byte alone (spec 0005 §3: frontmatter
 * edits are targeted). The YAML parser locates each key, quoted or not, in a block or flow mapping: a key that exists
 * is replaced in place, a new key is added to the mapping, and a file without frontmatter gains one. Line endings and
 * a leading byte order mark follow the file's own. Returns null when the frontmatter is not a mapping or the edited
 * mapping would not read back as the values set with every other key unchanged; the caller then leaves the file alone.
 */
export function setFrontmatter(text: string, values: Readonly<Record<string, FrontmatterValue>>): string | null {
  const bom = text.startsWith(BOM) ? BOM : ''
  const source = text.slice(bom.length)
  const match = FRONTMATTER.exec(source)
  const eol = match?.[1] ?? (source.includes('\r\n') ? '\r\n' : '\n')
  let yaml = match?.[2] ?? ''
  const before = parseMapping(yaml)
  if (!before) return null
  for (const [key, value] of Object.entries(values)) {
    const mapping = parseMapping(yaml)
    if (!mapping) return null
    yaml = mapping.node?.flow
      ? setFlowKey(yaml, mapping.node, key, value)
      : setBlockKey(yaml, mapping.node, key, value, eol)
  }
  // Every other key must read back unchanged too: an edit that drops an anchor, or moves one onto another node, would
  // change what an alias elsewhere resolves to.
  const after = parseMapping(yaml)
  const same = (key: string) =>
    JSON.stringify(after?.data[key]) === JSON.stringify(Object.hasOwn(values, key) ? values[key] : before.data[key])
  const keys = new Set([...Object.keys(before.data), ...Object.keys(values), ...Object.keys(after?.data ?? {})])
  if (!after || ![...keys].every(same)) return null
  const block = `---${eol}${yaml}${eol}---${eol}`
  return bom + block + (match ? source.slice(match[0].length) : source)
}

/** A component with frontmatter keys set in one of its files, or null when that file's frontmatter cannot be edited. */
export function editFrontmatter(
  component: PluginComponent,
  file: PluginFile,
  values: Readonly<Record<string, FrontmatterValue>>,
): PluginComponent | null {
  const text = setFrontmatter(decoder.decode(file.content), values)
  if (text === null) return null
  const content = encoder.encode(text)
  return {...component, files: component.files.map((entry) => (entry === file ? {...entry, content} : entry))}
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
