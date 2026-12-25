import {getHarness, resolveHarnessByPath} from '../harnesses'
import {codexSkillProblem} from '../harnesses/codex/skills'
import type {HarnessDefinition} from '../harnesses/types'
import {PLUGIN_HARNESSES} from '../plugins/types'
import type {SyncState} from './state'
import type {ResolvedTarget, SyncFileSummary} from './types'
import {SYNC_FILE_STATUSES as S} from './types'

export const CODEX_ID = PLUGIN_HARNESSES.CODEX
/** Harnesses that also read the `.agents/skills/` folders and document no rule for two skills of one name. */
const SKILL_FOLDER_READERS = ['cursor', 'copilot']
const SKILL_FILE = 'SKILL.md'

export const CODEX_LOOSE_MESSAGES = {
  skillSkipped: (dir: string, problem: string) => `skill ${dir}: Codex skips it: ${problem}; fix its SKILL.md`,
  listedTwice: (names: string, folder: string) =>
    `Codex: ${names} also read ${folder}; skills forge delivers to them are listed twice there`,
  upgrade: (kinds: string) => `Codex: forge now also delivers ${kinds} to Codex (v0.12.0); see docs/codex.md`,
}

const list = (items: readonly string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? '')

/** Codex's destination folders at this scope, each with the canonical folder it delivers (`skills`). */
function looseFolders(global: boolean): {kind: string; folder: string}[] {
  return getHarness(CODEX_ID).targetMappings.map(({sourceGlob, destination}) => ({
    kind: sourceGlob.split('/')[0],
    folder: global ? (destination.global ?? destination.project) : destination.project,
  }))
}

const skillsFolder = (global: boolean) => looseFolders(global).find(({kind}) => kind === 'skills')?.folder

/** Spec 0009 §2: Codex's skill skip rules as warnings; the skills are delivered either way. */
export function codexSkillLines(targets: readonly ResolvedTarget[], global: boolean): string[] {
  const skills = skillsFolder(global)
  if (!skills) return []
  return targets
    .filter(
      ({harnessId, targetPath}) =>
        harnessId === CODEX_ID && targetPath.startsWith(skills) && targetPath.endsWith(`/${SKILL_FILE}`),
    )
    .flatMap(({targetPath, content}) => {
      const dir = targetPath.slice(skills.length, -SKILL_FILE.length - 1)
      const problem = codexSkillProblem(content, dir.split('/').at(-1)!)
      return problem ? [CODEX_LOOSE_MESSAGES.skillSkipped(dir, problem)] : []
    })
}

/** Spec 0009 §2: the enabled harnesses that also read the folder this run delivers Codex skills to. */
export function codexListedTwiceLine(
  enabled: readonly HarnessDefinition[],
  targets: readonly ResolvedTarget[],
  global: boolean,
): string | null {
  const skills = skillsFolder(global)
  if (!skills || !targets.some(({harnessId, targetPath}) => harnessId === CODEX_ID && targetPath.startsWith(skills)))
    return null
  const readers = enabled.filter(({id}) => SKILL_FOLDER_READERS.includes(id)).map(({name}) => name)
  return readers.length ? CODEX_LOOSE_MESSAGES.listedTwice(list(readers), global ? `~/${skills}` : skills) : null
}

/**
 * Spec 0009 §1, first sync after upgrading: the plan writes Codex loose files while no tracked path of this scope is
 * Codex's yet. Names the kinds the plan writes, in mapping order.
 */
export function codexUpgradeLine(
  summaries: readonly SyncFileSummary[],
  state: SyncState,
  global: boolean,
): string | null {
  if (Object.keys(state.files).some((path) => resolveHarnessByPath(path)?.id === CODEX_ID)) return null
  const folders = looseFolders(global)
  const written = new Set(
    summaries
      .filter(({harnessId, status}) => harnessId === CODEX_ID && (status === S.NEW || status === S.UPDATE))
      .map(({targetPath}) => folders.find(({folder}) => targetPath.startsWith(folder))?.kind),
  )
  const kinds = [...new Set(folders.map(({kind}) => kind))].filter((kind) => written.has(kind))
  return kinds.length ? CODEX_LOOSE_MESSAGES.upgrade(list(kinds)) : null
}
