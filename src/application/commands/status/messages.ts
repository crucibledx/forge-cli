import {SHARED_MESSAGES} from '../shared'
import {forgeCommand} from '../shared/scope'

export const STATUS_MESSAGES = {
  errors: {
    ...SHARED_MESSAGES.errors,
    get neverSynced() {
      return `No sync state found — run \`${forgeCommand('sync')}\` first.`
    },
  },
  context: {
    harnesses: (ids: string[]) => `Harnesses: ${ids.join(', ')}`,
    sources: (names: string[]) => `Sources: ${names.join(', ')}`,
    noSources: 'Sources: none configured',
    schedule: (desc: string) => `Schedule: ${desc}`,
    noSchedule: 'Schedule: not configured',
    schedulerInstalled: 'Scheduler: installed',
    schedulerNotInstalled: 'Scheduler: not installed',
    hintSchedulerActive: (nextRun: string) =>
      `Next auto-sync: ${nextRun}. Run \`${forgeCommand('sync')}\` if you don't want to wait.`,
    get hintScheduleNotInstalled() {
      return `Schedule is configured but scheduler is not installed. Run \`${forgeCommand('scheduler install')}\` or \`${forgeCommand('sync')}\` manually.`
    },
    get hintNoSchedule() {
      return `Run \`${forgeCommand('sync')}\` to sync, or \`${forgeCommand('scheduler')}\` to set up auto-sync.`
    },
    get hintNoSources() {
      return `Add a source with \`${forgeCommand('config')}\` first, then run \`${forgeCommand('sync')}\`.`
    },
    syncStrategy: (source: string, local: string) => `Sync: source=${source}, local=${local}`,
    syncBackup: (on: boolean) => `Backup: ${on ? 'on' : 'off'}`,
  },
  output: {
    configFound: (path: string) => `Config: ${path}`,
    lastSync: (timeAgo: string) => `Last sync: ${timeAgo}`,
    allInSync: 'All files in sync ✓',
    get hint() {
      return `Run \`${forgeCommand('sync')}\` to apply remote changes.`
    },
  },
  plugins: {
    header: (scope: string, marketplace: string) => `Plugins (${scope} scope, marketplace ${marketplace}):`,
    plugin: (name: string, version: string, source: string) => `  ${name} ${version} from ${source}`,
    harness: (harness: string, id: string, version: string, installed?: boolean, disabled?: boolean) =>
      `    ${harness}: ${id} ${version}${installed ? ', installed' : ''}${disabled ? ', disabled' : ''}`,
    notInstalled: (harness: string) => `${harness} has not installed it yet; start ${harness} and check again`,
    codexNotInstalled: 'Codex has not installed it yet; run `forge sync --global` to install it',
    inSync: 'Plugins match the lock ✓',
    drift: (count: number, global: boolean) =>
      `${count} plugin drift item(s). Run \`forge sync${global ? ' --global' : ''}\` to restore them; keys changed outside forge need --force.`,
    unreadable: (reason: string) => `Plugin state could not be read: ${reason}`,
  },
  summary: {
    modified: (count: number) => `${count} file(s) modified locally`,
    deleted: (count: number) => `${count} file(s) deleted locally`,
    remoteUpdated: (count: number) => `${count} file(s) updated remotely — will overwrite on sync`,
    conflict: (count: number) => `${count} file(s) modified locally AND remotely — conflict`,
    newInSource: (count: number) => `${count} new file(s) in source — will be added on sync`,
    removedFromSource: (count: number) => `${count} file(s) removed from source`,
  },
}
