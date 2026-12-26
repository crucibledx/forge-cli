import {realpath} from 'node:fs/promises'
import {homedir} from 'node:os'
import {join} from 'node:path'

import type {HarnessDefinition} from '@domain/harnesses'
import {getAllHarnesses, withDestinationVars} from '@domain/harnesses'
import type {CodexLinkCandidate} from '@domain/sync/codex-loose'
import {CODEX_ID, CODEX_LOOSE_MESSAGES as CM, codexLinkCandidates, movedCodexHome} from '@domain/sync/codex-loose'
import type {LinkedEntries} from '@domain/sync/linked'
import type {SyncState} from '@domain/sync/state'
import {findLinkedPaths} from '@infrastructure/fs/linked'
import type {CodexHomeDestination} from '@infrastructure/plugins'
import {codexHomeDestination, readCodexActivationRecord, samePath} from '@infrastructure/plugins'

import {homeDisplayPath} from './scope'

/** What spec 0009 §1 resolves once per run: the definitions with `$CODEX_HOME` and the Codex paths that are links. */
export interface CodexRun {
  harnesses: HarnessDefinition[]
  /** User scope only. */
  home?: CodexHomeDestination
  links: CodexLinkCandidate[]
}

export async function prepareCodexRun(root: string, global: boolean, home = homedir()): Promise<CodexRun> {
  const all = getAllHarnesses()
  const codexHome = global
    ? await codexHomeDestination(
        process.env,
        home,
        process.cwd(),
        all.filter(({id}) => id !== CODEX_ID),
      )
    : undefined
  const harnesses = withDestinationVars(all, {CODEX_HOME: codexHome?.relative ?? null})
  const codex = harnesses.find(({id}) => id === CODEX_ID)
  const links = codex ? await findLinkedPaths(root, codexLinkCandidates(codex, global)) : []
  return {harnesses, home: codexHome, links}
}

/** Spec 0009 §1: each tracked path behind a link, which status and health do not read. */
export const notCheckedLines = (linked: readonly LinkedEntries[]) =>
  linked.flatMap(({link, entries}) => Object.keys(entries).map((path) => CM.notChecked(path, link)))

/** `~/`-relative against the home as given or, when the working directory resolved it, its real path. */
async function shownHome(path: string, home: string): Promise<string> {
  const shown = homeDisplayPath(path, home)
  return shown.startsWith('~') ? shown : homeDisplayPath(path, await realpath(home).catch(() => home))
}

/** Spec 0009 §1's unusable and moved `$CODEX_HOME` lines for a user-scope sync with Codex enabled. */
export async function codexHomeLines(run: CodexRun, state: SyncState, home = homedir()): Promise<string[]> {
  if (!run.home) return []
  const {path, relative: current, problem} = run.home
  const lines = problem ? [CM.unusableHome(await shownHome(path, home), problem)] : []
  const recordedHome = (await readCodexActivationRecord(home)).record.codexHome
  const recordedShown = recordedHome && !samePath(recordedHome, path) ? await shownHome(recordedHome, home) : ''
  // A recorded home outside the home holds no tracked path, so it names no earlier deliveries.
  const recorded = recordedShown.startsWith('~/') ? recordedShown.slice(2) : undefined
  const moved = movedCodexHome(
    state,
    (folder) => current !== null && samePath(join(home, folder), join(home, current)),
    recorded,
  )
  if (moved) lines.push(CM.movedHome(moved.folder, moved.count))
  return lines
}
