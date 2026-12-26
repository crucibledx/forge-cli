import {portablePath} from '../../portable-path'
import {harnessFolder} from '../../sync/layout'
import type {HarnessDefinition} from '../types'

export const CODEX_HOME_PROBLEMS = {
  MISSING: 'missing',
  OUTSIDE: 'outside',
  HOME: 'home',
  INSIDE: 'inside',
} as const

export type CodexHomeProblem =
  | {kind: typeof CODEX_HOME_PROBLEMS.MISSING | typeof CODEX_HOME_PROBLEMS.OUTSIDE | typeof CODEX_HOME_PROBLEMS.HOME}
  | {kind: typeof CODEX_HOME_PROBLEMS.INSIDE; harness: string}

/**
 * The home folders a harness's user-scope destinations claim: a dot folder as a whole (`.factory`), any other
 * destination only itself (`Documents/Cline/Rules`), so a folder such as `~/Documents` stays usable.
 */
export function harnessHomeFolders(harness: HarnessDefinition): string[] {
  const folders = harness.targetMappings.map(({destination}) => {
    const folder = (destination.global ?? destination.project).replace(/\/+$/, '')
    return folder.startsWith('.') ? harnessFolder(folder) : folder
  })
  return [...new Set(folders)]
}

/**
 * Spec 0009 §1: why a `$CODEX_HOME`, given by its real path relative to the real home (portable, `''` for the home
 * itself, `..` first when outside), cannot take forge's deliveries; null when it can. `harnesses` are the other
 * harnesses whose folders it must not be inside.
 */
export function codexHomeProblem(relative: string, harnesses: readonly HarnessDefinition[]): CodexHomeProblem | null {
  if (relative === '') return {kind: CODEX_HOME_PROBLEMS.HOME}
  if (relative === '..' || relative.startsWith('../') || /^([a-z]:)?\//i.test(relative))
    return {kind: CODEX_HOME_PROBLEMS.OUTSIDE}
  const path = portablePath(relative)
  for (const harness of harnesses)
    for (const folder of harnessHomeFolders(harness).map(portablePath))
      if (path === folder || path.startsWith(`${folder}/`))
        return {kind: CODEX_HOME_PROBLEMS.INSIDE, harness: harness.name}
  return null
}
