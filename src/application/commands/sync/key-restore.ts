import {dirname, join} from 'node:path'

import type {DroidRegistry} from '@domain/plugins'
import {activationLayout, USER_MARKETPLACE} from '@domain/plugins'
import {STATE_PATH} from '@domain/sync/plan'
import {keyedStateEntry, withKeyedEntries} from '@domain/sync/state'
import {loadSyncState} from '@infrastructure/config'
import {DRIFT_POLICIES, mergeKeyed} from '@infrastructure/config/keyed-merge'
import {createFileReader} from '@infrastructure/fs/reader'
import type {FileOperation} from '@infrastructure/fs/transaction'
import {prepareTransaction, reportUnrestoredRecovery, transactionIO} from '@infrastructure/fs/transaction'
import {DROID_ACTIVATION_ROOT, DROID_SETTINGS, listCacheFiles, removeEmptyCacheDirs} from '@infrastructure/plugins'

import type {ActivationState} from './activation'
import {PLUGIN_SOURCE_NAME} from './plugins'

/**
 * Spec 0003 §5 "Key restore": Droid's `uninstall` and marketplace commands delete forge's keys even when the committed
 * run still wants them. A keys-only transaction brings forge's Droid keys to the run's desired state for the registry
 * as the commands left it, and removes the Droid-only root once Droid no longer records a marketplace there and the
 * run does not use it. Like the sync transaction, it writes only keys that are absent or still hold forge's value.
 */
export async function restoreKeys(
  state: ActivationState,
  home: string,
  registry: DroidRegistry,
  fs = transactionIO,
): Promise<void> {
  const layout = activationLayout({run: state.mode, delivered: state.delivered, root: state.resolvedRoot, registry})
  const path = DROID_SETTINGS.user
  const sync = await loadSyncState(home)
  const entry = sync.files[path]
  const owned = entry?.ownedKeys ?? {}
  const existing = await (await createFileReader(home))(path)
  const merged = mergeKeyed({
    text: existing === null ? null : existing.toString('utf8'),
    owned,
    desired: state.keys(layout.marketplaceKey),
    drift: DRIFT_POLICIES.KEEP,
  })
  const operations: FileOperation[] = []
  if (merged.content !== null) operations.push({path, content: merged.content, expect: existing})
  const removed = layout.root === 'remove' ? await listCacheFiles(join(home, DROID_ACTIVATION_ROOT)) : []
  operations.push(...removed.map((file) => ({path: join(DROID_ACTIVATION_ROOT, file), content: null})))
  if (!operations.length) return
  if (process.env.FORGE_TEST_FAIL_KEY_RESTORE) throw new Error('injected key restore failure')
  // A key changed outside forge keeps its bytes and its recorded hash, so the next sync judges it as it would have.
  const kept = Object.fromEntries(merged.drifted.filter((id) => Object.hasOwn(owned, id)).map((id) => [id, owned[id]]))
  const next = withKeyedEntries(sync, {
    [path]: keyedStateEntry(entry?.sourceName ?? PLUGIN_SOURCE_NAME, {...merged.owned, ...kept}),
  })
  operations.push({path: STATE_PATH, content: JSON.stringify(next, null, 2) + '\n', private: true})
  try {
    await (await prepareTransaction(home, operations, fs)).commit()
  } catch (error) {
    reportUnrestoredRecovery(error)
    throw error
  }
  // Relative to the root's parent, so an emptied root goes as well.
  await removeEmptyCacheDirs(
    join(home, dirname(DROID_ACTIVATION_ROOT)),
    removed.map((file) => join(USER_MARKETPLACE, file)),
  )
}
