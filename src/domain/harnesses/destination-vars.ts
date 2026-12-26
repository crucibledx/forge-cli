import {isGlobalMode} from '../scope'
import type {HarnessDefinition, TargetMapping} from './types'

/** Per-run values of the variables a destination may name, home-relative; null when the run cannot use one. */
export interface DestinationVars {
  CODEX_HOME: string | null
}

const VARIABLE = /\$([A-Z_]+)/g

const substitute = (destination: string, vars: DestinationVars): string | null => {
  let unresolved = false
  const value = destination.replace(VARIABLE, (match, name: string) => {
    const replacement = Object.hasOwn(vars, name) ? vars[name as keyof DestinationVars] : undefined
    if (typeof replacement === 'string') return replacement.replace(/\/$/, '')
    unresolved = true
    return match
  })
  return unresolved ? null : value
}

/**
 * Spec 0009 §1: the definitions with every `$VAR` in a destination replaced by its value. A mapping whose destination
 * at the run's scope (`global`: user scope) names a variable without a value is left out, so nothing is written there. Returns new objects
 * and never changes the registry.
 */
export function withDestinationVars(
  harnesses: readonly HarnessDefinition[],
  vars: DestinationVars,
  global = isGlobalMode(),
): HarnessDefinition[] {
  return harnesses.map((harness) => ({
    ...harness,
    targetMappings: harness.targetMappings.flatMap((mapping): TargetMapping[] => {
      const project = substitute(mapping.destination.project, vars)
      const target = mapping.destination.global === undefined ? undefined : substitute(mapping.destination.global, vars)
      if ((global && mapping.destination.global !== undefined ? target : project) === null) return []
      return [
        {
          ...mapping,
          destination: {
            project: project ?? mapping.destination.project,
            ...(mapping.destination.global !== undefined && {global: target ?? mapping.destination.global}),
          },
        },
      ]
    }),
  }))
}
