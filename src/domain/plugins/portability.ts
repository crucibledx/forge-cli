import type {ComponentKind} from '../harnesses/types'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import {codexAssetLines, codexLines, codexVariableLines, nestedSkillLines} from './codex'
import {COMMAND_REGEX_REASONS, dialectEntries} from './dialect'
import {hasBareHookMap} from './hooks'
import type {PluginComponent, PluginHarnessId, PluginManifest, PluginPackage, PortabilityEntry} from './types'
import {CODEX_DIALECT, PLUGIN_HARNESS_IDS, PLUGIN_HARNESSES as H, PLUGIN_LAYOUTS, PORTABILITY_STATUSES} from './types'

type Adaptation = (component: PluginComponent, plugin: string) => Omit<PortabilityEntry, 'kind' | 'name'> | null
const S = PORTABILITY_STATUSES
const settingsDropped: Adaptation = () => ({
  status: S.DROPPED,
  detail: 'plugin default settings are not applied in v0.8',
})

/** Spec 0003 §2: every kind not listed here is native for that harness. */
const ADAPTATIONS: Record<PluginHarnessId, Partial<Record<ComponentKind, Adaptation>>> = {
  [H.CLAUDE_CODE]: {
    [K.RULE]: (rule, plugin) => ({
      status: S.ADAPTED,
      detail: `rule file .claude/rules/${plugin}--${rule.name}.md${rule.pathScoped ? ' (paths frontmatter kept)' : ''}`,
    }),
    [K.SETTING]: settingsDropped,
    [K.HOOK]: (hooks) =>
      hasBareHookMap(hooks)
        ? {status: S.ADAPTED, detail: 'hooks.json event map wrapped in {"hooks": …}, the only shape Claude Code loads'}
        : null,
  },
  [H.DROID]: {
    [K.RULE]: (rule) =>
      rule.pathScoped
        ? {status: S.APPROXIMATED, detail: 'path-scoped rule delivered as always-on by the generated SessionStart hook'}
        : {status: S.ADAPTED, detail: 'generated SessionStart hook prints the rule text'},
    [K.LSP]: () => ({status: S.DROPPED, detail: 'Droid plugins do not load LSP servers'}),
    [K.SETTING]: settingsDropped,
  },
}

/** Spec 0006 §2: native manifest fields one harness does not receive. */
function manifestEntries(manifest: PluginManifest, harness: PluginHarnessId): PortabilityEntry[] {
  const passed = harness === H.DROID ? Object.keys(manifest.passThrough ?? {}) : []
  const entry = (name: string, detail: string): PortabilityEntry => ({
    kind: 'manifest',
    name,
    status: S.DROPPED,
    detail,
  })
  return [
    ...passed.map((field) => entry(field, `"${field}" is passed to Claude Code only; Droid plugins do not read it`)),
    ...(manifest.droppedFields ?? []).map(({field, detail}) =>
      entry(field, detail ?? `manifest field "${field}" is not delivered`),
    ),
  ]
}

/** The report lines for one component delivered to `harness`. */
function componentEntries(
  pkg: PluginPackage,
  harness: PluginHarnessId,
  component: PluginComponent,
  compile: boolean,
): PortabilityEntry[] {
  const entry = ADAPTATIONS[harness][component.kind]?.(component, pkg.manifest.name)
  const codex = pkg.layout === PLUGIN_LAYOUTS.CODEX
  return [
    ...(entry ? [{kind: component.kind, name: component.name, ...entry}] : []),
    ...(component.dialect === CODEX_DIALECT
      ? codexLines(component, harness, compile)
      : dialectEntries(component, harness, compile)),
    ...(codex && component.kind === K.SKILL ? nestedSkillLines(component) : []),
    ...(codex ? codexVariableLines(component, harness) : []),
  ].map((line) => ({kind: component.kind, ...line}))
}

/** `compile` says whether compile runs (the default), which maps tool names in components written for the other harness. */
interface ReportOptions {
  compile?: boolean
}

/** Spec 0003 §2 and spec 0006 §4–§5: per harness, what is not delivered natively. */
export function portabilityReport(
  pkg: PluginPackage,
  {compile = true}: ReportOptions = {},
): Record<PluginHarnessId, PortabilityEntry[]> {
  return Object.fromEntries(
    PLUGIN_HARNESS_IDS.map((harness) => [
      harness,
      [
        ...manifestEntries(pkg.manifest, harness),
        ...pkg.components[harness].flatMap((component) => componentEntries(pkg, harness, component, compile)),
        ...(pkg.layout === PLUGIN_LAYOUTS.CODEX ? codexAssetLines(pkg, harness) : []),
      ],
    ]),
  ) as Record<PluginHarnessId, PortabilityEntry[]>
}

const KIND_NOUNS: Readonly<Record<ComponentKind, readonly [string, string]>> = {
  [K.SKILL]: ['skill', 'skills'],
  [K.RULE]: ['rule', 'rules'],
  [K.COMMAND]: ['command', 'commands'],
  [K.AGENT]: ['agent', 'agents'],
  [K.HOOK]: ['hook', 'hooks'],
  [K.MCP]: ['MCP config', 'MCP configs'],
  [K.LSP]: ['LSP config', 'LSP configs'],
  [K.OUTPUT_STYLE]: ['output style', 'output styles'],
  [K.SETTING]: ['settings file', 'settings files'],
}
const counted = (count: number, [one, many]: readonly [string, string]) => `${count} ${count === 1 ? one : many}`

/**
 * Spec 0006 §7: one line per harness, `<harness>: <n> <kind> (<n> <status>, …), …`, counting the components of each
 * kind and how many of them have a report line of each status. Hooks with `commandRegex` lines name what happened to
 * the pattern instead: `1 hook (approximated: commandRegex mapped to if; warning: commandRegex removed)`.
 */
export function portabilitySummary(
  pkg: PluginPackage,
  {compile = true}: ReportOptions = {},
): Record<PluginHarnessId, string> {
  return Object.fromEntries(
    PLUGIN_HARNESS_IDS.map((harness) => {
      const parts = Object.values(K).flatMap((kind) => {
        const components = pkg.components[harness].filter((component) => component.kind === kind)
        if (!components.length) return []
        const entries = components.map((component) => componentEntries(pkg, harness, component, compile))
        const reasons = COMMAND_REGEX_REASONS.filter(({status, of}) =>
          entries.flat().some((entry) => entry.status === status && of(entry.detail)),
        ).map(({status, reason}) => `${status}: ${reason}`)
        const counts = Object.values(S).flatMap((status) => {
          const count = entries.filter((lines) => lines.some((entry) => entry.status === status)).length
          return count ? [`${count} ${status}`] : []
        })
        const detail = reasons.length ? reasons.join('; ') : counts.join(', ')
        return [counted(components.length, KIND_NOUNS[kind]) + (detail ? ` (${detail})` : '')]
      })
      const manifest = manifestEntries(pkg.manifest, harness).length
      if (manifest) parts.push(`${counted(manifest, ['manifest field', 'manifest fields'])} dropped`)
      return [harness, `${harness}: ${parts.join(', ') || 'nothing delivered'}`]
    }),
  ) as Record<PluginHarnessId, string>
}
