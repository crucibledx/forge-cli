import {parse as parseYaml} from 'yaml'

import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginComponent, PluginPackage} from '../plugins/types'
import {FRONTMATTER} from './frontmatter'
import type {CompileDiagnostic} from './types'
import {DIAGNOSTIC_CODES} from './types'
import {compareIds} from './version'

export interface LinkComponent {
  /** `<plugin>/<kind>/<name>` */
  id: string
  name: string
  plugin: string
  /** Dependency edges: the ids this component links to, sorted. */
  deps: string[]
  diagnostics: CompileDiagnostic[]
}

/** Every delivered markdown component is scanned for references; only these kinds can be referenced by name. */
const SOURCE_KINDS = new Set<string>([K.SKILL, K.AGENT, K.COMMAND, K.RULE, K.OUTPUT_STYLE])
const TARGET_KINDS = new Set<string>([K.SKILL, K.AGENT, K.COMMAND])

const decoder = new TextDecoder()
/**
 * `subagent_type` in a body: YAML or prose (`subagent_type: x`) and JSON tool-call examples (`"subagent_type": "x"`).
 * A quoted value is taken whole; an unquoted one runs to whitespace or a delimiter.
 */
const SUBAGENT_TYPE = /["']?\bsubagent_type["']?\s*[=:]\s*(?:"([^"\n]+)"|'([^'\n]+)'|([^\s"',;)}\]]+))/g
/**
 * A `/<name>` mention: a `/` not inside a path or URL, then the whole token up to whitespace, Markdown or list
 * punctuation. The token is taken maximally (never cut short to a prefix name) and a token followed by `/` is a path.
 */
const MENTION_CHAR = '[^\\s/,;()\\[\\]{}<>"\'`*|]'
const MENTION = new RegExp(`(?<![\\p{L}\\p{N}/.~:])/(${MENTION_CHAR}+)(?!${MENTION_CHAR}|/)`, 'gu')
/** Sentence punctuation and `_` emphasis a mention token may end with; trimmed until the token names a target. */
const TRAILING = /[.,:;!?)\]}>'"`*_]$/

/** The file a markdown component is defined by: a skill's SKILL.md, the single file of every other kind. */
export function primaryFile(component: PluginComponent) {
  const path = component.kind === K.SKILL ? `${component.root}/SKILL.md` : component.root
  return component.files.find((file) => file.path === path)
}

/**
 * Frontmatter and body of a markdown file. Frontmatter that is not a YAML mapping parses as empty and is flagged
 * `invalid`, so a pass can tell it from a file without frontmatter.
 */
export function splitFrontmatter(content: Uint8Array): {data: Record<string, unknown>; body: string; invalid: boolean} {
  const text = decoder.decode(content)
  const match = FRONTMATTER.exec(text)
  if (!match) return {data: {}, body: text, invalid: false}
  const body = text.slice(match[0].length)
  try {
    const data: unknown = parseYaml(match[2] ?? '', {logLevel: 'error'})
    if (data === null) return {data: {}, body, invalid: false}
    if (typeof data === 'object' && !Array.isArray(data))
      return {data: data as Record<string, unknown>, body, invalid: false}
    return {data: {}, body, invalid: true}
  } catch {
    return {data: {}, body, invalid: true}
  }
}

const names = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).map(String)

type Resolve = (reference: string) => string | undefined

/**
 * Name lookup over one set of target components, keyed by the names the package reader derived, whatever their
 * characters. Bare names are deterministic: when targets share a name the smallest component id wins, so edges never
 * depend on the order the config lists the unit's packages. `<plugin>:<name>` resolves only inside the named plugin.
 */
function nameIndex(targets: ReadonlyArray<{id: string; plugin: string; name: string}>): Resolve {
  const bare = new Map<string, string>()
  const qualified = new Map<string, string>()
  for (const target of [...targets].sort((a, b) => compareIds(a.id, b.id))) {
    if (!bare.has(target.name)) bare.set(target.name, target.id)
    const key = `${target.plugin}:${target.name}`
    if (!qualified.has(key)) qualified.set(key, target.id)
  }
  return (reference) => qualified.get(reference) ?? bare.get(reference)
}

/** The name an unquoted prose token stands for: the whole token if it names a target, else less trailing punctuation. */
function proseName(resolve: Resolve, token: string): string {
  for (let candidate = token; candidate; candidate = candidate.slice(0, -1))
    if (resolve(candidate) !== undefined || !TRAILING.test(candidate)) return candidate
  return token
}

/**
 * The link pass (spec 0005 §3): dependency edges inside the unit from frontmatter `requires`, `subagent_type`
 * references and explicit `/<name>` mentions, read from every delivered markdown component. `requires` and mentions
 * target skills, agents and commands; `subagent_type` delegates, so only agents resolve it. A `requires` or
 * `subagent_type` name with no target in the unit is a warning; a `/<name>` mention that matches nothing is prose,
 * not a reference. Edges never cross units.
 */
export function linkComponents(packages: readonly PluginPackage[], harness: string): LinkComponent[] {
  const sources = packages.flatMap((pkg) =>
    pkg.components[harness as keyof PluginPackage['components']]
      .filter((component) => SOURCE_KINDS.has(component.kind))
      .map((component) => ({
        component,
        id: `${pkg.manifest.name}/${component.kind}/${component.name}`,
        plugin: pkg.manifest.name,
        name: component.name,
      })),
  )
  const targets = sources.filter((source) => TARGET_KINDS.has(source.component.kind))
  const anyTarget = nameIndex(targets)
  const agents = nameIndex(targets.filter((target) => target.component.kind === K.AGENT))

  return sources.map(({component, id, plugin, name}) => {
    const self: LinkComponent = {id, name, plugin, deps: [], diagnostics: []}
    const deps = new Set<string>()
    const warned = new Set<string>()
    const link = (resolve: Resolve, reference: string, source: string) => {
      const target = resolve(reference)
      if (target !== undefined) {
        if (target !== id) deps.add(target)
        return
      }
      const message = `unresolved ${source}: ${reference}`
      if (warned.has(message)) return
      warned.add(message)
      self.diagnostics.push({code: DIAGNOSTIC_CODES.LINK_UNRESOLVED, severity: 'warning', message})
    }

    const file = primaryFile(component)
    const {data, body} = file ? splitFrontmatter(file.content) : {data: {} as Record<string, unknown>, body: ''}
    for (const reference of names(data.requires)) link(anyTarget, reference.replace(/^\//, ''), 'requires')
    for (const reference of names(data.subagent_type)) link(agents, reference, 'subagent_type')
    for (const [, double, single, bare] of body.matchAll(SUBAGENT_TYPE))
      link(agents, double ?? single ?? proseName(agents, bare), 'subagent_type')
    for (const match of body.matchAll(MENTION)) {
      const target = anyTarget(proseName(anyTarget, match[1]))
      if (target !== undefined && target !== id) deps.add(target)
    }
    self.deps = [...deps].sort(compareIds)
    return self
  })
}
