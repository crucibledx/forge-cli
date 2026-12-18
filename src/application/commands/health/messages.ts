import {SHARED_MESSAGES} from '../shared'
import {forgeCommand} from '../shared/scope'

export const HEALTH_MESSAGES = {
  errors: {
    ...SHARED_MESSAGES.errors,
  },
  header: 'Forge Health Report',
  lastSync: (timeAgo: string, success: boolean) => `Last sync:        ${timeAgo} (${success ? 'success' : 'failed'})`,
  lastSyncNever: 'Last sync:        never',
  syncFrequency: (desc: string, installed: boolean) =>
    `Sync frequency:   ${desc} (scheduler ${installed ? 'active' : 'not installed'})`,
  syncFrequencyNone: 'Sync frequency:   manual (no schedule)',
  syncDrift: (count: number) =>
    `Sync drift:       ${count === 0 ? 'none detected' : `${count} file(s) drifted since last sync`}`,
  sources: (configured: number, reachable: number) =>
    `Sources:          ${configured} configured, ${reachable} reachable`,
  harnesses: (ids: string[]) => `Harnesses:       ${ids.length} active (${ids.join(', ')})`,
  plugins: (count: number, drift: number) =>
    `Plugins:          ${count} locked${count || drift ? `, ${drift === 0 ? 'no drift' : `${drift} drift item(s)`}` : ''}`,
  pluginsNotChecked: (reason: string) => `Plugins:          not checked (${reason})`,
  logs: (dir: string, count: number) => `Logs:             ${dir} (${count} file(s))`,
  reports: (dir: string, count: number) => `Reports:          ${dir} (${count} entries)`,
  get noReport() {
    return `No sync reports found. Run \`${forgeCommand('sync')}\` first.`
  },
  forgeNotOnPath:
    '`forge` is not on PATH: a compile guardian runs `forge` from harness hooks and could not work here. Install it globally: `bun add -g @crucibledx/forge-cli`.',
  lockUnreadable: (path: string, reason: string) =>
    `${path} could not be read (${reason}), so compile health was not checked. Run \`${forgeCommand('sync')}\` to rewrite it.`,
  forgeShimOnly: (path: string) =>
    `\`forge\` is on PATH only as a shim (${path}) that harness hooks cannot wrap; install forge so a native executable is on PATH.`,
  overCap: (harness: string, label: string, total: number, cap: number) =>
    `${harness} ${label} listing is ${total.toLocaleString('en-US')} chars, over the measured cap of about ${cap.toLocaleString('en-US')}; the harness may drop entries. Run \`forge compile\` for the breakdown.`,
} as const
