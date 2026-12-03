import type {CompileHarnessOverride} from '../config/types'
import type {PluginHarnessId} from '../plugins/types'
import {PLUGIN_HARNESSES} from '../plugins/types'
import type {ListingId} from './listing'
import {LISTINGS} from './listing'
import type {VersionSuffixStyle} from './version'
import {VERSION_SUFFIX_STYLES} from './version'

/**
 * A harness's normalize table (spec 0005 §3): what the normalize pass fills or maps so a component loads the way its
 * source meant. `null` leaves that part alone.
 */
export interface NormalizeTable {
  /** A skill without `name` gets its directory name. */
  fillSkillName: boolean
  /** A skill or agent without `description` gets the first non-empty body line; otherwise it only warns. */
  fillDescription: boolean
  /** Model aliases this harness does not know; an agent's `model` set to one becomes `inherit`. */
  modelAliases: readonly string[] | null
  /**
   * Source tool name to this harness's tool id. An agent's `tools` list is mapped through it; a name it does not
   * contain is dropped, so the list only ever narrows.
   */
  tools: Readonly<Record<string, string>> | null
}

/**
 * How a deferred skill leaves the listing (spec 0005 §4, §5). `flag`: it stays in its plugin with
 * `disable-model-invocation: true`. `store`: it leaves its plugin and lives only in the guardian store.
 */
export const DEFER_STRATEGIES = {FLAG: 'flag', STORE: 'store'} as const
export type DeferStrategy = (typeof DEFER_STRATEGIES)[keyof typeof DEFER_STRATEGIES]

/** One listing's limits (spec 0005 §4), in characters: the budget the budget pass fills, and the description cap. */
export interface ListingLimits {
  /** Null turns the budget pass off for this listing. */
  budget: number | null
  /** Minify's cap on a description (Claude Code skills: `description` plus `when_to_use`). */
  descriptionCap: number
}

export interface CompileHarnessData {
  /** How the emitted version carries the compile suffix (spec 0005 §5, issue 1 spike). */
  versionSuffix: VersionSuffixStyle
  normalize: NormalizeTable
  listings: Readonly<Record<ListingId, ListingLimits>>
  strategy: DeferStrategy
}

/**
 * Droid's skills-listing defaults, the two values the pinned-Droid spike of spec 0005 §4 decides. Until it runs they
 * are the spec defaults. If the spike finds Droid discovers an over-budget plugin skill natively, `budget` becomes
 * null; if it finds `disable-model-invocation` does not hide plugin skills, `strategy` becomes `store`, which needs
 * the guardian store to hold the deferred skills.
 */
export const DROID_SKILLS_DEFAULTS = {budget: 9_500, strategy: DEFER_STRATEGIES.FLAG} as const

/**
 * Droid tool ids (docs.factory.ai, custom droids), each of which maps to itself. `Task` is not one: a custom droid runs
 * as a subagent, which cannot spawn subagents, so Claude Code's `Agent` (formerly `Task`) has no Droid equivalent.
 */
const DROID_TOOLS = ['Read', 'LS', 'Grep', 'Glob', 'Create', 'Edit', 'ApplyPatch', 'Execute', 'WebSearch', 'FetchUrl']
const DROID_SHARED_TOOLS = ['TodoWrite']

/**
 * Harnesses with compile support. An enabled plugin harness missing here gets the
 * "compile is not supported for `<harness>` yet" report line and v0.8-identical output.
 *
 * Version-suffix spike (issue 1, recorded in the PR): Droid 1.12.1 re-installs a plugin when only the build
 * metadata of its version changes (verified with `droid plugin update` over a local marketplace), so the build
 * style refreshes it. No Claude Code CLI was available to spike; the prerelease style is precedence-significant,
 * so a compile suffix always refreshes there, and it keeps source build metadata intact.
 *
 * Normalize tables: Claude Code's model aliases (code.claude.com model-config) mean nothing to Droid, which takes
 * `inherit` or a full model id. Claude tool names map to the Droid tool with the same reach; a scoped entry such as
 * `Bash(git:*)` has no Droid equivalent of the same reach, so it is dropped rather than widened to `Execute`.
 *
 * Listings (spec 0005 §4): Claude Code ranks skill overflow by usage and scales with the context window, so its
 * skills budget is off; 1,536 is its own description cap. Its subagent budget stays under the point where it warns
 * (about 15,000 tokens).
 */
export const COMPILE_SUPPORT: Readonly<Partial<Record<PluginHarnessId, CompileHarnessData>>> = {
  [PLUGIN_HARNESSES.DROID]: {
    versionSuffix: VERSION_SUFFIX_STYLES.BUILD,
    normalize: {
      fillSkillName: true,
      fillDescription: true,
      modelAliases: ['default', 'best', 'fable', 'sonnet', 'opus', 'haiku', 'sonnet[1m]', 'opus[1m]', 'opusplan'],
      tools: {
        ...Object.fromEntries([...DROID_TOOLS, ...DROID_SHARED_TOOLS].map((tool) => [tool, tool])),
        MultiEdit: 'Edit',
        Write: 'Create',
        Bash: 'Execute',
        WebFetch: 'FetchUrl',
      },
    },
    listings: {
      [LISTINGS.SKILLS]: {budget: DROID_SKILLS_DEFAULTS.budget, descriptionCap: 199},
      [LISTINGS.AGENTS]: {budget: 9_000, descriptionCap: 500},
    },
    strategy: DROID_SKILLS_DEFAULTS.strategy,
  },
  [PLUGIN_HARNESSES.CLAUDE_CODE]: {
    versionSuffix: VERSION_SUFFIX_STYLES.PRERELEASE,
    normalize: {fillSkillName: false, fillDescription: false, modelAliases: null, tools: null},
    listings: {
      [LISTINGS.SKILLS]: {budget: null, descriptionCap: 1_536},
      [LISTINGS.AGENTS]: {budget: 40_000, descriptionCap: 1_536},
    },
    strategy: DEFER_STRATEGIES.FLAG,
  },
}

const budgetOf = (value: number | 'off' | undefined, fallback: number | null) =>
  value === undefined ? fallback : value === 'off' ? null : value

/** Harness data with the scope's `compile.harnesses.<harness>` overrides applied (spec 0005 §2). */
export function withOverrides(
  data: CompileHarnessData,
  override: CompileHarnessOverride | undefined,
): CompileHarnessData {
  if (!override) return data
  const {skills, agents} = data.listings
  return {
    ...data,
    listings: {
      [LISTINGS.SKILLS]: {
        budget: budgetOf(override.skills, skills.budget),
        descriptionCap: override.skill_description ?? skills.descriptionCap,
      },
      [LISTINGS.AGENTS]: {
        budget: budgetOf(override.agents, agents.budget),
        descriptionCap: override.agent_description ?? agents.descriptionCap,
      },
    },
  }
}
