import type {ComponentKind, HarnessDefinition} from '../harnesses/types'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginFile, PluginHarnessId, PluginScope} from '../plugins/types'
import {PLUGIN_HARNESSES, PLUGIN_SCOPES} from '../plugins/types'
import {splitFrontmatter} from './link'

export const LISTINGS = {SKILLS: 'skills', AGENTS: 'agents'} as const
export type ListingId = (typeof LISTINGS)[keyof typeof LISTINGS]

/** Which frontmatter a harness honors for one listed kind, and how it discovers loose entries (spec 0005 §3). */
export interface KindRules {
  /** `disable-model-invocation: true` keeps the entry out of the listing. Agents have no hide flag. */
  hide: boolean
  /** Frontmatter `name` overrides the file or directory name (Claude Code commands ignore it). */
  name: boolean
  /** A missing `description` falls back to the first non-empty body line (Claude Code). */
  bodyDescription: boolean
  /** The harness's own directory is scanned recursively, not just its top level. */
  nested: boolean
}

/** How a harness renders one listing (spec 0005 §4): the entry cost formula and the measured cap. */
export interface ListingData {
  label: string
  /** The component kinds the listing shows, with the rules the harness applies to each. */
  kinds: Readonly<Partial<Record<ComponentKind, KindRules>>>
  /** Characters the harness adds around name and description. */
  overhead: number
  /** A plugin entry is shown as `<plugin>:<name>`. */
  qualified: boolean
  /** `when_to_use` is part of the entry. */
  whenToUse: boolean
  /**
   * The listing size past which the harness was measured to drop entries; used only for reports and
   * `--strict-cap`, never by the compile. Null when unmeasured.
   */
  measuredCap: number | null
  /**
   * The harness measures a description against its cap after collapsing whitespace runs to one space and trimming
   * (Droid 1.27.0's skill listing renderer, spec 0005 §11).
   */
  collapsesWhitespace: boolean
  /** What the harness shows of a description over its own cap, for the `description-over-cap` warning. */
  overCap: string
}

/** Per compile-capable harness; Codex has no compile target yet (spec 0008 §1). */
export const LISTING_DATA: Readonly<Partial<Record<PluginHarnessId, Readonly<Record<ListingId, ListingData>>>>> = {
  [PLUGIN_HARNESSES.DROID]: {
    [LISTINGS.SKILLS]: {
      label: 'skills',
      kinds: {[K.SKILL]: {hide: true, name: true, bodyDescription: false, nested: false}},
      overhead: 3,
      qualified: false,
      whenToUse: false,
      measuredCap: 15_000,
      collapsesWhitespace: true,
      overCap: 'Droid shows its first 199 characters and `…`',
    },
    [LISTINGS.AGENTS]: {
      label: 'droids',
      kinds: {[K.AGENT]: {hide: false, name: true, bodyDescription: false, nested: false}},
      overhead: 25,
      qualified: false,
      whenToUse: false,
      measuredCap: null,
      collapsesWhitespace: false,
      overCap: 'what Droid shows of a longer description is unmeasured',
    },
  },
  [PLUGIN_HARNESSES.CLAUDE_CODE]: {
    [LISTINGS.SKILLS]: {
      label: 'skills and commands',
      kinds: {
        [K.SKILL]: {hide: true, name: true, bodyDescription: true, nested: false},
        [K.COMMAND]: {hide: true, name: false, bodyDescription: true, nested: true},
      },
      overhead: 4,
      qualified: true,
      whenToUse: true,
      measuredCap: null,
      collapsesWhitespace: false,
      overCap: 'Claude Code cuts the combined text to its first 1,536 characters',
    },
    [LISTINGS.AGENTS]: {
      label: 'subagents',
      kinds: {[K.AGENT]: {hide: false, name: true, bodyDescription: false, nested: true}},
      overhead: 4,
      qualified: true,
      whenToUse: false,
      measuredCap: null,
      collapsesWhitespace: false,
      overCap: 'what Claude Code shows of a longer description is unmeasured',
    },
  },
}

/** One entry a harness shows in a listing, with its cost in characters. */
export interface ListingEntry {
  listing: ListingId
  name: string
  cost: number
}

/** A markdown file that defines a listing entry: a skill's SKILL.md or an agent or command file. */
export interface ListingSource {
  kind: ComponentKind
  /** The directory or file name, used when the frontmatter has no `name`. */
  name: string
  content: Uint8Array
}

const chars = (value: string) => [...value].length
const text = (value: unknown) => (typeof value === 'string' ? value : '')

/** The listing a harness shows a component kind in, if any. */
export const listingFor = (harness: PluginHarnessId, kind: ComponentKind): ListingId | undefined =>
  (Object.keys(LISTING_DATA[harness] ?? {}) as ListingId[]).find((id) => LISTING_DATA[harness]![id].kinds[kind])

const firstLine = (body: string) =>
  body
    .split('\n')
    .map((line) => line.trim())
    .find(Boolean) ?? ''

/**
 * The entry a harness lists for one component, costed as the harness renders it, or null when the harness does not
 * list it: the kind has no listing, or the kind honors the hide flag and the frontmatter sets it.
 */
export function listingEntry(harness: PluginHarnessId, source: ListingSource, plugin?: string): ListingEntry | null {
  const entry = entryCost(harness, source, plugin)
  return entry && !entry.hidden ? {listing: entry.listing, name: entry.name, cost: entry.cost} : null
}

/**
 * What one component would cost in its listing, whether or not its frontmatter hides it (`hidden`), or null when the
 * harness has no listing for its kind. `description` is the part of the cost a shorter description saves.
 */
export function entryCost(
  harness: PluginHarnessId,
  source: ListingSource,
  plugin?: string,
): (ListingEntry & {hidden: boolean; description: number}) | null {
  const listing = listingFor(harness, source.kind)
  if (!listing) return null
  const rendering = LISTING_DATA[harness]![listing]
  const kind = rendering.kinds[source.kind]!
  const {data, body} = splitFrontmatter(source.content)
  const hidden = kind.hide && data['disable-model-invocation'] === true
  const name = (kind.name && text(data.name)) || source.name
  const shown = rendering.qualified && plugin ? `${plugin}:${name}` : name
  const description =
    chars(text(data.description) || (kind.bodyDescription ? firstLine(body) : '')) +
    (rendering.whenToUse ? chars(text(data.when_to_use)) : 0)
  return {listing, name, cost: chars(shown) + rendering.overhead + description, hidden, description}
}

const PLUGIN_TREE: ReadonlyArray<{kind: ComponentKind; pattern: RegExp}> = [
  {kind: K.SKILL, pattern: /^skills\/([^/]+)\/SKILL\.md$/},
  {kind: K.COMMAND, pattern: /^commands\/([^/]+)\.md$/},
  {kind: K.AGENT, pattern: /^agents\/([^/]+)\.md$/},
]

/** The listing entries of one emitted plugin tree (the canonical layout both emitters share). */
export function pluginListingEntries(
  harness: PluginHarnessId,
  plugin: string,
  files: readonly PluginFile[],
): ListingEntry[] {
  return files.flatMap((file) => {
    for (const {kind, pattern} of PLUGIN_TREE) {
      const match = pattern.exec(file.path)
      if (!match) continue
      const entry = listingEntry(harness, {kind, name: match[1], content: file.content}, plugin)
      return entry ? [entry] : []
    }
    return []
  })
}

/** A harness directory whose loose entries share a listing with forge's plugins. */
export interface ListingDir {
  kind: ComponentKind
  /** Relative to the project root, or `~/`-prefixed for home. */
  path: string
  /** Scan subdirectories too; a nested entry is named by its path, `/` replaced by `:`. */
  nested: boolean
}

/**
 * The harness's own skill, agent and command directories the foreign-listing scan reads (spec 0005 §4): a project
 * session lists the project's and the user's entries, a user-scope compile only the user's.
 */
export function foreignListingDirs(harness: HarnessDefinition, scope: PluginScope): ListingDir[] {
  const data = LISTING_DATA[harness.id as PluginHarnessId]
  if (!data) return []
  return Object.values(data).flatMap((listing) =>
    (Object.entries(listing.kinds) as Array<[ComponentKind, KindRules]>).flatMap(([kind, {nested}]) => {
      const target = harness.components[kind]
      const paths = scope === PLUGIN_SCOPES.PROJECT ? [target?.project, target?.global] : [target?.global]
      return paths.filter((path): path is string => path !== undefined).map((path) => ({kind, path, nested}))
    }),
  )
}
/** One listing's cost: forge's share, the foreign estimate when scanned, and the measured cap. */
export interface ListingUsage {
  listing: ListingId
  label: string
  forge: {chars: number; entries: number}
  /** Null when no foreign scan ran. */
  foreign: {chars: number; entries: number} | null
  measuredCap: number | null
  /** Forge's share plus the foreign estimate exceeds the measured cap. */
  overCap: boolean
}

const total = (entries: readonly ListingEntry[], listing: ListingId) => {
  const own = entries.filter((entry) => entry.listing === listing)
  return {chars: own.reduce((sum, entry) => sum + entry.cost, 0), entries: own.length}
}

export function listingUsage(
  harness: PluginHarnessId,
  forge: readonly ListingEntry[],
  foreign?: readonly ListingEntry[],
): ListingUsage[] {
  return (Object.keys(LISTING_DATA[harness] ?? {}) as ListingId[]).map((listing) => {
    const data = LISTING_DATA[harness]![listing]
    const own = total(forge, listing)
    const other = foreign ? total(foreign, listing) : null
    return {
      listing,
      label: data.label,
      forge: own,
      foreign: other,
      measuredCap: data.measuredCap,
      overCap: data.measuredCap !== null && own.chars + (other?.chars ?? 0) > data.measuredCap,
    }
  })
}
