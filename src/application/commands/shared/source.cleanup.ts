import {rm} from 'node:fs/promises'

import type {SyncState} from '@domain/sync/state'
import {isKeyedEntry} from '@domain/sync/state'
import {createConfinement} from '@infrastructure/fs/confinement'

// ─── Query ──────────────────────────────────────────────────────────────────

// Keyed entries are shared settings files, never deleted here; the next sync removes the keys no source declares.
// Files that were there before forge tracked them are kept too; releasePreexistingFiles stops tracking them.
export function getFilesForSource(state: SyncState, sourceName: string): string[] {
  return Object.entries(state.files)
    .filter(([, e]) => e.sourceName === sourceName && !isKeyedEntry(e) && !e.preexisting)
    .map(([path]) => path)
}

export function countFilesForSource(state: SyncState, sourceName: string): number {
  return Object.values(state.files).filter((e) => e.sourceName === sourceName && !isKeyedEntry(e)).length
}

// ─── Mutation ───────────────────────────────────────────────────────────────

export function removeSourceFromState(state: SyncState, sourceName: string): SyncState {
  const files = {...state.files}
  for (const [path, entry] of Object.entries(files)) {
    if (entry.sourceName === sourceName && !isKeyedEntry(entry)) delete files[path]
  }
  return {...state, files}
}

/**
 * Stops tracking the source's files that were there before forge, which removing the source never deletes. Returns the
 * same state when there are none, so callers can skip the write.
 */
export function releasePreexistingFiles(state: SyncState, sourceName: string): SyncState {
  const released = Object.entries(state.files).filter(
    ([, entry]) => entry.sourceName === sourceName && !isKeyedEntry(entry) && entry.preexisting,
  )
  if (released.length === 0) return state
  const files = {...state.files}
  for (const [path] of released) delete files[path]
  return {...state, files}
}

/** A path that leads through a symlink below the root counts as an error and is left alone. */
export async function deleteSourceFiles(
  projectRoot: string,
  filePaths: string[],
): Promise<{cleaned: number; errors: number}> {
  const confinement = await createConfinement(projectRoot)
  let cleaned = 0
  let errors = 0

  for (const filePath of filePaths) {
    try {
      await rm(await confinement.resolve(filePath), {force: true})
      cleaned++
    } catch {
      errors++
    }
  }

  return {cleaned, errors}
}
