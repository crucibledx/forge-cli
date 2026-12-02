import {parse as parseYaml} from 'yaml'

import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginComponent, PluginPackage} from '../plugins/types'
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
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/
const NAME = '[A-Za-z0-9_-]+'
/** A reference is a bare name or `<plugin>:<name>`. */
const REFERENCE = new RegExp(`^(?:(${NAME}):)?(${NAME})$`)
/** `subagent_type` in a body: YAML or prose (`subagent_type: x`) and JSON tool-call examples (`"subagent_type": "x"`). */
const SUBAGENT_TYPE = /["']?\bsubagent_type["']?\s*[=:]\s*["']?([A-Za-z0-9_:-]+)/g
/** A whole `/<name>` token: a hyphen or other name character never ends the name early. */
const MENTION = new RegExp(`(?<![\\w/])/(${NAME}(?::${NAME})?)(?![\\w:-])`, 'g')

/** The file a markdown component is defined by: a skill's SKILL.md, the single file of every other kind. */
function primaryFile(component: PluginComponent) {
  const path = component.kind === K.SKILL ? `${component.root}/SKILL.md` : component.root
  return component.files.find((file) => file.path === path)
}

/** Frontmatter and body of a markdown file; frontmatter that is not YAML parses as empty. */
function splitFrontmatter(content: Uint8Array): {data: Record<string, unknown>; body: string} {
  const text = decoder.decode(content)
  const match = FRONTMATTER.exec(text)
  if (!match) return {data: {}, body: text}
  try {
    const data: unknown = parseYaml(match[1], {logLevel: 'error'})
    return {
      data: typeof data === 'object' && data !== null ? (data as Record<string, unknown>) : {},
      body: text.slice(match[0].length),
    }
  } catch {
    return {data: {}, body: text.slice(match[0].length)}
  }
}

const names = (value: unknown): string[] =>
  (Array.isArray(value) ? value : value === undefined || value === null ? [] : [value]).map(String)

/**
 * Name lookups for one set of target components. Bare names are deterministic: when targets share a name the
 * smallest component id wins, so edges never depend on the order the config lists the unit's packages. A
 * `<plugin>:<name>` reference resolves only inside the named plugin.
 */
class NameIndex {
  private readonly bare = new Map<string, string>()
  private readonly qualified = new Map<string, string>()

  constructor(targets: ReadonlyArray<{id: string; plugin: string; name: string}>) {
    for (const target of [...targets].sort((a, b) => compareIds(a.id, b.id))) {
      if (!this.bare.has(target.name)) this.bare.set(target.name, target.id)
      const key = `${target.plugin}:${target.name}`
      if (!this.qualified.has(key)) this.qualified.set(key, target.id)
    }
  }

  resolve(reference: string): string | undefined {
    const match = REFERENCE.exec(reference)
    if (!match) return undefined
    const [, plugin, name] = match
    return plugin === undefined ? this.bare.get(name) : this.qualified.get(`${plugin}:${name}`)
  }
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
  const anyTarget = new NameIndex(targets)
  const agents = new NameIndex(targets.filter((target) => target.component.kind === K.AGENT))

  return sources.map(({component, id, plugin, name}) => {
    const self: LinkComponent = {id, name, plugin, deps: [], diagnostics: []}
    const deps = new Set<string>()
    const warned = new Set<string>()
    const link = (index: NameIndex, reference: string, source?: string) => {
      const target = index.resolve(reference)
      if (target !== undefined) {
        if (target !== id) deps.add(target)
        return
      }
      const message = `unresolved ${source}: ${reference}`
      if (source === undefined || warned.has(message)) return
      warned.add(message)
      self.diagnostics.push({code: DIAGNOSTIC_CODES.LINK_UNRESOLVED, severity: 'warning', message})
    }

    const file = primaryFile(component)
    const {data, body} = file ? splitFrontmatter(file.content) : {data: {}, body: ''}
    for (const reference of names(data.requires)) link(anyTarget, reference.replace(/^\//, ''), 'requires')
    for (const reference of names(data.subagent_type)) link(agents, reference, 'subagent_type')
    for (const match of body.matchAll(SUBAGENT_TYPE)) link(agents, match[1], 'subagent_type')
    for (const match of body.matchAll(MENTION)) link(anyTarget, match[1])
    self.deps = [...deps].sort(compareIds)
    return self
  })
}
