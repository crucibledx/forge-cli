import type {ComponentKind} from '../harnesses/types'
import {COMPONENT_KINDS as K} from '../harnesses/types'
import {hasBareHookMap} from './hooks'
import type {PluginComponent, PluginHarnessId, PluginPackage} from './types'
import {PLUGIN_HARNESS_IDS, PLUGIN_HARNESSES as H} from './types'

export const PORTABILITY_STATUSES = {ADAPTED: 'adapted', APPROXIMATED: 'approximated', DROPPED: 'dropped'} as const
export type PortabilityStatus = (typeof PORTABILITY_STATUSES)[keyof typeof PORTABILITY_STATUSES]

export interface PortabilityEntry {
  kind: ComponentKind
  name: string
  status: PortabilityStatus
  detail: string
}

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

export function portabilityReport(pkg: PluginPackage): Record<PluginHarnessId, PortabilityEntry[]> {
  return Object.fromEntries(
    PLUGIN_HARNESS_IDS.map((harness) => [
      harness,
      pkg.components[harness].flatMap((component) => {
        const entry = ADAPTATIONS[harness][component.kind]?.(component, pkg.manifest.name)
        return entry ? [{kind: component.kind, name: component.name, ...entry}] : []
      }),
    ]),
  ) as Record<PluginHarnessId, PortabilityEntry[]>
}
