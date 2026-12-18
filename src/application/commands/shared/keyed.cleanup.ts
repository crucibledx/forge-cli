import {STATE_PATH} from '@domain/sync/plan'
import type {SyncState, SyncStateEntry} from '@domain/sync/state'
import {isKeyedEntry, keyedStateEntry, withKeyedEntries} from '@domain/sync/state'
import type {KeyedValue} from '@infrastructure/config/keyed-merge'
import {DRIFT_POLICIES, mergeKeyed} from '@infrastructure/config/keyed-merge'
import {createFileReader} from '@infrastructure/fs/reader'
import type {FileOperation} from '@infrastructure/fs/transaction'
import {prepareTransaction} from '@infrastructure/fs/transaction'

export interface OwnedKeyRemoval {
  operations: FileOperation[]
  /** Owned keys changed outside forge; they now belong to the user and stay. */
  kept: string[]
  /** With `keep`: state with the kept keys' ownership, written in the same transaction. */
  state?: SyncState
}

/**
 * Read-only: plans removing every forge-owned settings key recorded in state, refusing unparseable files. `keep` names,
 * per file, keys forge still owns afterwards with their values and the source state records them under; they are
 * written (or kept) instead of removed.
 */
export async function planOwnedKeyRemoval(
  root: string,
  state: SyncState,
  keep: Readonly<Record<string, {sourceName: string; values: readonly KeyedValue[]}>> = {},
): Promise<OwnedKeyRemoval> {
  const keyed = Object.entries(state.files).filter(([, entry]) => isKeyedEntry(entry))
  const paths = [...new Set([...keyed.map(([path]) => path), ...Object.keys(keep)])]
  if (!paths.length) return {operations: [], kept: []}
  const read = await createFileReader(root)
  const operations: FileOperation[] = []
  const kept: string[] = []
  const entries: Record<string, SyncStateEntry | null> = {}
  for (const path of paths) {
    const entry = Object.hasOwn(state.files, path) ? state.files[path] : undefined
    const owned = entry?.ownedKeys ?? {}
    const desired = Object.hasOwn(keep, path) ? [...keep[path].values] : []
    const existing = await read(path)
    if (existing === null && !desired.length) continue
    try {
      const result = mergeKeyed({
        text: existing === null ? null : existing.toString('utf8'),
        owned,
        desired,
        drift: DRIFT_POLICIES.KEEP,
      })
      kept.push(...result.drifted.map((key) => `${path} ${key}`))
      if (result.content !== null) operations.push({path, content: result.content, expect: existing})
      if (Object.hasOwn(keep, path)) {
        // A key changed outside forge keeps its recorded hash, so a later ownership check still sees it as the user's.
        const drifted = result.drifted.filter((id) => Object.hasOwn(owned, id)).map((id) => [id, owned[id]])
        entries[path] = keyedStateEntry(entry?.sourceName ?? keep[path].sourceName, {
          ...result.owned,
          ...Object.fromEntries(drifted),
        })
      }
    } catch (error) {
      throw new Error(`${path}: ${error instanceof Error ? error.message : String(error)}`, {cause: error})
    }
  }
  return Object.keys(keep).length ? {operations, kept, state: withKeyedEntries(state, entries)} : {operations, kept}
}

/** Writes the planned removals as one transaction: all settings files change, or none do. */
export async function commitOwnedKeyRemoval(root: string, removal: OwnedKeyRemoval): Promise<number> {
  const operations = [...removal.operations]
  if (operations.length && removal.state)
    operations.push({path: STATE_PATH, content: JSON.stringify(removal.state, null, 2) + '\n', private: true})
  if (operations.length) await (await prepareTransaction(root, operations)).commit()
  return removal.operations.length
}
