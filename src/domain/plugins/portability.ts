import type {ComponentKind} from '../harnesses/types'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import {
  codexAssetLines,
  codexCommandSkips,
  codexLines,
  codexMcpFile,
  codexVariableLines,
  nestedSkillLines,
} from './codex'
import {codexHooks, COMMAND_REGEX_REASONS, dialectEntries} from './dialect'
import {hasBareHookMap} from './hooks'
import type {PluginComponent, PluginHarnessId, PluginPackage, PortabilityEntry} from './types'
import {
  CODEX_DIALECT,
  CODEX_EXTENSION_KEYS,
  PLUGIN_HARNESS_IDS,
  PLUGIN_HARNESSES as H,
  PLUGIN_LAYOUTS,
  PORTABILITY_STATUSES,
  VENDOR_NAMESPACES,
} from './types'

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
  [H.CODEX]: Object.fromEntries(
    (
      [
        [K.AGENT, 'agents'],
        [K.RULE, 'rules'],
        [K.OUTPUT_STYLE, 'output styles'],
        [K.LSP, 'LSP servers'],
        [K.SETTING, 'settings'],
      ] as const
    ).map(([kind, noun]) => [kind, () => ({status: S.DROPPED, detail: `Codex plugins do not load ${noun}`})]),
  ),
}

const OPENAI = VENDOR_NAMESPACES[H.CODEX]
/** Spec 0008 §1: a top-level `com.openai/` is the Codex layer, which Droid and Claude Code no longer receive. */
const openaiFolderLines = (pkg: PluginPackage): PortabilityEntry[] =>
  pkg.files.some((file) => file.path.startsWith(`${OPENAI}/`))
    ? [{kind: 'file', name: `${OPENAI}/`, status: S.DROPPED, detail: 'Codex extension folder, delivered to Codex only'}]
    : []

/** Spec 0006 §2 and 0008 §2: manifest fields one harness does not receive. A Codex package reaches Codex as it is. */
function manifestEntries({manifest, layout}: PluginPackage, harness: PluginHarnessId): PortabilityEntry[] {
  if (harness === H.CODEX && layout === PLUGIN_LAYOUTS.CODEX) return []
  const codex = harness === H.CODEX
  const passed = harness === H.DROID || codex ? Object.keys(manifest.passThrough ?? {}) : []
  const extensionKeys = codex
    ? Object.keys(manifest.openai ?? {}).filter((key) => !(CODEX_EXTENSION_KEYS as readonly string[]).includes(key))
    : []
  const entry = (name: string, detail: string): PortabilityEntry => ({
    kind: 'manifest',
    name,
    status: S.DROPPED,
    detail,
  })
  const notDelivered = (field: string) => `manifest field "${field}" is not delivered`
  return [
    ...passed.map((field) =>
      entry(field, `"${field}" is passed to Claude Code only; ${codex ? 'Codex' : 'Droid'} plugins do not read it`),
    ),
    ...(manifest.droppedFields ?? []).map(({field, detail}) => entry(field, detail ?? notDelivered(field))),
    ...extensionKeys.map((key) => entry(`extensions.${OPENAI}.${key}`, notDelivered(`extensions.${OPENAI}.${key}`))),
  ]
}

/** Spec 0008 §2–§4: what Codex does not receive, or runs differently, of a non-Codex package's component. */
function codexComponentEntries(pkg: PluginPackage, component: PluginComponent): Array<Omit<PortabilityEntry, 'kind'>> {
  if (pkg.layout === PLUGIN_LAYOUTS.CODEX) return []
  const entry = ADAPTATIONS[H.CODEX][component.kind]?.(component, pkg.manifest.name)
  if (entry) return [{name: component.name, ...entry}]
  if (component.kind === K.COMMAND)
    return codexCommandSkips(pkg.components[H.CODEX])
      .filter((skip) => skip.name === component.name)
      .map(({name, reason}) => ({name, status: S.WARNING, detail: `Codex skips command ${name}: ${reason}`}))
  if (component.kind === K.MCP) return codexMcpFile(component).lines
  const hooks =
    component.kind === K.HOOK && component.files.find((file) => file.path === `${component.root}/hooks.json`)
  return hooks ? codexHooks(new TextDecoder().decode(hooks.content), component.dialect).lines : []
}

/** The report lines for one component delivered to `harness`. */
function componentEntries(
  pkg: PluginPackage,
  harness: PluginHarnessId,
  component: PluginComponent,
  compile: boolean,
): PortabilityEntry[] {
  if (harness === H.CODEX) return codexComponentEntries(pkg, component).map((line) => ({kind: component.kind, ...line}))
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
        ...manifestEntries(pkg, harness),
        ...pkg.components[harness].flatMap((component) => componentEntries(pkg, harness, component, compile)),
        ...(harness === H.CODEX ? [] : openaiFolderLines(pkg)),
        ...(pkg.layout === PLUGIN_LAYOUTS.CODEX && harness !== H.CODEX ? codexAssetLines(pkg, harness) : []),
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
      const manifest = manifestEntries(pkg, harness).length
      if (manifest) parts.push(`${counted(manifest, ['manifest field', 'manifest fields'])} dropped`)
      return [harness, `${harness}: ${parts.join(', ') || 'nothing delivered'}`]
    }),
  ) as Record<PluginHarnessId, string>
}
