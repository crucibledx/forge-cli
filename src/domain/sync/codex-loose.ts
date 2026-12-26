import type {CodexHomeProblem} from '../harnesses'
import {CODEX_HOME_PROBLEMS, getAllHarnesses, getHarness, resolveHarnessByPath} from '../harnesses'
import {codexSkillProblem} from '../harnesses/codex/skills'
import type {HarnessDefinition} from '../harnesses/types'
import {PLUGIN_HARNESSES} from '../plugins/types'
import type {LinkedEntries} from './linked'
import {behindLink} from './linked'
import type {SyncState} from './state'
import type {ResolvedTarget, SyncFileSummary} from './types'
import {SYNC_FILE_STATUSES as S} from './types'

export const CODEX_ID = PLUGIN_HARNESSES.CODEX
/** Harnesses that also read the `.agents/skills/` folders and document no rule for two skills of one name. */
const SKILL_FOLDER_READERS = ['cursor', 'copilot']
const SKILL_FILE = 'SKILL.md'
const AGENTS_FILE = 'AGENTS.md'
const RULES_BLOCK_KEY = 'block.rules'

const HOME_REASONS = {
  [CODEX_HOME_PROBLEMS.MISSING]: 'missing: create it or run codex once',
  [CODEX_HOME_PROBLEMS.OUTSIDE]: 'outside your home directory',
  [CODEX_HOME_PROBLEMS.HOME]: 'your home directory',
} as const

export const CODEX_LOOSE_MESSAGES = {
  skillSkipped: (dir: string, problem: string) => `skill ${dir}: Codex skips it: ${problem}; fix its SKILL.md`,
  listedTwice: (names: string, folder: string) =>
    `Codex: ${names} also read ${folder}; skills forge delivers to them are listed twice there`,
  upgrade: (kinds: string) => `Codex: forge now also delivers ${kinds} to Codex (v0.12.0); see docs/codex.md`,
  unusableHome: (path: string, problem: CodexHomeProblem) =>
    `Codex: $CODEX_HOME (${path}) is ${problem.kind === CODEX_HOME_PROBLEMS.INSIDE ? `inside ${problem.harness}'s folder` : HOME_REASONS[problem.kind]}; agents and rules are not delivered`,
  movedHome: (folder: string, count: number) =>
    `Codex: CODEX_HOME changed; forge keeps what it delivered under ~/${folder} (${count} tracked items); delete them by hand`,
  linkDropped: (path: string, kinds: string) =>
    `Codex: ${path} is a symlink; forge does not write through it; ${kinds} are not delivered`,
  linkKept: (count: number, path: string, file: boolean) =>
    `Codex: forge keeps ${count} tracked items behind ${path} as they are until it is a real ${file ? 'file' : 'folder'} again`,
  notChecked: (path: string, link: string) => `${path}: not checked; ${link} is a symlink`,
  linkLeft: (path: string, count: number, paths: readonly string[]) =>
    `Codex: ${path} is a symlink; forge leaves ${count} tracked items behind it and no longer tracks them: ${paths.join(', ')}`,
}

/** A home-relative path as the user sees it at this scope. */
export const shown = (path: string, global: boolean) => (global ? `~/${path}` : path)

const list = (items: readonly string[]) =>
  items.length > 1 ? `${items.slice(0, -1).join(', ')} and ${items.at(-1)}` : (items[0] ?? '')

/** Codex's destination folders at this scope, each with the canonical folder it delivers (`skills`). */
function looseFolders(global: boolean, codex = getHarness(CODEX_ID)): {kind: string; folder: string}[] {
  return codex.targetMappings.map(({sourceGlob, destination}) => ({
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
  harnesses: readonly HarnessDefinition[] = getAllHarnesses(),
): string | null {
  if (Object.keys(state.files).some((path) => resolveHarnessByPath(path, harnesses)?.id === CODEX_ID)) return null
  const folders = looseFolders(
    global,
    harnesses.find(({id}) => id === CODEX_ID),
  )
  const written = new Set(
    summaries
      .filter(({harnessId, status}) => harnessId === CODEX_ID && (status === S.NEW || status === S.UPDATE))
      .map(({targetPath}) => folders.find(({folder}) => targetPath.startsWith(folder))?.kind),
  )
  const kinds = [...new Set(folders.map(({kind}) => kind))].filter((kind) => written.has(kind))
  return kinds.length ? CODEX_LOOSE_MESSAGES.upgrade(list(kinds)) : null
}

/** A Codex path forge writes through at this scope, with the canonical folders it delivers through it. */
export interface CodexLinkCandidate {
  path: string
  kinds: string[]
  /** A file such as `AGENTS.md`, not a folder. */
  file?: boolean
}

/** Spec 0009 §1: every folder on the way to a Codex destination at this scope, outermost first. */
export function codexLinkCandidates(codex: HarnessDefinition, global: boolean): CodexLinkCandidate[] {
  const candidates = new Map<string, Set<string>>()
  for (const {kind, folder} of looseFolders(global, codex)) {
    const segments = folder.split('/').filter(Boolean)
    for (let end = 1; end <= segments.length; end++) {
      const path = segments.slice(0, end).join('/')
      candidates.set(path, (candidates.get(path) ?? new Set()).add(kind))
    }
  }
  return [...candidates]
    .sort(([a], [b]) => a.split('/').length - b.split('/').length)
    .map(([path, kinds]) => ({path, kinds: [...kinds]}))
}

/** Spec 0009 §1: drops Codex targets through a linked path, with one line per link that dropped any. */
export function dropLinkedCodexTargets(
  targets: readonly ResolvedTarget[],
  links: readonly CodexLinkCandidate[],
  global: boolean,
): {targets: ResolvedTarget[]; lines: string[]} {
  const dropped = new Set<CodexLinkCandidate>()
  const kept = targets.filter((target) => {
    const link = target.harnessId === CODEX_ID ? links.find(({path}) => behindLink(target.targetPath, path)) : undefined
    if (link) dropped.add(link)
    return !link
  })
  const lines = links
    .filter((link) => dropped.has(link))
    .map(({path, kinds}) => CODEX_LOOSE_MESSAGES.linkDropped(shown(path, global), list(kinds)))
  return {targets: kept, lines}
}

/** Spec 0009 §1: the line for tracked entries a sync carries unchanged behind a link. */
export function linkKeptLines(
  linked: readonly LinkedEntries[],
  links: readonly CodexLinkCandidate[],
  global: boolean,
): string[] {
  return linked.map(({link, entries}) =>
    CODEX_LOOSE_MESSAGES.linkKept(
      Object.keys(entries).length,
      shown(link, global),
      links.find(({path}) => path === link)?.file === true,
    ),
  )
}

/**
 * Spec 0009 §1, moved `$CODEX_HOME`: the earlier home is the folder of a tracked `block.rules` entry that is not in the
 * current home, else `recorded` (the activation record's home, home-relative) when it is not the current one. Null
 * when neither names one or nothing is tracked under it.
 */
export function movedCodexHome(
  state: SyncState,
  isCurrent: (folder: string) => boolean,
  recorded?: string,
): {folder: string; count: number} | null {
  const block = Object.entries(state.files).find(
    ([path, entry]) => path.endsWith(`/${AGENTS_FILE}`) && Object.hasOwn(entry.ownedKeys ?? {}, RULES_BLOCK_KEY),
  )
  const blockFolder = block?.[0].slice(0, -AGENTS_FILE.length - 1)
  const folder =
    blockFolder !== undefined && !isCurrent(blockFolder)
      ? blockFolder
      : recorded !== undefined && !isCurrent(recorded)
        ? recorded
        : undefined
  if (folder === undefined) return null
  const count = Object.keys(state.files).filter((path) => behindLink(path, folder)).length
  return count ? {folder, count} : null
}
