import type {PluginHarnessId} from '../plugins/types'
import {editFrontmatter} from './frontmatter'
import type {ListingLimits} from './harness-data'
import {primaryFile, splitFrontmatter} from './link'
import type {ListingData, ListingId} from './listing'
import {LISTING_DATA, listingFor} from './listing'
import type {CompileDiagnostic, UnitComponent} from './types'
import {COMPILE_STATUSES, DIAGNOSTIC_CODES as D} from './types'

export const chars = (text: string) => [...text].length
const fmt = (count: number) => count.toLocaleString('en-US')

/** A "Use when …" or "Use for …" sentence: the part of a description that tells the model when to pick it. */
const TRIGGER_SENTENCE = /^use\s+(?:(?:this|it)\s+(?:(?:skill|agent|command|droid)\s+)?)?(?:when|for)\b/i

export const sentences = (text: string) =>
  text
    .trim()
    .split(/(?<=[.!?])\s+/)
    .filter(Boolean)

/**
 * Text cut to at most `max` characters at a word boundary, ending in `…`. A single word longer than the limit is cut
 * inside it, so the result always fits.
 */
export function cutAtWord(text: string, max: number): string {
  const points = [...text]
  if (points.length <= max) return text
  if (max < 1) return ''
  const head = points.slice(0, max - 1).join('')
  const atBoundary = /\s/.test(points[max - 1])
  const space = head.search(/\s\S*$/)
  const cut = atBoundary ? head : space > 0 ? head.slice(0, space) : head
  return `${cut.trimEnd().replace(/[\s,;:]+$/, '')}…`
}

/**
 * Spec 0005 §3 minify of one listing entry's text: when `description` plus `when_to_use` (where the harness lists it)
 * exceeds `cap`, keep the first sentence of the description plus the first "Use when/for …" sentence of either, then
 * cut at a word boundary with `…` if still over. Returns null for text under the cap, which stays byte for byte.
 */
export function minifyDescription(
  description: string,
  whenToUse: string | undefined,
  cap: number,
): {description: string; whenToUse: string | undefined} | null {
  if (chars(description) + (whenToUse === undefined ? 0 : chars(whenToUse)) <= cap) return null
  const own = sentences(description)
  const ownTrigger = own.slice(1).find((sentence) => TRIGGER_SENTENCE.test(sentence))
  const otherTrigger =
    ownTrigger || whenToUse === undefined ? undefined : sentences(whenToUse).find((s) => TRIGGER_SENTENCE.test(s))
  const kept = ownTrigger ? `${own[0]} ${ownTrigger}` : (own[0] ?? '')
  if (whenToUse === undefined) return {description: cutAtWord(kept, cap), whenToUse}
  if (chars(kept) >= cap) return {description: cutAtWord(kept, cap), whenToUse: ''}
  const rest = cutAtWord(otherTrigger ?? '', cap - chars(kept))
  return {description: kept, whenToUse: rest === '…' ? '' : rest}
}

/** A description's length as the listing measures it against its cap (spec 0005 §4). */
export function listedChars(text: string, listing: ListingData): number {
  return chars(listing.collapsesWhitespace ? text.replace(/\s+/g, ' ').trim() : text)
}

/**
 * The minify pass (spec 0005 §3): every listed component whose listing text exceeds its listing's description cap
 * gets one warning. By default it is delivered byte for byte with `description-over-cap`; only with `compile.minify`
 * does it get a targeted `description` (and, on Claude Code skills, `when_to_use`) edit. Bodies, text under the cap and
 * components already out of the listing are left alone.
 */
export function minify(
  units: readonly UnitComponent[],
  harness: PluginHarnessId,
  limits: Readonly<Record<ListingId, ListingLimits>>,
  shorten: boolean,
): UnitComponent[] {
  return units.map((unit) => {
    if (!unit.emit || unit.status !== COMPILE_STATUSES.LISTED) return unit
    const listing = listingFor(harness, unit.component.kind)
    const file = listing && primaryFile(unit.component)
    if (!listing || !file) return unit
    const {data, invalid} = splitFrontmatter(file.content)
    if (invalid || typeof data.description !== 'string') return unit
    const rendering = LISTING_DATA[harness]![listing]
    const withWhenToUse = rendering.whenToUse && typeof data.when_to_use === 'string'
    const whenToUse = withWhenToUse ? (data.when_to_use as string) : undefined
    const cap = limits[listing].descriptionCap
    const measure = (description: string, extra: string | undefined) =>
      listedChars(description, rendering) + (extra === undefined ? 0 : listedChars(extra, rendering))
    const before = measure(data.description, whenToUse)
    if (before <= cap) return unit
    const what = whenToUse === undefined ? 'description' : 'description and when_to_use'
    const warn = (code: CompileDiagnostic['code'], message: string, component = unit.component): UnitComponent => ({
      ...unit,
      component,
      diagnostics: [...unit.diagnostics, {code, severity: 'warning', message}],
    })
    if (!shorten)
      return warn(
        D.DESCRIPTION_OVER_CAP,
        `${what} is ${fmt(before)} characters, over the ${fmt(cap)}-character cap (${rendering.overCap}); ` +
          'delivered unchanged, set compile.minify: true to shorten it',
      )
    const result = minifyDescription(data.description, whenToUse, cap)!
    const edits: Record<string, string> = {description: result.description}
    if (result.whenToUse !== undefined) edits.when_to_use = result.whenToUse
    const component = editFrontmatter(unit.component, file, edits)
    if (!component)
      return warn(
        D.FRONTMATTER_INVALID,
        `description is over the ${cap}-character cap, but its frontmatter cannot be edited without changing other bytes; left as is`,
      )
    const after = measure(result.description, result.whenToUse)
    return warn(
      D.DESCRIPTION_MINIFIED,
      `${what} shortened from ${before} to ${after} characters (cap ${cap})`,
      component,
    )
  })
}
