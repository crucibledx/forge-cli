import {COMPONENT_KINDS as K} from '../harnesses/types'
import type {PluginComponent, PluginHarnessId, PluginPackage, PortabilityEntry} from './types'
import {CODEX_DIALECT, PORTABILITY_STATUSES as S} from './types'

type Line = Omit<PortabilityEntry, 'kind'>

export const CODEX_MESSAGES = {
  hooksLater: 'Codex hooks are delivered from the next release',
  mcpLater: 'Codex MCP servers are delivered from the next release',
  nestedSkill: (skill: string) =>
    `Droid and Claude Code load only skills/<name>/SKILL.md; this skill ships as a file of skill ${skill}`,
}

/** Spec 0007 §3 report lines for a Codex-dialect component: hooks and MCP servers are not delivered yet. */
export function codexLines(component: PluginComponent): Line[] {
  if (component.kind === K.HOOK)
    return [{name: `${component.root}/hooks.json`, status: S.DROPPED, detail: CODEX_MESSAGES.hooksLater}]
  if (component.kind === K.MCP) return [{name: component.root, status: S.DROPPED, detail: CODEX_MESSAGES.mcpLater}]
  return []
}

/** Spec 0007 §3: a `SKILL.md` below a skill's own, which Droid and Claude Code never load as a skill. */
export function nestedSkillLines(component: PluginComponent): Line[] {
  return component.files
    .filter((file) => file.path.endsWith('/SKILL.md') && file.path !== `${component.root}/SKILL.md`)
    .map((file) => ({name: file.path, status: S.APPROXIMATED, detail: CODEX_MESSAGES.nestedSkill(component.name)}))
}

/**
 * The harness's view of a package as the emitters write it: Codex-dialect hooks and MCP servers are left out until
 * they are delivered (spec 0007 §4, §5).
 */
export function codexForHarness(pkg: PluginPackage, harness: PluginHarnessId): PluginPackage {
  const components = pkg.components[harness]
  if (!components.some((component) => component.dialect === CODEX_DIALECT)) return pkg
  const delivered = components.filter(
    (component) => component.dialect !== CODEX_DIALECT || (component.kind !== K.HOOK && component.kind !== K.MCP),
  )
  return {...pkg, components: {...pkg.components, [harness]: delivered}}
}
