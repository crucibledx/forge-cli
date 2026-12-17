import {SHARED_MESSAGES} from '../shared'

export const UNINSTALL_MESSAGES = {
  errors: {
    ...SHARED_MESSAGES.errors,
  },
  intro: 'Forge — Uninstall',
  confirm:
    "This will remove forge's config, state and plugin cache, the files forge created, and the scheduler. Files that were there before forge are kept. Continue?",
  schedulerRemoved: 'Scheduler uninstalled.',
  schedulerNotInstalled: 'Scheduler: not installed (skipped).',
  syncedFilesRemoved: (count: number) => `Removed ${count} synced file(s).`,
  syncedFilesNone: 'No synced files to remove.',
  preexistingKept: (paths: string[]) =>
    `Kept ${paths.length} synced file(s) that were there before forge first synced them: ${paths.join(', ')}`,
  ownedKeysRemoved: (count: number) => `Removed forge-owned keys from ${count} settings file(s).`,
  ownedKeyKept: (key: string) => `Kept ${key}: it was changed outside forge.`,
  configRemoved: "Removed forge's config, state and plugin cache.",
  crucibleKept: (paths: string[]) => `Kept files forge does not remove on uninstall: ${paths.join(', ')}`,
  done: 'Forge has been uninstalled from this project.',
  cancelled: 'Uninstall cancelled.',
} as const
