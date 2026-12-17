import {rm} from 'node:fs/promises'
import {join} from 'node:path'

import type {SyncState} from '@domain/sync/state'
import {isKeyedEntry} from '@domain/sync/state'

// ─── Query ──────────────────────────────────────────────────────────────────

// Keyed entries are shared settings files, never deleted here; the next sync removes the keys no source declares.
// Files that were there before forge tracked them are kept too; removeSourceFromState still stops tracking them.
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

export async function deleteSourceFiles(
  projectRoot: string,
  filePaths: string[],
): Promise<{cleaned: number; errors: number}> {
  let cleaned = 0
  let errors = 0

  for (const filePath of filePaths) {
    const absPath = join(projectRoot, filePath)
    try {
      await rm(absPath, {force: true})
      cleaned++
    } catch {
      errors++
    }
  }

  return {cleaned, errors}
}
