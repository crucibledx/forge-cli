import {isGlobalMode} from '@domain/scope'

import {SHARED_MESSAGES} from '../shared'

export const UNINSTALL_MESSAGES = {
  errors: {
    ...SHARED_MESSAGES.errors,
  },
  intro: 'Forge — Uninstall',
  get confirm() {
    return isGlobalMode()
      ? "This will remove forge's user config, state and plugin cache under ~/.crucible, the files forge created in your home directory, and the scheduler. Files that were there before forge are kept. Continue?"
      : "This will remove forge's config, state and plugin cache, the files forge created, and the scheduler. Files that were there before forge are kept. Continue?"
  },
  schedulerRemoved: 'Scheduler uninstalled.',
  schedulerNotInstalled: 'Scheduler: not installed (skipped).',
  syncedFilesRemoved: (count: number) => `Removed ${count} synced file(s).`,
  syncedFilesNone: 'No synced files to remove.',
  syncedFilesFailed: (count: number) => `Could not remove ${count} synced file(s); they are still on disk.`,
  preexistingKept: (paths: string[]) =>
    `Kept ${paths.length} synced file(s) that were there before forge first synced them: ${paths.join(', ')}`,
  backupsKept: (paths: string[]) =>
    `Kept ${paths.length} backup(s) of local edits that sync replaced: ${paths.join(', ')}`,
  ownedKeysRemoved: (count: number) => `Removed forge-owned keys from ${count} settings file(s).`,
  ownedKeyKept: (key: string) => `Kept ${key}: it was changed outside forge.`,
  configRemoved: "Removed forge's config, state and plugin cache.",
  crucibleKept: (paths: string[]) => `Kept files forge does not remove on uninstall: ${paths.join(', ')}`,
  crucibleUnreadable: (dirs: string[]) =>
    `Could not list ${dirs.join(', ')} to check what is left; it may still hold files forge did not remove.`,
  get done() {
    return isGlobalMode()
      ? 'Forge has been uninstalled from your user scope (~/.crucible).'
      : 'Forge has been uninstalled from this project.'
  },
  cancelled: 'Uninstall cancelled.',
  droidHeader: 'Droid CLI teardown:',
  droidByHand: 'No later sync retries these droid commands; run them by hand if you still want them:',
  droidCommand: (command: string, key?: string) =>
    `${command}${key ? ` (blocked: ${key} in ~/.factory/settings.json was changed outside forge)` : ''}`,
  droidRootKept: (root: string) =>
    `Kept ${root} and extraKnownMarketplaces["crucible-forge-user"] in ~/.factory/settings.json: Droid still records crucible-forge-user there. Run \`droid plugin marketplace remove crucible-forge-user\` (Droid deletes the key when it succeeds), then delete ${root}.`,
  droidStepFailed: (error: string) => `The Droid CLI teardown stopped: ${error}.`,
  codexHeader: 'Codex teardown:',
  codexByHand: 'No later sync retries these codex commands; run them by hand if you still want them:',
  codexStepFailed: (error: string) => `The Codex teardown stopped: ${error}.`,
} as const
