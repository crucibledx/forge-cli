import {createHash} from 'node:crypto'

import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginComponent, PluginHarnessId} from '../plugins/types'
import {PLUGIN_HARNESSES} from '../plugins/types'
import {canonicalJson} from './canonical'
import {decodeExact, editFrontmatter} from './frontmatter'
import {primaryFile, splitFrontmatter} from './link'
import type {CompileDiagnostic, UnitComponent} from './types'
import {COMPILE_STATUSES, DIAGNOSTIC_CODES as D} from './types'
import {compareIds} from './version'

/** Kinds dedupe compares; the others (hooks, MCP, LSP, settings) are configuration, not listed text. */
const DEDUPE_KINDS = new Set<string>([K.SKILL, K.AGENT, K.COMMAND, K.RULE])
/** Kinds whose descriptions share a listing, so overlapping descriptions compete for the same requests. */
const OVERLAP_KINDS = new Set<string>([K.SKILL, K.AGENT, K.COMMAND])
/** Description word-Jaccard at or above which two components warn as near-duplicates (spec 0005 §3). */
export const NEAR_DUPLICATE_THRESHOLD = 0.5

const STOPWORDS = new Set(
  'a an and are as at be by for from how in into is it its of on or that the this to use used using via when with you your'.split(
    ' ',
  ),
)

const sha256 = (content: Uint8Array | string) => createHash('sha256').update(content).digest('hex')

/**
 * What makes two components the same (spec 0005 §3): their kind, every frontmatter key except `name`, the body, and
 * every bundled file by path and hash. A file whose frontmatter does not parse, or that is not valid UTF-8, is compared
 * by its raw bytes, so decoding never makes two different files look the same.
 */
export function contentKey(component: PluginComponent): string {
  const file = primaryFile(component)
  const {data, body, invalid} = file ? splitFrontmatter(file.content) : {data: {}, body: '', invalid: false}
  const frontmatter = Object.fromEntries(Object.entries(data).filter(([key]) => key !== 'name'))
  const raw = file && (invalid || decodeExact(file.content) === null) ? sha256(file.content) : null
  const bundled = component.files
    .filter((entry) => entry !== file)
    .map((entry) => [entry.path.slice(component.root.length), sha256(entry.content)])
    .sort(([a], [b]) => compareIds(a, b))
  return sha256(canonicalJson([component.kind, frontmatter, body, raw, bundled]))
}

function descriptionWords(component: PluginComponent): Set<string> {
  const file = primaryFile(component)
  const description = file ? splitFrontmatter(file.content).data.description : undefined
  if (typeof description !== 'string') return new Set()
  return new Set(
    description
      .toLowerCase()
      .split(/[^\p{L}\p{N}+#]+/u)
      .filter((word) => word.length > 1 && !STOPWORDS.has(word)),
  )
}

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  let shared = 0
  for (const word of a) if (b.has(word)) shared++
  const union = a.size + b.size - shared
  return union ? shared / union : 0
}

const warning = (code: CompileDiagnostic['code'], message: string): CompileDiagnostic => ({
  code,
  severity: 'warning',
  message,
})

/** What happens to a component whose identical twin from another plugin comes first in priority order. */
function repeat(
  unit: UnitComponent,
  kept: UnitComponent,
  harness: PluginHarnessId,
  keep: (id: string) => boolean,
): UnitComponent {
  const of = `duplicate of \`${kept.id}\``
  const report = (message: string, rest: Partial<UnitComponent> = {}) => ({
    ...unit,
    ...rest,
    diagnostics: [...unit.diagnostics, warning(D.DUPLICATE, message)],
  })
  switch (unit.component.kind) {
    case K.SKILL: {
      if (keep(unit.id)) return report(`${of}; stays listed because compile.keep matches it`)
      // Deferring is the `flag` strategy (spec 0005 §5): the skill stays in its plugin, hidden from the model.
      const file = primaryFile(unit.component)
      const hidden = file && editFrontmatter(unit.component, file, {'disable-model-invocation': true})
      if (!hidden) return report(`${of}; stays listed because its frontmatter cannot be edited to hide it`)
      return report(of, {component: hidden, status: COMPILE_STATUSES.DEFERRED, reasons: [...unit.reasons, of]})
    }
    case K.RULE:
      // Claude Code loads every rule file it finds, so an identical file from a second plugin is pure repetition.
      // Droid's rules ship inside each plugin's own session hook, which compile does not merge.
      if (harness === PLUGIN_HARNESSES.CLAUDE_CODE) return report(`${of}; its rule file is emitted once`, {emit: false})
      return report(`${of}; each plugin's rules hook still carries it`)
    default:
      return report(`${of}; still emitted, under its own plugin's namespace`)
  }
}

/**
 * The dedupe pass (spec 0005 §3). Components of the same kind with identical normalized content in different plugins
 * collapse onto the first in priority order: a repeating skill is `deferred` and hidden with
 * `disable-model-invocation: true` unless `keep` matches it or its frontmatter cannot be edited, a repeating
 * Claude Code rule file is emitted once, and repeating agents and commands are only reported. Same-kind descriptions
 * with word-Jaccard ≥ 0.5 warn on the later one. Nothing is renamed.
 */
export function dedupe(
  units: readonly UnitComponent[],
  options: {harness: PluginHarnessId; keep: (id: string) => boolean; order: (a: string, b: string) => number},
): UnitComponent[] {
  const result = new Map(units.map((unit) => [unit.id, unit]))
  const live = units
    .filter((unit) => unit.emit && unit.status !== COMPILE_STATUSES.INVALID && DEDUPE_KINDS.has(unit.component.kind))
    .sort((a, b) => options.order(a.id, b.id))
  const keys = new Map(live.map((unit) => [unit.id, contentKey(unit.component)]))
  const first = new Map<string, UnitComponent>()
  for (const unit of live) {
    const key = keys.get(unit.id)!
    const kept = first.get(key)
    if (!kept) first.set(key, unit)
    else if (kept.plugin !== unit.plugin) result.set(unit.id, repeat(unit, kept, options.harness, options.keep))
  }

  // A deferred duplicate has left the listing, so it no longer competes with anything there.
  const listed = live.filter(
    (unit) => OVERLAP_KINDS.has(unit.component.kind) && result.get(unit.id)!.status !== COMPILE_STATUSES.DEFERRED,
  )
  const words = new Map(listed.map((unit) => [unit.id, descriptionWords(unit.component)]))
  listed.forEach((later, index) => {
    for (const earlier of listed.slice(0, index)) {
      if (earlier.component.kind !== later.component.kind || earlier.plugin === later.plugin) continue
      if (keys.get(earlier.id) === keys.get(later.id)) continue
      const score = jaccard(words.get(earlier.id)!, words.get(later.id)!)
      if (score < NEAR_DUPLICATE_THRESHOLD) continue
      const current = result.get(later.id)!
      const message = `description overlaps \`${earlier.id}\` (word Jaccard ${score.toFixed(2)})`
      result.set(later.id, {...current, diagnostics: [...current.diagnostics, warning(D.NEAR_DUPLICATE, message)]})
    }
  })
  return units.map((unit) => result.get(unit.id)!)
}
