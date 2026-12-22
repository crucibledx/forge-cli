import type {Edit, Node} from 'jsonc-parser'
import {applyEdits, findNodeAtLocation, modify, parseTree, visit} from 'jsonc-parser'
import {parse as parseYaml} from 'yaml'

import type {DialectTable} from '../compile/harness-data'
import {COMPILE_SUPPORT} from '../compile/harness-data'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import {HARNESS_NAMES} from './native'
import type {PluginComponent, PluginDialect, PluginFile, PluginHarnessId, PortabilityEntry} from './types'
import {CODEX_DIALECT, PLUGIN_HARNESSES as H, PORTABILITY_STATUSES as S} from './types'

type Line = Omit<PortabilityEntry, 'kind'>

/**
 * Spec 0006 §4 and 0007 §5: per dialect, the hook input field each event's matcher is tested against; `null` when
 * the harness ignores the matcher. An event missing from a dialect's table is one that harness never runs.
 */
export const HOOK_MATCH_FIELDS: Readonly<Record<PluginDialect, Readonly<Record<string, string | null>>>> = {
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
    PostCompact: 'trigger',
    SubagentStart: 'agent_type',
    SubagentStop: 'agent_type',
    UserPromptSubmit: null,
    Stop: null,
    Interrupt: 'source',
  },
  // Codex subagent types are not agent names, so a SubagentStart/Stop matcher never means the same thing elsewhere.
  [CODEX_DIALECT]: {
    PreToolUse: 'tool_name',
    PostToolUse: 'tool_name',
    PermissionRequest: 'tool_name',
    SessionStart: 'source',
    SessionEnd: 'reason',
    PreCompact: 'trigger',
    PostCompact: 'trigger',
    SubagentStart: 'codex_agent_type',
    SubagentStop: 'codex_agent_type',
    UserPromptSubmit: null,
    Stop: null,
    Interrupt: null,
    PreModelRequest: null,
    PostModelRequest: null,
  },
}

/** Whether the dialect's harness runs `event` hooks; own keys only, so `constructor` is never an event. */
const runs = (dialect: PluginDialect, event: string) => Object.hasOwn(HOOK_MATCH_FIELDS[dialect], event)
/** An event both sides test against the tool name, so its exact-name matchers map through a dialect table. */
const isToolEvent = (event: string, from: PluginDialect, to: PluginDialect) =>
  runs(from, event) &&
  runs(to, event) &&
  HOOK_MATCH_FIELDS[from][event] === 'tool_name' &&
  HOOK_MATCH_FIELDS[to][event] === 'tool_name'
const fieldsDiffer = (event: string) =>
  event in HOOK_MATCH_FIELDS[H.DROID] &&
  event in HOOK_MATCH_FIELDS[H.CLAUDE_CODE] &&
  HOOK_MATCH_FIELDS[H.DROID][event] !== HOOK_MATCH_FIELDS[H.CLAUDE_CODE][event]
/** A matcher that names a group more narrowly than "every value". */
const narrows = (matcher: string) => matcher !== '' && matcher !== '*'

const CLAUDE_ONLY_TOOLS = /\b(Bash|Write|WebFetch|Agent|MultiEdit|NotebookEdit|BashOutput|KillShell)\b/g
/** Droid reads a matcher of only these characters as a list of exact tool names; any other is a regex. */
const EXACT_NAMES = /^[A-Za-z0-9_\- |,]*$/
/** Codex reads a matcher as a regex; tool names joined by `|` inside one optional `^…$` name tools exactly. */
const CODEX_NAMES = /^[A-Za-z0-9_-]+(?:\|[A-Za-z0-9_-]+)*$/
export const COMPILE_DISABLED = 'tool names not mapped (compile is disabled)'

/** The tool names an exact-name matcher lists in `dialect`, or `undefined` for a regex. */
function matcherNames(matcher: string, dialect: PluginDialect): string[] | undefined {
  if (dialect !== CODEX_DIALECT) return EXACT_NAMES.test(matcher) ? matcher.split(/[|,\s]+/).filter(Boolean) : undefined
  const bare = /^\^(.*)\$$/s.exec(matcher)?.[1] ?? matcher
  return CODEX_NAMES.test(bare) ? bare.split('|') : undefined
}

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

/** Codex's plugin variables, braced or bare (`$` directly before the name, not followed by a name character). */
export const CODEX_VARIABLE = /\$\{PLUGIN_(ROOT|DATA)\}|\$PLUGIN_(ROOT|DATA)(?![A-Za-z0-9_])/g

/** Codex's plugin variables renamed to the `CLAUDE_` names Codex, Droid and Claude Code all set. */
export const rewriteCodexVariables = (text: string) =>
  text.replace(CODEX_VARIABLE, (_match, braced?: string, bare?: string) =>
    braced ? '${CLAUDE_PLUGIN_' + braced + '}' : '$CLAUDE_PLUGIN_' + bare,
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

/**
 * The text with the value at `path` removed by a targeted edit. jsonc-parser 3.3.1 leaves the last character of an
 * array's last item behind when the closing bracket follows it directly; for that case this applies the upstream fix
 * (microsoft/node-jsonc-parser main, unreleased): the removal runs from the previous item to the closing bracket.
 */
function removeAt(text: string, path: Array<string | number>): string {
  const index = path.at(-1)
  const root = typeof index === 'number' ? parseTree(text) : undefined
  const parent = root && findNodeAtLocation(root, path.slice(0, -1))
  const items = parent?.type === 'array' ? (parent.children ?? []) : []
  if (items.length > 1 && index === items.length - 1) {
    const previous = items[index - 1]
    return text.slice(0, previous.offset + previous.length) + text.slice(parent!.offset + parent!.length - 1)
  }
  return applyEdits(text, modify(text, path, undefined, {}))
}

const groupName = (event: string, matcher: string) => (matcher ? `${event}/${matcher}` : event)
const matcherOf = (group: Record<string, unknown>) => (typeof group.matcher === 'string' ? group.matcher : '')

/**
 * Spec 0006 §5 and 0007 §5: an exact-name tool matcher written in `dialect` as the target harness needs it.
 * `undefined` leaves the matcher alone (a regex, a match-all or nothing to change); `null` means no name is left, so
 * the group is not delivered.
 */
function mappedMatcher(matcher: string, table: DialectTable, dialect: PluginDialect): string | null | undefined {
  const names = narrows(matcher) ? matcherNames(matcher, dialect) : undefined
  if (!names) return undefined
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

/**
 * The matcher rewrites a hooks document written in `from`'s dialect needs to reach `to` through `table`; non-tool
 * events are never touched.
 */
export function planMatchers(
  document: unknown,
  table: DialectTable,
  from: PluginDialect,
  to: PluginHarnessId,
): MatcherPlan[] {
  const map = eventMap(document)
  const plans: MatcherPlan[] = []
  for (const [event, groups] of Object.entries(map?.events ?? {})) {
    if (!isToolEvent(event, from, to) || !Array.isArray(groups)) continue
    groups.forEach((group, index) => {
      if (!isObject(group)) return
      const matcher = matcherOf(group)
      const to = mappedMatcher(matcher, table, from)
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
    if (indices.length === (events[event] as unknown[]).length) out = removeAt(out, path)
    // From the last index back, so each remaining index still names its group.
    else for (const index of indices.sort((a, b) => b - a)) out = removeAt(out, [...path, index])
  }
  return out
}

/** The events whose `commandRegex` can become handler `if` rules (spec 0006 §4). */
const IF_EVENTS = new Set(['PreToolUse', 'PostToolUse'])
const WORD = /[A-Za-z0-9_\-/:@%,=~]|\\[.+\-/]/y
const SEPARATOR = /\\s\+|\\s| /y
const WILDCARD = /\.\*/y

/**
 * Spec 0006 §4: the `Bash(<pattern>)` rules a simple `commandRegex` becomes, one per alternative, or `undefined` when
 * the pattern is not simple. `*` matches any text in a rule, and Claude Code tests a rule against each subcommand.
 */
export function commandRegexRules(pattern: string): string[] | undefined {
  const body = /^\((?:\?:)?(.*)\)$/s.exec(pattern)?.[1] ?? pattern
  const rules: string[] = []
  for (const alternative of body.split('|')) {
    const head = alternative.startsWith('^')
    const tail = alternative.endsWith('$')
    const text = alternative.slice(head ? 1 : 0, tail ? -1 : undefined)
    const words: string[] = []
    let rule = head ? '' : '*'
    let inWord = false
    for (let index = 0; index < text.length;) {
      const token = [WORD, SEPARATOR, WILDCARD].find((regex) => {
        regex.lastIndex = index
        return regex.test(text)
      })
      if (!token) return undefined
      const matched = text.slice(index, token.lastIndex)
      index = token.lastIndex
      if (token === WORD) {
        const literal = matched.replace(/^\\/, '')
        if (inWord) words[words.length - 1] += literal
        else words.push(literal)
        rule += literal
      } else rule += token === WILDCARD ? '*' : rule.endsWith(' ') ? '' : ' '
      inWord = token === WORD
    }
    // Claude Code strips a leading `VAR=value`, and reads a trailing `:*` as ` *`.
    if (!words.length || words[0].includes('=') || (!tail && words.at(-1)!.endsWith(':'))) return undefined
    rules.push(`Bash(${(rule + (tail ? '' : '*')).replace(/\*+/g, '*')})`)
  }
  return rules
}

/** What the Claude Code copy does with a group's `commandRegex` (spec 0006 §4). */
type RegexOutcome = {kind: 'none' | 'removed' | 'warning' | 'dropped'} | {kind: 'mapped'; rules: string[]}

function regexOutcome(event: string, group: Record<string, unknown>): RegexOutcome {
  if (!('commandRegex' in group)) return {kind: 'none'}
  const pattern = group.commandRegex
  if (pattern === '' || !IF_EVENTS.has(event)) return {kind: 'removed'}
  if (typeof pattern !== 'string') return {kind: 'warning'}
  try {
    new RegExp(pattern)
  } catch {
    return {kind: 'dropped'}
  }
  // A handler without a `type` key is malformed and has no place for `if`, so it keeps the group unmapped too.
  const handlers = Array.isArray(group.hooks) ? group.hooks : []
  const mappable = handlers.every(
    (handler) => isObject(handler) && typeof handler.type === 'string' && !('if' in handler),
  )
  const rules = mappable ? commandRegexRules(pattern) : undefined
  return rules ? {kind: 'mapped', rules} : {kind: 'warning'}
}

const REGEX_DETAILS = {
  mapped: 'commandRegex mapped to if',
  warning: "runs on every Bash call; the script must filter or add Claude Code's if field",
  dropped: 'commandRegex does not compile; Droid ignores this group',
} as const

/**
 * Spec 0006 §7: the summary reasons for `commandRegex` report lines, in the order mapped, removed, dropped; a line
 * from anything else has none.
 */
export const COMMAND_REGEX_REASONS: ReadonlyArray<{
  status: Line['status']
  reason: string
  of: (detail: string) => boolean
}> = [
  {
    status: S.APPROXIMATED,
    reason: REGEX_DETAILS.mapped,
    of: (detail) => detail.startsWith(`${REGEX_DETAILS.mapped} `),
  },
  {status: S.WARNING, reason: 'commandRegex removed', of: (detail) => detail === REGEX_DETAILS.warning},
  {status: S.DROPPED, reason: 'commandRegex does not compile', of: (detail) => detail === REGEX_DETAILS.dropped},
]

/** The whitespace a node's line starts with, when the node is the first thing on its line. */
function indentBefore(text: string, offset: number): string | undefined {
  const lead = text.slice(text.lastIndexOf('\n', offset - 1) + 1, offset)
  return /^[ \t]*$/.test(lead) && text.lastIndexOf('\n', offset - 1) >= 0 ? lead : undefined
}

/** A handler object's text with `"if": <rule>` inserted right after its `type` property, at that key's indentation. */
function withIf(text: string, handler: Node, rule: string): string {
  const own = text.slice(handler.offset, handler.offset + handler.length)
  const property = handler.children!.find((child) => child.children?.[0].value === 'type')!
  const value = property.children![1]
  const entry = `"if": ${JSON.stringify(rule)}`
  const indent = indentBefore(text, property.offset)
  const at = value.offset + value.length - handler.offset
  return own.slice(0, at) + (indent === undefined ? `, ${entry}` : `,\n${indent}${entry}`) + own.slice(at)
}

/**
 * Spec 0006 §4: the Claude Code copy of a Droid-dialect hooks file's `commandRegex` fields, by targeted edits only. A
 * mapped group's handlers become one copy per rule, handler-major; a group whose pattern does not compile is removed
 * (with its event when no group is left); every other `commandRegex` is removed. All other bytes are kept.
 */
export function commandRegexForClaude(text: string): string {
  const root = parseTree(text)
  const map = eventMap(JSON.parse(text))
  if (!root || !map) return text
  const edits: Edit[] = []
  const dropped: MatcherPlan[] = []
  for (const [event, groups] of Object.entries(map.events)) {
    if (!Array.isArray(groups)) continue
    groups.forEach((group, index) => {
      if (!isObject(group)) return
      const path = [...map.path, event, index]
      const outcome = regexOutcome(event, group)
      if (outcome.kind === 'none') return
      if (outcome.kind === 'dropped') return dropped.push({path, name: groupName(event, matcherOf(group)), to: null})
      edits.push(...modify(text, [...path, 'commandRegex'], undefined, {}))
      const handlers = findNodeAtLocation(root, [...path, 'hooks'])?.children ?? []
      if (outcome.kind !== 'mapped' || !handlers.length) return
      // Each handler is edited on its own so the separators between original handlers keep their bytes; a copy is
      // joined to its handler with the separator after that handler, else the one before it.
      const between = handlers
        .slice(1)
        .map((next, i) => text.slice(handlers[i].offset + handlers[i].length, next.offset))
      const indent = indentBefore(text, handlers[0].offset)
      const fallback = indent === undefined ? ', ' : `,\n${indent}`
      handlers.forEach((handler, i) => {
        const copies = outcome.rules.map((rule) => withIf(text, handler, rule))
        const separator = between[i] ?? between[i - 1] ?? fallback
        edits.push({offset: handler.offset, length: handler.length, content: copies.join(separator)})
      })
    })
  }
  return applyMatcherPlans(applyEdits(text, edits), dropped)
}

/**
 * Report lines for the Claude Code copy of a Droid-dialect hooks document: what happens to each `commandRegex`
 * (spec 0006 §4) and, with the dialect table compile maps matchers through, the groups compile drops and the regex
 * matchers it keeps.
 */
export function droidHooksForClaude(document: unknown, table?: DialectTable): Line[] {
  const lines: Line[] = []
  for (const [event, groups] of Object.entries(eventMap(document)?.events ?? {})) {
    for (const group of Array.isArray(groups) ? groups : []) {
      if (!isObject(group)) continue
      const matcher = matcherOf(group)
      const name = groupName(event, matcher)
      const regex = regexOutcome(event, group)
      if (regex.kind === 'dropped') {
        lines.push({name, status: S.DROPPED, detail: REGEX_DETAILS.dropped})
        continue
      }
      if (table && isToolEvent(event, H.DROID, H.CLAUDE_CODE) && narrows(matcher)) {
        if (!EXACT_NAMES.test(matcher)) {
          const detail = 'regex matcher kept as written; Claude Code tests it against Claude Code tool names'
          lines.push({name, status: S.APPROXIMATED, detail})
        } else if (mappedMatcher(matcher, table, H.DROID) === null) {
          const detail = 'no listed tool has a Claude Code counterpart, so the group is not delivered'
          lines.push({name, status: S.DROPPED, detail})
          continue
        }
      }
      if (regex.kind === 'mapped') {
        const detail =
          `${REGEX_DETAILS.mapped} ${regex.rules.join(', ')}; Claude Code tests each subcommand and runs the hook ` +
          'when it cannot split a command' +
          (regex.rules.length > 1 ? '; a command matching several patterns runs it once per pattern' : '')
        lines.push({name, status: S.APPROXIMATED, detail})
      }
      if (regex.kind === 'warning') lines.push({name, status: S.WARNING, detail: REGEX_DETAILS.warning})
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
  return lines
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
      const toolEvent = isToolEvent(event, H.CLAUDE_CODE, H.DROID)
      if (toolEvent && EXACT_NAMES.test(matcher)) {
        const names = matcher.split(/[|,\s]+/)
        if (!table?.matcherAdditions && names.includes('Edit') && !names.includes('ApplyPatch'))
          approximated('Droid does not alias ApplyPatch to Edit, so this hook skips ApplyPatch edits')
      } else if (toolEvent) {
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

/**
 * Codex's plugin variables renamed inside the JSON string values of `text`, matched on the decoded value so an
 * escaped `\u0024PLUGIN_ROOT` is renamed and `$PLUGIN_ROOT\u005fX` is not. Only the raw characters of each match are
 * replaced; every other byte, escapes included, stays as written.
 */
function rewriteCodexVariablesInJson(text: string): string {
  const edits: Edit[] = []
  visit(text, {
    onLiteralValue(value, offset, length) {
      if (typeof value !== 'string') return
      // starts[i] is the raw offset, inside the quotes, of the decoded value's UTF-16 unit i.
      const raw = text.slice(offset + 1, offset + length - 1)
      const starts: number[] = []
      for (let at = 0; at < raw.length;) {
        starts.push(at)
        at += raw[at] !== '\\' ? 1 : raw[at + 1] === 'u' ? 6 : 2
      }
      starts.push(raw.length)
      for (const match of value.matchAll(CODEX_VARIABLE)) {
        const [from, to] = [starts[match.index], starts[match.index + match[0].length]]
        edits.push({offset: offset + 1 + from, length: to - from, content: rewriteCodexVariables(match[0])})
      }
    },
  })
  return applyEdits(text, edits)
}
/** Spec 0007 §5: the Codex handler types each harness runs as Codex does; Codex skips every other type. */
const CODEX_HANDLERS: Readonly<Record<PluginHarnessId, readonly string[]>> = {
  [H.DROID]: ['command'],
  [H.CLAUDE_CODE]: ['command', 'mcp_tool'],
  [H.CODEX]: ['command', 'mcp_tool'],
}
const removedHandler = (handler: unknown, harness: PluginHarnessId) =>
  isObject(handler) && typeof handler.type === 'string' && !CODEX_HANDLERS[harness].includes(handler.type)

/**
 * Spec 0007 §5: a Codex hooks file as `harness` receives it, by targeted edits only. Events Codex does not run are
 * removed, as are handlers the harness would run where Codex does not, with a group left without handlers and an
 * event left without groups; then Codex's plugin variables become the `CLAUDE_` names. Tool names are compile's.
 */
export function codexHooksFor(text: string, harness: PluginHarnessId): string {
  let document: unknown
  try {
    document = JSON.parse(text)
  } catch {
    return text
  }
  const map = eventMap(document)
  const removals: Array<Array<string | number>> = []
  for (const [event, groups] of Object.entries(map?.events ?? {})) {
    const path = [...map!.path, event]
    if (!runs(CODEX_DIALECT, event)) {
      removals.push(path)
      continue
    }
    if (!Array.isArray(groups)) continue
    const emptied: number[] = []
    groups.forEach((group, index) => {
      const handlers = isObject(group) && Array.isArray(group.hooks) ? (group.hooks as unknown[]) : []
      const removed = handlers.flatMap((handler, at) => (removedHandler(handler, harness) ? [at] : []))
      if (removed.length && removed.length === handlers.length) emptied.push(index)
      // From the last index back, so each remaining index still names its handler.
      else for (const at of removed.reverse()) removals.push([...path, index, 'hooks', at])
    })
    if (emptied.length && emptied.length === groups.length) removals.push(path)
    // After every handler edit, and from the last group back: removing a group shifts only the ones after it.
    else removals.push(...emptied.reverse().map((index) => [...path, index]))
  }
  return rewriteCodexVariablesInJson(removals.reduce(removeAt, text))
}

/** Spec 0007 §5: how a narrowing matcher's meaning changes from the `from` dialect to `to`, when it does. */
function matchedFieldDetail(event: string, from: PluginDialect, to: PluginHarnessId): string | undefined {
  const [source, field] = [HOOK_MATCH_FIELDS[from][event], HOOK_MATCH_FIELDS[to][event]]
  const [sourceName, name] = [HARNESS_NAMES[from], HARNESS_NAMES[to]]
  if (source === field) return undefined
  if (field === null) return `${name} ignores the matcher, so this hook runs on every ${event}`
  if (source === null)
    return `${sourceName} ignores this matcher; ${name} tests it against ${field}, so this hook may run less often`
  return `${name} tests this matcher against ${field}, ${sourceName} against ${source}`
}

/**
 * Spec 0007 §5 report lines for a Codex hooks document delivered to `harness`: events either side does not run,
 * matchers compile maps through `table` (none without it) or that change meaning, and handlers that change.
 */
export function codexHookLines(document: unknown, harness: PluginHarnessId, table?: DialectTable): Line[] {
  const target = HARNESS_NAMES[harness]
  const lines: Line[] = []
  for (const [event, groups] of Object.entries(eventMap(document)?.events ?? {})) {
    const skipping = !runs(CODEX_DIALECT, event) ? 'Codex' : !runs(harness, event) ? target : undefined
    if (skipping) {
      lines.push({name: event, status: S.DROPPED, detail: `${skipping} does not run ${event} hooks`})
      continue
    }
    for (const group of Array.isArray(groups) ? groups : []) {
      if (!isObject(group)) continue
      const matcher = matcherOf(group)
      const name = groupName(event, matcher)
      const line = (status: Line['status'], detail: string) => lines.push({name, status, detail})
      if (!narrows(matcher)) {
        // A match-all matcher means the same everywhere; only its handlers can change.
      } else if (table && isToolEvent(event, CODEX_DIALECT, harness)) {
        const names = matcherNames(matcher, CODEX_DIALECT)
        const servers = [...new Set(names ?? [])].filter((tool) =>
          table.matcherPrefixes?.some((prefix) => tool.startsWith(prefix)),
        )
        if (!names) line(S.APPROXIMATED, `regex tested against ${target} tool names`)
        else if (mappedMatcher(matcher, table, CODEX_DIALECT) === null) {
          line(S.DROPPED, `no ${target} tool matches`)
          continue
        } else if (servers.length)
          line(S.APPROXIMATED, `${servers.join(', ')} kept as written; plugin server names differ per harness`)
      } else {
        const detail = matchedFieldDetail(event, CODEX_DIALECT, harness)
        if (detail) line(S.APPROXIMATED, detail)
      }
      for (const handler of Array.isArray(group.hooks) ? group.hooks : []) {
        if (!isObject(handler) || typeof handler.type !== 'string' || handler.type === 'command') continue
        if (!removedHandler(handler, harness))
          line(
            S.APPROXIMATED,
            `mcp_tool calls server "${String(handler.server)}"; check that ${target} names the plugin's server that way`,
          )
        else
          line(
            S.DROPPED,
            `${handler.type} handler removed: ${handler.type === 'mcp_tool' ? `${target} does not run it` : 'Codex skips it'}`,
          )
      }
    }
  }
  return lines
}

/**
 * Spec 0008 §4: Codex's hookable tools and their aliases (Codex hooks docs). Codex also matches other local function
 * tools such as `update_plan`, so a name outside this set may still match; any `mcp__` name is an MCP tool.
 */
export const CODEX_TOOL_NAMES: ReadonlySet<string> = new Set([
  'Bash',
  'apply_patch',
  'Edit',
  'Write',
  'Agent',
  'spawn_agent',
])
const isCodexToolName = (name: string) => CODEX_TOOL_NAMES.has(name) || name.startsWith('mcp__')

/**
 * Spec 0008 §4: a Droid, Claude Code or Agent Plugins (no dialect) hooks file as Codex receives it, by targeted edits
 * only, with its report lines. Droid's variables are renamed and `commandRegex` removed; events Codex does not run,
 * handlers it skips, and groups and events left empty are removed. Matchers and tool names are kept as written. A bare
 * event map stays bare; the emitter wraps it.
 */
export function codexHooks(text: string, dialect: PluginDialect | undefined): {text: string; lines: Line[]} {
  let document: unknown
  try {
    document = JSON.parse(text)
  } catch {
    return {text, lines: []}
  }
  const from = dialect ?? H.CLAUDE_CODE
  const droid = dialect === H.DROID
  const map = eventMap(document)
  const lines: Line[] = []
  const regexRemovals: Array<Array<string | number>> = []
  const removals: Array<Array<string | number>> = []
  for (const [event, groups] of Object.entries(map?.events ?? {})) {
    const path = [...map!.path, event]
    if (!runs(CODEX_DIALECT, event)) {
      lines.push({name: event, status: S.DROPPED, detail: `Codex does not run ${event} hooks`})
      removals.push(path)
      continue
    }
    if (!Array.isArray(groups)) continue
    const emptied: number[] = []
    groups.forEach((group, index) => {
      if (!isObject(group)) return
      const matcher = matcherOf(group)
      const name = groupName(event, matcher)
      const line = (status: Line['status'], detail: string) => lines.push({name, status, detail})
      if (droid && 'commandRegex' in group) {
        regexRemovals.push([...path, index, 'commandRegex'])
        line(S.WARNING, 'commandRegex not carried; the hook runs for every command')
      }
      if (narrows(matcher) && runs(from, event)) {
        if (isToolEvent(event, from, CODEX_DIALECT)) {
          for (const tool of new Set(matcherNames(matcher, CODEX_DIALECT) ?? []))
            if (!isCodexToolName(tool)) line(S.WARNING, `${tool} is not a known Codex tool name; check that it matches`)
        } else {
          const detail = matchedFieldDetail(event, from, H.CODEX)
          if (detail) line(S.APPROXIMATED, detail)
        }
      }
      const handlers = Array.isArray(group.hooks) ? (group.hooks as unknown[]) : []
      const removed: number[] = []
      handlers.forEach((handler, at) => {
        if (!isObject(handler) || typeof handler.type !== 'string' || handler.type === 'command') return
        if (removedHandler(handler, H.CODEX)) {
          removed.push(at)
          line(S.DROPPED, `Codex does not run hook handlers of type "${handler.type}"`)
        } else
          line(
            S.APPROXIMATED,
            `mcp_tool calls server "${String(handler.server)}"; check that Codex names the plugin's server that way`,
          )
      })
      if (removed.length && removed.length === handlers.length) emptied.push(index)
      // From the last index back, so each remaining index still names its handler.
      else for (const at of removed.reverse()) removals.push([...path, index, 'hooks', at])
    })
    if (emptied.length && emptied.length === groups.length) removals.push(path)
    // After every handler edit, and from the last group back: removing a group shifts only the ones after it.
    else removals.push(...emptied.reverse().map((index) => [...path, index]))
  }
  const renamed = droid ? rewriteDroidVariables(text) : text
  return {text: [...regexRemovals, ...removals].reduce(removeAt, renamed), lines}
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
  if (!component.dialect || component.dialect === harness || component.dialect === CODEX_DIALECT) return []
  const table = compile ? COMPILE_SUPPORT[harness]?.normalize.dialects[component.dialect] : undefined
  const hooks = () => parseJson(component.files.find((file) => file.path === `${component.root}/hooks.json`))
  if (harness === H.DROID) return component.kind === K.HOOK ? claudeHooksForDroid(hooks(), table) : []
  const lines: Line[] = []
  if (component.kind === K.HOOK) lines.push(...droidHooksForClaude(hooks(), table))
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
