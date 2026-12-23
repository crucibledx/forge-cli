import type {CompileHarnessOverride} from '../config/types'
import type {PluginDialect, PluginHarnessId} from '../plugins/types'
import {CODEX_DIALECT, PLUGIN_HARNESSES} from '../plugins/types'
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
  /** What a component written in another harness's dialect needs to load here (spec 0006 §5), by its dialect. */
  dialects: Readonly<Partial<Record<PluginDialect, DialectTable>>>
}

/** A dialect's mapping onto this harness. A part left out maps nothing. */
export interface DialectTable {
  /** Agent tool or category to this harness's tools; an entry missing here is dropped, so the list only narrows. */
  tools?: Readonly<Record<string, readonly string[]>>
  /** Agent models this harness knows, by exact value or id prefix; any other `model` becomes `inherit`. */
  models?: {names: readonly string[]; prefixes: readonly string[]}
  /** Tool name in a hook matcher to the names that cover it here; a name missing here drops out. */
  matchers?: Readonly<Record<string, readonly string[]>>
  /** Matcher names with one of these prefixes are the same name here. */
  matcherPrefixes?: readonly string[]
  /** An exact-name matcher naming a key without its value gains the value. */
  matcherAdditions?: Readonly<Record<string, string>>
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
const CLAUDE_MODEL_ALIASES = [
  'default',
  'best',
  'fable',
  'sonnet',
  'opus',
  'haiku',
  'sonnet[1m]',
  'opus[1m]',
  'opusplan',
]
const CLAUDE_TOOLS = [
  ...['Read', 'Grep', 'Glob', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'Bash', 'BashOutput', 'KillShell'],
  ...['WebSearch', 'WebFetch', 'TodoWrite', 'Agent'],
]
const same = (names: readonly string[]) => Object.fromEntries(names.map((name) => [name, [name]]))

/**
 * Spec 0006 §5, Droid-dialect agents and hooks reaching Claude Code. Claude names map to themselves, so a Claude
 * plugin that went through Droid's install (which moves files, not frontmatter) comes back unchanged. A droid runs as
 * a subagent, so its `Task` has no Claude Code equivalent in `tools`; as a matcher it is Claude's `Agent`. `LS` and the
 * `mcp` category have no Claude Code counterpart. `ApplyPatch` edits existing files and creates new ones, so a hook on
 * it covers both Claude tools, while an agent granted it keeps only `Edit`.
 */
const DROID_TO_CLAUDE: DialectTable = {
  tools: {
    ...same(CLAUDE_TOOLS),
    Create: ['Write'],
    ApplyPatch: ['Edit'],
    Execute: ['Bash'],
    FetchUrl: ['WebFetch'],
    'read-only': ['Read', 'Grep', 'Glob'],
    edit: ['Edit', 'Write'],
    execute: ['Bash'],
    web: ['WebSearch', 'WebFetch'],
  },
  models: {names: ['inherit', ...CLAUDE_MODEL_ALIASES], prefixes: ['claude-']},
  matchers: {
    ...same(CLAUDE_TOOLS),
    Create: ['Write'],
    ApplyPatch: ['Edit', 'Write'],
    Execute: ['Bash'],
    FetchUrl: ['WebFetch'],
    Task: ['Agent'],
  },
  matcherPrefixes: ['mcp__'],
}

/** Spec 0006 §5: Droid accepts Claude names in exact-name matchers but does not alias `ApplyPatch` to `Edit`. */
const CLAUDE_TO_DROID: DialectTable = {matcherAdditions: {Edit: 'ApplyPatch'}}

/**
 * Spec 0007 §5, Codex hook matchers. Codex aliases `apply_patch`, `Edit` and `Write` to its file edits, so each
 * covers every file-edit tool here (Droid also has `ApplyPatch`); `spawn_agent` is Codex's subagent tool. Any other
 * Codex name (`update_plan`, `WebSearch`, which Codex never hooks) drops out.
 */
const codexMatchers = (edits: readonly string[]) => ({
  Bash: ['Bash'],
  ...Object.fromEntries(['apply_patch', 'Edit', 'Write'].map((name) => [name, edits])),
  Agent: ['Agent'],
  spawn_agent: ['Agent'],
})
const CODEX_TO_CLAUDE: DialectTable = {matchers: codexMatchers(['Edit', 'Write']), matcherPrefixes: ['mcp__']}
const CODEX_TO_DROID: DialectTable = {
  matchers: codexMatchers(['Edit', 'Write', 'ApplyPatch']),
  matcherPrefixes: ['mcp__'],
}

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
 * Listings (spec 0005 §4): Droid 1.27.0 shows a skill description of up to 200 characters whole (source check, spec
 * 0005 §11). Claude Code ranks skill overflow by usage and scales with the context window, so its
 * skills budget is off; 1,536 is its own description cap. Its subagent budget stays under the point where it warns
 * (about 15,000 tokens).
 */
export const COMPILE_SUPPORT: Readonly<Partial<Record<PluginHarnessId, CompileHarnessData>>> = {
  [PLUGIN_HARNESSES.DROID]: {
    versionSuffix: VERSION_SUFFIX_STYLES.BUILD,
    normalize: {
      fillSkillName: true,
      fillDescription: true,
      modelAliases: CLAUDE_MODEL_ALIASES,
      tools: {
        ...Object.fromEntries([...DROID_TOOLS, ...DROID_SHARED_TOOLS].map((tool) => [tool, tool])),
        MultiEdit: 'Edit',
        Write: 'Create',
        Bash: 'Execute',
        WebFetch: 'FetchUrl',
      },
      dialects: {[PLUGIN_HARNESSES.CLAUDE_CODE]: CLAUDE_TO_DROID, [CODEX_DIALECT]: CODEX_TO_DROID},
    },
    listings: {
      [LISTINGS.SKILLS]: {budget: DROID_SKILLS_DEFAULTS.budget, descriptionCap: 200},
      [LISTINGS.AGENTS]: {budget: 9_000, descriptionCap: 500},
    },
    strategy: DROID_SKILLS_DEFAULTS.strategy,
  },
  [PLUGIN_HARNESSES.CLAUDE_CODE]: {
    versionSuffix: VERSION_SUFFIX_STYLES.PRERELEASE,
    normalize: {
      fillSkillName: false,
      fillDescription: false,
      modelAliases: null,
      tools: null,
      dialects: {[PLUGIN_HARNESSES.DROID]: DROID_TO_CLAUDE, [CODEX_DIALECT]: CODEX_TO_CLAUDE},
    },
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
