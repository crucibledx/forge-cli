import {applyEdits, modify} from 'jsonc-parser'
import {parse as parseYaml} from 'yaml'

import type {DialectTable} from '../compile/harness-data'
import {COMPILE_SUPPORT} from '../compile/harness-data'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginComponent, PluginFile, PluginHarnessId, PortabilityEntry} from './types'
import {PLUGIN_HARNESSES as H, PORTABILITY_STATUSES as S} from './types'

type Line = Omit<PortabilityEntry, 'kind'>

/**
 * Spec 0006 §4: per harness, the hook input field each event's matcher is tested against; `null` when the harness
 * ignores the matcher. An event missing from a harness's table is one that harness never runs.
 */
export const HOOK_MATCH_FIELDS: Readonly<Record<PluginHarnessId, Readonly<Record<string, string | null>>>> = {
  [H.DROID]: {
    PreToolUse: 'tool_name',
    PostToolUse: 'tool_name',
    SessionStart: 'source',
    SessionEnd: 'reason',
    Notification: 'notification_type',
    PreCompact: 'trigger',
    SubagentStop: null,
    UserPromptSubmit: null,
    Stop: null,
  },
  [H.CLAUDE_CODE]: {
    PreToolUse: 'tool_name',
    PostToolUse: 'tool_name',
    PostToolUseFailure: 'tool_name',
    PermissionRequest: 'tool_name',
    SessionStart: 'source',
    SessionEnd: 'reason',
    Notification: 'notification_type',
    PreCompact: 'trigger',
    SubagentStart: 'agent_type',
    SubagentStop: 'agent_type',
    UserPromptSubmit: null,
    Stop: null,
  },
}

const isToolEvent = (event: string) =>
  HOOK_MATCH_FIELDS[H.DROID][event] === 'tool_name' && HOOK_MATCH_FIELDS[H.CLAUDE_CODE][event] === 'tool_name'
const fieldsDiffer = (event: string) =>
  event in HOOK_MATCH_FIELDS[H.DROID] &&
  event in HOOK_MATCH_FIELDS[H.CLAUDE_CODE] &&
  HOOK_MATCH_FIELDS[H.DROID][event] !== HOOK_MATCH_FIELDS[H.CLAUDE_CODE][event]
/** A matcher that names a group more narrowly than "every value". */
const narrows = (matcher: string) => matcher !== '' && matcher !== '*'

const CLAUDE_ONLY_TOOLS = /\b(Bash|Write|WebFetch|Agent|MultiEdit|NotebookEdit|BashOutput|KillShell)\b/g
/** Droid reads a matcher of only these characters as a list of exact tool names; any other is a regex. */
const EXACT_NAMES = /^[A-Za-z0-9_\- |,]*$/
const COMPILE_DISABLED = 'tool names not mapped (compile is disabled)'

const DROID_VARIABLES: Readonly<Record<string, string>> = {
  DROID_PLUGIN_ROOT: 'CLAUDE_PLUGIN_ROOT',
  DROID_PLUGIN_DATA: 'CLAUDE_PLUGIN_DATA',
  FACTORY_PROJECT_DIR: 'CLAUDE_PROJECT_DIR',
  DROID_PROJECT_DIR: 'CLAUDE_PROJECT_DIR',
}
const NAMES = Object.keys(DROID_VARIABLES).join('|')
const DROID_VARIABLE = new RegExp(`\\$\\{(${NAMES})\\}|\\$(${NAMES})(?![A-Za-z0-9_])`, 'g')

/** Droid's plugin and project variables, braced or bare, renamed to the Claude Code variables. */
export const rewriteDroidVariables = (text: string) =>
  text.replace(DROID_VARIABLE, (_match, braced?: string, bare?: string) =>
    braced ? '${' + DROID_VARIABLES[braced] + '}' : '$' + DROID_VARIABLES[bare!],
  )

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A comma-separated tools string split at top-level commas: a scoped entry such as `Agent(a, b)` stays one entry. */
function splitTools(text: string): string[] {
  const entries: string[] = []
  let depth = 0
  let start = 0
  for (let index = 0; index < text.length; index++) {
    if (text[index] === '(') depth++
    else if (text[index] === ')') depth = Math.max(0, depth - 1)
    else if (text[index] === ',' && depth === 0) {
      entries.push(text.slice(start, index))
      start = index + 1
    }
  }
  return [...entries, text.slice(start)]
}

/** An agent's `tools` or `disallowedTools`, written as a comma-separated string or a list. */
export const toolList = (value: unknown): string[] =>
  value === undefined || value === null
    ? []
    : (Array.isArray(value) ? value.map(String) : splitTools(String(value))).map((tool) => tool.trim()).filter(Boolean)

/** A tool entry's name: a deny entry with a specifier (`Bash(git push *)`) denies the whole tool. */
export const toolName = (entry: string) => entry.replace(/\(.*$/s, '').trim()

/** The event map of a parsed hooks file, bare or wrapped, with its JSON path; anything else is left to validation. */
function eventMap(document: unknown): {events: Record<string, unknown>; path: string[]} | undefined {
  const wrapped = isObject(document) && 'hooks' in document
  const events = wrapped ? document.hooks : document
  return isObject(events) ? {events, path: wrapped ? ['hooks'] : []} : undefined
}

const groupName = (event: string, matcher: string) => (matcher ? `${event}/${matcher}` : event)
const matcherOf = (group: Record<string, unknown>) => (typeof group.matcher === 'string' ? group.matcher : '')

/**
 * Spec 0006 §5: an exact-name tool matcher as the target harness needs it. `undefined` leaves the matcher alone (a
 * regex, a match-all or nothing to change); `null` means no name is left, so the group is not delivered.
 */
function mappedMatcher(matcher: string, table: DialectTable): string | null | undefined {
  if (!narrows(matcher) || !EXACT_NAMES.test(matcher)) return undefined
  const names = matcher.split(/[|,\s]+/).filter(Boolean)
  const {matchers, matcherPrefixes = [], matcherAdditions = {}} = table
  if (matchers) {
    const covering = (name: string) =>
      matcherPrefixes.some((prefix) => name.startsWith(prefix))
        ? [name]
        : Object.hasOwn(matchers, name)
          ? matchers[name]
          : []
    const to = [...new Set(names.flatMap(covering))].join('|')
    return !to ? null : to === matcher ? undefined : to
  }
  const added = Object.entries(matcherAdditions)
    .filter(([name, addition]) => names.includes(name) && !names.includes(addition))
    .map(([, addition]) => `|${addition}`)
  return added.length ? matcher + added.join('') : undefined
}

/** A tool-event hook group whose matcher compile rewrites for another harness (spec 0006 §5). */
export interface MatcherPlan {
  /** The group's JSON path in its hooks document. */
  path: Array<string | number>
  /** `<event>/<matcher>`, as report lines name the group. */
  name: string
  /** The matcher to write; `null` when no name is left and the group is not delivered. */
  to: string | null
}

/** The matcher rewrites a hooks document written in `table`'s dialect needs; non-tool events are never touched. */
export function planMatchers(document: unknown, table: DialectTable): MatcherPlan[] {
  const map = eventMap(document)
  const plans: MatcherPlan[] = []
  for (const [event, groups] of Object.entries(map?.events ?? {})) {
    if (!isToolEvent(event) || !Array.isArray(groups)) continue
    groups.forEach((group, index) => {
      if (!isObject(group)) return
      const matcher = matcherOf(group)
      const to = mappedMatcher(matcher, table)
      if (to !== undefined) plans.push({path: [...map!.path, event, index], name: groupName(event, matcher), to})
    })
  }
  return plans
}

/**
 * Applies matcher plans to a hooks file by targeted edits only, so every byte outside a rewritten matcher or a removed
 * group is kept. An event whose groups are all removed is removed with them.
 */
export function applyMatcherPlans(text: string, plans: readonly MatcherPlan[]): string {
  const edit = (out: string, path: Array<string | number>, value: unknown) =>
    applyEdits(out, modify(out, path, value, {}))
  let out = text
  const removals = new Map<string, {path: Array<string | number>; indices: number[]}>()
  for (const {path, to} of plans) {
    if (to !== null) out = edit(out, [...path, 'matcher'], to)
    else {
      const event = path.slice(0, -1)
      const entry = removals.get(String(event.at(-1))) ?? {path: event, indices: []}
      entry.indices.push(path.at(-1) as number)
      removals.set(String(event.at(-1)), entry)
    }
  }
  if (!removals.size) return out
  const {events} = eventMap(JSON.parse(text))!
  for (const [event, {path, indices}] of removals) {
    if (indices.length === (events[event] as unknown[]).length) out = edit(out, path, undefined)
    // From the last index back, so each remaining index still names its group.
    else for (const index of indices.sort((a, b) => b - a)) out = edit(out, [...path, index], undefined)
  }
  return out
}

/**
 * The Claude Code copy of a Droid-dialect hooks document, edited in place: `commandRegex` is removed. With the
 * dialect table compile maps matchers through, the lines also name the groups compile drops and the regex matchers
 * it keeps. Returns the report lines and whether the document changed.
 */
export function droidHooksForClaude(document: unknown, table?: DialectTable): {changed: boolean; lines: Line[]} {
  const lines: Line[] = []
  let changed = false
  for (const [event, groups] of Object.entries(eventMap(document)?.events ?? {})) {
    for (const group of Array.isArray(groups) ? groups : []) {
      if (!isObject(group)) continue
      const matcher = matcherOf(group)
      const name = groupName(event, matcher)
      if (table && isToolEvent(event) && narrows(matcher)) {
        if (!EXACT_NAMES.test(matcher)) {
          const detail = 'regex matcher kept as written; Claude Code tests it against Claude Code tool names'
          lines.push({name, status: S.APPROXIMATED, detail})
        } else if (mappedMatcher(matcher, table) === null) {
          const detail = 'no listed tool has a Claude Code counterpart, so the group is not delivered'
          lines.push({name, status: S.DROPPED, detail})
          continue
        }
      }
      if ('commandRegex' in group) {
        delete group.commandRegex
        changed = true
        const detail = "runs on every Bash call; the script must filter or add Claude Code's if field"
        lines.push({name, status: S.WARNING, detail})
      }
      if (fieldsDiffer(event) && narrows(matcher))
        lines.push({
          name,
          status: S.APPROXIMATED,
          detail:
            'Droid ignores this matcher, Claude Code tests it against the agent type, so this hook may run for ' +
            'fewer subagents',
        })
    }
  }
  return {changed, lines}
}

/**
 * Report lines for a Claude-dialect hooks document delivered to Droid. With the dialect table compile applies, an
 * `Edit` list gains `ApplyPatch` there and needs no line.
 */
export function claudeHooksForDroid(document: unknown, table?: DialectTable): Line[] {
  const lines: Line[] = []
  for (const [event, groups] of Object.entries(eventMap(document)?.events ?? {})) {
    if (!(event in HOOK_MATCH_FIELDS[H.DROID])) {
      lines.push({name: event, status: S.DROPPED, detail: `Droid does not run ${event} hooks`})
      continue
    }
    for (const group of Array.isArray(groups) ? groups : []) {
      if (!isObject(group)) continue
      const matcher = matcherOf(group)
      const name = groupName(event, matcher)
      const approximated = (detail: string) => lines.push({name, status: S.APPROXIMATED, detail})
      if (isToolEvent(event) && EXACT_NAMES.test(matcher)) {
        const names = matcher.split(/[|,\s]+/)
        if (!table?.matcherAdditions && names.includes('Edit') && !names.includes('ApplyPatch'))
          approximated('Droid does not alias ApplyPatch to Edit, so this hook skips ApplyPatch edits')
      } else if (isToolEvent(event)) {
        const claudeOnly = [...new Set(matcher.match(CLAUDE_ONLY_TOOLS))]
        if (claudeOnly.length)
          approximated(
            `Droid tests a regex matcher against Droid tool names only, so it never matches ${claudeOnly.join(', ')}`,
          )
      }
      if (fieldsDiffer(event) && narrows(matcher))
        approximated('Droid ignores the matcher, so this hook runs after every subagent')
      for (const handler of Array.isArray(group.hooks) ? group.hooks : []) {
        if (!isObject(handler)) continue
        if (['prompt', 'agent', 'http'].includes(handler.type as string))
          lines.push({name, status: S.DROPPED, detail: `Droid ignores hook handlers of type "${String(handler.type)}"`})
        else if ('if' in handler)
          approximated(`Droid does not support the handler "if" field, so this hook runs on every matching call`)
      }
    }
  }
  return lines
}

const decoder = new TextDecoder()
const parseJson = (file: PluginFile | undefined): unknown => {
  try {
    return file && JSON.parse(decoder.decode(file.content))
  } catch {
    return undefined
  }
}

/** The JSON files the `claude` emitter rewrites for a Droid-dialect component: `hooks.json`, MCP and LSP config. */
export const isDialectConfig = (component: PluginComponent, file: PluginFile) =>
  component.kind === K.MCP || component.kind === K.LSP || file.path === `${component.root}/hooks.json`

function frontmatterOf(component: PluginComponent): Record<string, unknown> {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(decoder.decode(component.files[0].content))
  try {
    const data: unknown = frontmatter && parseYaml(frontmatter[1], {logLevel: 'error'})
    return isObject(data) ? data : {}
  } catch {
    return {}
  }
}

/** Spec 0006 §5: what the mapped agent loses, as compile's normalize pass maps it through `table`. */
function agentLines(component: PluginComponent, table: DialectTable): Line[] {
  const data = frontmatterOf(component)
  const line = (status: Line['status'], detail: string) => [{name: component.name, status, detail}]
  const denied = toolList(data.disallowedTools).map(toolName)
  const tools = toolList(data.tools)
  if (!tools.length)
    return denied.length
      ? line(S.APPROXIMATED, `disallowedTools ${denied.join(', ')} delivered as written, as Claude Code tool names`)
      : []
  const known = table.tools ?? {}
  const allowed = tools.filter((tool) => !denied.includes(toolName(tool)))
  const dropped = allowed.filter((tool) => !Object.hasOwn(known, tool))
  if (dropped.length === allowed.length)
    return line(S.DROPPED, 'no listed tool has a Claude Code counterpart, so the agent is not delivered')
  return dropped.length ? line(S.APPROXIMATED, `dropped ${dropped.join(', ')}: no Claude Code counterpart`) : []
}

/**
 * Spec 0006 §4–§5 report lines for a native component delivered to the harness it was not written for: what the
 * emitter and compile change, and what reaches the harness unchanged but behaves differently there. `compile` says
 * whether compile runs for the harness, which is what maps tool names.
 */
export function dialectEntries(component: PluginComponent, harness: PluginHarnessId, compile: boolean): Line[] {
  if (!component.dialect || component.dialect === harness) return []
  const table = compile ? COMPILE_SUPPORT[harness]?.normalize.dialects[component.dialect] : undefined
  const hooks = () => parseJson(component.files.find((file) => file.path === `${component.root}/hooks.json`))
  if (harness === H.DROID) return component.kind === K.HOOK ? claudeHooksForDroid(hooks(), table) : []
  const lines: Line[] = []
  if (component.kind === K.HOOK) lines.push(...droidHooksForClaude(hooks(), table).lines)
  if (component.kind === K.AGENT && table) lines.push(...agentLines(component, table))
  if ((component.kind === K.HOOK || component.kind === K.AGENT) && !table)
    lines.push({name: component.name, status: S.APPROXIMATED, detail: COMPILE_DISABLED})
  for (const file of component.files) {
    if (isDialectConfig(component, file)) continue
    const variables = [...new Set(decoder.decode(file.content).match(DROID_VARIABLE))]
    if (variables.length)
      lines.push({
        name: component.name,
        status: S.APPROXIMATED,
        detail: `${file.path} references ${variables.join(', ')}, which Claude Code does not set; not rewritten`,
      })
  }
  return lines
}
