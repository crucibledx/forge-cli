import {parse as parseYaml} from 'yaml'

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

/** Part 1 interim (spec 0006 §4): Droid tools Claude Code has under another name or not at all. */
const DROID_ONLY_TOOLS = /\b(Execute|Create|ApplyPatch|FetchUrl|Task|LS)\b/
const CLAUDE_ONLY_TOOLS = /\b(Bash|Write|WebFetch|Agent|MultiEdit|NotebookEdit|BashOutput|KillShell)\b/g
/** Droid reads a matcher of only these characters as a list of exact tool names; any other is a regex. */
const EXACT_NAMES = /^[A-Za-z0-9_\- |,]*$/
const INTERIM_DROP = 'tool-name mapping arrives with forge-cli#115 part 2'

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

/** The event map of a parsed hooks file, bare or wrapped; anything else is left to validation. */
function eventMap(document: unknown): Record<string, unknown> | undefined {
  const events = isObject(document) && 'hooks' in document ? document.hooks : document
  return isObject(events) ? events : undefined
}

const groupName = (event: string, matcher: string) => (matcher ? `${event}/${matcher}` : event)
const matcherOf = (group: Record<string, unknown>) => (typeof group.matcher === 'string' ? group.matcher : '')

/**
 * The Claude Code copy of a Droid-dialect hooks document, edited in place: tool-event groups naming a Droid-only tool
 * are removed (part 1 interim) and `commandRegex` is removed. Returns the report lines and whether anything changed.
 */
export function droidHooksForClaude(document: unknown): {changed: boolean; lines: Line[]} {
  const events = eventMap(document)
  const lines: Line[] = []
  let changed = false
  for (const [event, groups] of Object.entries(events ?? {})) {
    if (!Array.isArray(groups)) continue
    const kept = groups.filter((group) => {
      if (!isObject(group)) return true
      const matcher = matcherOf(group)
      const name = groupName(event, matcher)
      if (isToolEvent(event) && DROID_ONLY_TOOLS.test(matcher)) {
        lines.push({name, status: S.DROPPED, detail: INTERIM_DROP})
        return false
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
      return true
    })
    if (kept.length === groups.length) continue
    changed = true
    if (kept.length) events![event] = kept
    else delete events![event]
  }
  return {changed, lines}
}

/** Report lines for a Claude-dialect hooks document delivered to Droid unchanged. */
export function claudeHooksForDroid(document: unknown): Line[] {
  const lines: Line[] = []
  for (const [event, groups] of Object.entries(eventMap(document) ?? {})) {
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
        if (names.includes('Edit') && !names.includes('ApplyPatch'))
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

function agentTools(component: PluginComponent): string[] {
  const frontmatter = /^---\r?\n([\s\S]*?)\r?\n---/.exec(decoder.decode(component.files[0].content))
  try {
    const data: unknown = frontmatter && parseYaml(frontmatter[1], {logLevel: 'error'})
    const tools = isObject(data) ? data.tools : undefined
    if (tools === undefined || tools === null) return []
    return (Array.isArray(tools) ? tools.map(String) : String(tools).split(',')).map((tool) => tool.trim())
  } catch {
    return []
  }
}

/**
 * Spec 0006 §4 report lines for a native component delivered to the harness it was not written for: what the
 * emitter removed, and what reaches the harness unchanged but behaves differently there.
 */
export function dialectEntries(component: PluginComponent, harness: PluginHarnessId): Line[] {
  if (!component.dialect || component.dialect === harness) return []
  const hooks = () => parseJson(component.files.find((file) => file.path === `${component.root}/hooks.json`))
  if (harness === H.DROID) return component.kind === K.HOOK ? claudeHooksForDroid(hooks()) : []
  const lines: Line[] = []
  if (component.kind === K.HOOK) lines.push(...droidHooksForClaude(hooks()).lines)
  const tools = component.kind === K.AGENT ? agentTools(component).filter(Boolean) : []
  if (tools.length)
    lines.push({name: component.name, status: S.APPROXIMATED, detail: `tool names not mapped: ${tools.join(', ')}`})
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
