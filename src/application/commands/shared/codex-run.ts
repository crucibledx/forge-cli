import {homedir} from 'node:os'
import {join} from 'node:path'

import type {HarnessDefinition} from '@domain/harnesses'
import {getAllHarnesses, withDestinationVars} from '@domain/harnesses'
import type {CodexLinkCandidate} from '@domain/sync/codex-loose'
import {
  CODEX_ID,
  CODEX_LOOSE_MESSAGES as CM,
  codexLinkCandidates,
  movedCodexHome,
  shown,
} from '@domain/sync/codex-loose'
import type {LinkedEntries} from '@domain/sync/linked'
import {behindLink} from '@domain/sync/linked'
import type {SyncState} from '@domain/sync/state'
import {findLinkedPaths} from '@infrastructure/fs/linked'
import type {CodexHomeDestination} from '@infrastructure/plugins'
import {codexHomeDestination, homeRelative, readCodexActivationRecord, samePath} from '@infrastructure/plugins'

/** What spec 0009 §1 resolves once per run: the definitions with `$CODEX_HOME` substituted. */
export interface CodexRun {
  harnesses: HarnessDefinition[]
  /** User scope with Codex enabled only. */
  home?: CodexHomeDestination
}

/** `$CODEX_HOME` is resolved only for a user-scope run with Codex enabled, so other users never depend on it. */
export async function prepareCodexRun(global: boolean, codexEnabled: boolean, home = homedir()): Promise<CodexRun> {
  const all = getAllHarnesses()
  const others = all.filter(({id}) => id !== CODEX_ID)
  const codexHome =
    global && codexEnabled ? await codexHomeDestination(process.env, home, process.cwd(), others) : undefined
  return {harnesses: withDestinationVars(all, {CODEX_HOME: codexHome?.relative ?? null}, global), home: codexHome}
}

/**
 * Spec 0009 §1: the Codex paths that are symlinks or junctions, among those `paths` (the run's Codex targets and tracked
 * entries) lie under. A tracked path behind a link must never be read, so they are checked with Codex disabled too; a
 * folder nothing uses is never inspected.
 */
export async function findCodexLinks(
  root: string,
  run: CodexRun,
  global: boolean,
  paths: readonly string[],
): Promise<CodexLinkCandidate[]> {
  const codex = run.harnesses.find(({id}) => id === CODEX_ID)
  if (!codex) return []
  const used = codexLinkCandidates(codex, global).filter(({path}) => paths.some((item) => behindLink(item, path)))
  return findLinkedPaths(root, used)
}

export const codexEnabledIn = (config: {harnesses: readonly {id: string; enabled?: boolean}[]}) =>
  config.harnesses.some(({id, enabled}) => id === CODEX_ID && enabled !== false)

/** Spec 0009 §1: each tracked path behind a link, which status and health do not read. */
export const notCheckedLines = (linked: readonly LinkedEntries[], global: boolean) =>
  linked.flatMap(({link, entries}) =>
    Object.keys(entries).map((path) => CM.notChecked(shown(path, global), shown(link, global))),
  )

/** Spec 0009 §1's unusable and moved `$CODEX_HOME` lines for a user-scope sync with Codex enabled. */
export async function codexHomeLines(run: CodexRun, state: SyncState, home = homedir()): Promise<string[]> {
  if (!run.home) return []
  const {path, relative: current, problem} = run.home
  const lexical = await homeRelative(path, home)
  const lines = problem
    ? [CM.unusableHome(lexical === null ? path : lexical === '' ? '~' : `~/${lexical}`, problem)]
    : []
  // An unusable home is still the current one: deliveries tracked under it did not move.
  const currentFolder = current ?? lexical
  const recordedHome = (await readCodexActivationRecord(home)).record.codexHome
  const recorded = recordedHome && !samePath(recordedHome, path) ? await homeRelative(recordedHome, home, true) : null
  const moved = movedCodexHome(
    state,
    (folder) => Boolean(currentFolder) && samePath(join(home, folder), join(home, currentFolder!)),
    recorded || undefined,
  )
  if (moved) lines.push(CM.movedHome(moved.folder, moved.count))
  return lines
}
