import type {ComponentKind} from '../harnesses/types'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import {dialectEntries} from './dialect'
import {hasBareHookMap} from './hooks'
import type {PluginComponent, PluginHarnessId, PluginManifest, PluginPackage, PortabilityEntry} from './types'
import {PLUGIN_HARNESS_IDS, PLUGIN_HARNESSES as H, PORTABILITY_STATUSES} from './types'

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
    ...(manifest.droppedFields ?? []).map((field) => entry(field, `manifest field "${field}" is not delivered`)),
  ]
}

export function portabilityReport(pkg: PluginPackage): Record<PluginHarnessId, PortabilityEntry[]> {
  return Object.fromEntries(
    PLUGIN_HARNESS_IDS.map((harness) => [
      harness,
      [
        ...manifestEntries(pkg.manifest, harness),
        ...pkg.components[harness].flatMap((component) => {
          const entry = ADAPTATIONS[harness][component.kind]?.(component, pkg.manifest.name)
          return [
            ...(entry ? [{kind: component.kind, name: component.name, ...entry}] : []),
            ...dialectEntries(component, harness).map((line) => ({kind: component.kind, ...line})),
          ]
        }),
      ],
    ]),
  ) as Record<PluginHarnessId, PortabilityEntry[]>
}
