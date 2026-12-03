import type {PluginHarnessId} from '../plugins/types'
import {PLUGIN_HARNESSES} from '../plugins/types'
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

export interface CompileHarnessData {
  /** How the emitted version carries the compile suffix (spec 0005 §5, issue 1 spike). */
  versionSuffix: VersionSuffixStyle
  normalize: NormalizeTable
}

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
  },
  [PLUGIN_HARNESSES.CLAUDE_CODE]: {
    versionSuffix: VERSION_SUFFIX_STYLES.PRERELEASE,
    normalize: {fillSkillName: false, fillDescription: false, modelAliases: null, tools: null},
  },
}
