import {SHARED_MESSAGES} from '../shared'
import {PLUGIN_STATUS_MESSAGES} from '../shared/messages'
import {forgeCommand} from '../shared/scope'

const chars = (count: number) => count.toLocaleString('en-US')

const pad = (n: number) => String(n).padStart(2, '0')

/** Local wall-clock time to the minute with its UTC offset, e.g. `2026-12-17 19:27 (UTC+01:00)`. */
export const localTimestamp = (iso: string, offsetMinutes = -new Date(iso).getTimezoneOffset()): string => {
  const time = Date.parse(iso)
  if (Number.isNaN(time)) return iso
  const local = new Date(time + offsetMinutes * 60_000).toISOString().replace('T', ' ').slice(0, 16)
  const abs = Math.abs(offsetMinutes)
  return `${local} (UTC${offsetMinutes < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)})`
}
/**
 * "M deferred", with the note spec 0005 §5 requires when `store` left skills out of their plugins: they are no longer
 * user-invocable, and `compile.keep` restores them.
 */
export const deferredCount = (harness: string, deferred: number, stored: number) => {
  if (!stored) return `${deferred} deferred`
  const which = stored === deferred ? '' : `${stored} `
  return `${deferred} deferred (${which}not user-invocable on ${harness}; add to \`compile.keep\` to restore)`
}

/** Spec 0005 §2: the plugins that lost the most listing slots and a ready-to-paste `compile.priority` line. */
export const priorityHintLines = (harness: string, plugins: ReadonlyArray<{plugin: string; deferred: number}>) => [
  `${harness}: most deferred skills come from ${plugins.map(({plugin, deferred}) => `${plugin} (${deferred})`).join(', ')}. ` +
    'To list a plugin first, add it to compile.priority, for example:',
  `  priority: [${plugins.map(({plugin}) => plugin).join(', ')}]   # under compile:`,
]

interface DuplicateMessage {
  harness: string
  plugin: string
  enabledKey: string
  forgeKey: string
  file: string
  otherHarnesses: readonly string[]
}

const duplicateFix = (d: DuplicateMessage) =>
  `To keep only forge's copy, set enabledPlugins["${d.enabledKey}"] to false in ${d.file}` +
  (d.otherHarnesses.length
    ? `; to keep only the other copy, set harnesses: [${d.otherHarnesses.join(', ')}] on plugin "${d.plugin}" in the forge config.`
    : '.')

export const SYNC_MESSAGES = {
  errors: {
    ...SHARED_MESSAGES.errors,
    noSource: 'No source configured',
    get noSourceHint() {
      return `Run \`${forgeCommand('init')}\` to configure a source`
    },
    get noSourceHintExisting() {
      return `Run \`${forgeCommand('config')}\` to add a source`
    },
    noHarnesses: 'No harnesses enabled',
    get noHarnessesHint() {
      return `Run \`${forgeCommand('init')}\` to configure harnesses`
    },
    aliasUndoFailed:
      'Could not undo the `assistants:` → `harnesses:` key rename in .crucible/forge.config.yaml; the config is still valid.',
    sourceFetchFailed: (name: string, error: string) => `Failed to fetch source "${name}": ${error}`,
  },

  progress: {
    syncingSource: (name: string) => `Syncing from source: ${name}`,
    // Acquisition precedes planning, so this line cannot say whether the targets still need writing.
    acquired: (name: string, count: number) => `Acquired "${name}": ${count} target(s) resolved.`,
  },

  output: {
    wouldSync: (names: string) => `Would sync from: ${names}`,
    wouldSyncNoSources: 'No sources configured; would sync plugins only.',
    dryRunHint: 'Run without --dry-run to apply.',
    strategyBanner: (source: string, local: string) => `Merging (source strategy: ${source}, local strategy: ${local})`,
    done: (count: number, names: string) => `Done. ${count} file(s) synced from ${names}.`,
    notDelivered: (harness: string, glob: string) =>
      `${harness} has no location for ${glob.replace('**', '')} files; they are not delivered to ${harness}.`,
    unmatched: (source: string, count: number) =>
      `${count} file(s) from source "${source}" match no location of an enabled harness and are not delivered:`,
    unmatchedMore: (count: number) => `... and ${count} more`,
    unmatchedHint:
      'Forge reads the skills/, rules/, workflows/ and agents/ folders, and harness folders such as .claude/ and .factory/.',
    lastSync: (iso: string) => `Last sync: ${localTimestamp(iso)}`,
    forced: (item: string) => `--force overrides drift: ${item}`,
    // Not "keys:": redaction reads a "keys:" label as a credential and hides the lines below it.
    settingsKeys: 'Forge-owned settings:',
  },

  plugins: {
    userInProject: (name: string) =>
      `Plugin scope mismatch: "${name}" has scope: user but is declared in the project config (.crucible/forge.config.yaml)`,
    userInProjectHint:
      'Move the entry to the user config (~/.crucible/forge.config.yaml) and install it with `forge sync --global`',
    projectInUser: (name: string) =>
      `Plugin scope mismatch: "${name}" has scope: project but is declared in the user config (~/.crucible/forge.config.yaml)`,
    projectInUserHint:
      "Move the entry to the project's .crucible/forge.config.yaml and install it with `forge sync` in that project",
    header: (scope: string, marketplace: string, dryRun: boolean) =>
      `Plugins (${scope} scope, marketplace ${marketplace})${dryRun ? ', would install' : ''}:`,
    resolved: 'resolved and locked',
    layout: (layout: string) => `(${layout} layout)`,
    versionSynthesized: '(version synthesized from content)',
    locked: 'installed from the lock',
    relocked: (reason: string) => `relocked (${reason})`,
    installed: (id: string) => `installed as ${id}`,
    harnessInstalled: (harness: string) => `${harness} has installed it`,
    notInstalled: (harness: string, id: string) => `${id} is declared in ${harness}'s settings but not installed yet`,
    notInstalledHint: (harness: string, scope: string) =>
      `Start ${harness}, then run \`forge sync${scope === 'user' ? ' --global' : ''} --dry-run\` to check again. If it is still not installed, see "After sync" in docs/plugins.md.`,
    cliInstallNote: 'forge installs it with the droid CLI after sync',
    notInstalledHintCli:
      'Run `forge sync --global` again to retry the activation. If it is still not installed, see "After sync" in docs/plugins.md.',
    marketplaceDuplicate: (name: string, path: string) =>
      `Droid also records forge's marketplace as "${name}" (${path}), so it installs a second copy of forge's plugins. ` +
      `Remove it with \`droid plugin marketplace remove ${name}\`; forge does not remove it.`,
    notSupported: (harness: string) => `plugins are not supported for ${harness} yet`,
    notEnabled: (harness: string) => `not enabled in this config; not delivered to ${harness}`,
    notInManifest: (plugin: string, harness: string) =>
      `${plugin} does not list ${harness} in its forge.harnesses; not delivered`,
    removed: 'removed',
    userScopeOnly: (plugin: string) =>
      `plugins are delivered at user scope only; move ${plugin} to ~/.crucible/forge.config.yaml`,
    projectNotDelivered: PLUGIN_STATUS_MESSAGES.projectNotDelivered,
    codexInstallNote: PLUGIN_STATUS_MESSAGES.codexInstallNote,
    duplicateEnabled: (d: DuplicateMessage) =>
      `${d.harness} already enables plugin "${d.plugin}" from another marketplace ("${d.enabledKey}" in ${d.file}); ` +
      `with forge's "${d.forgeKey}" as well, ${d.harness} loads two copies. ${duplicateFix(d)}`,
    duplicateBlocked: (d: DuplicateMessage) =>
      `${d.harness} already enables plugin "${d.plugin}" from another marketplace ("${d.enabledKey}" in ${d.file}); ` +
      `enabling forge's "${d.forgeKey}" as well would make ${d.harness} load two copies. ${duplicateFix(d)}`,
    get duplicateBlockedHint() {
      return `Apply one of those fixes and sync again, or run \`${forgeCommand('sync', '--force')}\` to enable forge's copy next to the other one.`
    },
    nodeRequired: (plugins: string) =>
      `the generated Droid rules hook of ${plugins} spawns "node", but node is not on PATH on this machine`,
    nodeRequiredHint:
      'Install Node.js (https://nodejs.org) so Droid can run the SessionStart rules hook, or remove the rules from the plugin, then sync again.',
    ruleNotUtf8: (plugin: string, rule: string) =>
      `plugin "${plugin}": rule file ${rule} is not UTF-8 text, so it cannot be delivered to Claude Code byte for byte`,
    ruleNotUtf8Hint: 'Save the rule as UTF-8 in the plugin package, then sync again.',
    variants: 'Variants:',
    compileUpgrade: (harness: string, listed: number, deferred: number, stored: number) =>
      `forge 0.9 compiles plugins for ${harness}: ${listed} listed, ${deferredCount(harness, deferred, stored)}. Set \`compile.enabled: false\` to keep v0.8 output. See docs/compile.md.`,
    recompiled: (harness: string, reason: string) => `recompiled for ${harness}: ${reason}`,
    priorityHint: priorityHintLines,
    compileNotSupported: (harness: string) => `compile is not supported for ${harness} yet`,
    harnessLine: (
      harness: string,
      counts: {listed: number; deferred: number},
      stored: number,
      used: number,
      budget: number | null,
    ) =>
      `${harness}: ${counts.listed} listed, ${deferredCount(harness, counts.deferred, stored)} (${chars(used)}${budget === null ? '' : `/${chars(budget)}`} chars), guardian off`,
    lockFromNewerCompiler: (harness: string, compiler: number, current: number) =>
      `The plugin lock's compile[${harness}] was written by compiler ${compiler}, newer than this forge's ${current}; upgrade forge. Nothing was changed.`,
    compileMismatch: (plugin: string, harness: string, manifestPath: string) =>
      `Recompiled output for plugin "${plugin}" (${harness}) does not match the locked outputs, though the compile inputs are unchanged (manifest: ${manifestPath}). Nothing was changed. Report this as a forge bug.`,
  },

  /** Spec 0003 §5 "Droid CLI activation". Every failure is a warning: the committed sync stands and exits 0. */
  activation: activationMessages(false),
  /** The same step in `forge uninstall --global`: no later sync retries, so the handler lists what is left by hand. */
  uninstallActivation: activationMessages(true),
  /** Spec 0008 §6 "Codex CLI activation". Every failure is a warning: the committed sync stands and exits 0. */
  codexActivation: codexActivationMessages(false),
  /** The same step in `forge uninstall --global`: no later sync retries, so the handler lists what is left by hand. */
  uninstallCodexActivation: codexActivationMessages(true),
} as const

function codexActivationMessages(uninstall: boolean) {
  const retry = uninstall ? '' : ' The next `forge sync --global` retries it.'
  const again = uninstall ? '' : ', then run `forge sync --global` again'
  const skipped = 'Codex activation skipped'
  return {
    header: (codexHome: string, dryRun: boolean) =>
      `Codex ${uninstall ? 'teardown' : 'activation'} (CODEX_HOME: ${codexHome})${dryRun ? ', would run:' : ':'}`,
    nothing: 'no codex command to run',
    hookReview: (name: string) =>
      `Codex will ask you to review ${name}'s hooks (/hooks, or Settings > Hooks in the app)`,
    ran: (command: string) => `ran ${command}`,
    failed: (command: string, exitCode: number | null, stderr: string) =>
      `\`${command}\` failed (exit ${exitCode ?? 'by signal'})${stderr ? `: ${stderr}` : ''}.${retry}`,
    timedOut: (command: string, seconds: number) => `\`${command}\` timed out after ${seconds}s.${retry}`,
    skipped: (commands: readonly string[]) =>
      `${uninstall ? 'Not run' : 'Not run, left for the next `forge sync --global`'}: ${commands.map((command) => `\`${command}\``).join(', ')}.`,
    codexMissing: (minimum: string) =>
      `${skipped}: no codex on PATH. Install Codex ${minimum} or later or put it on PATH${again}; see docs/plugins.md#enable-codex.`,
    codexNeedsExe: (path: string) =>
      `Codex activation needs codex.exe on PATH (found ${path}); see docs/plugins.md#enable-codex`,
    codexExeMissing: (path: string) =>
      `Codex activation found npm's codex.cmd (${path}) but not the codex.exe its package bundles; reinstall Codex with npm or put codex.exe on PATH; see docs/plugins.md#enable-codex`,
    probeFailed: (command: string, exitCode: number | null, stderr: string) =>
      `${skipped}: \`${command}\` failed (exit ${exitCode ?? 'by signal'})${stderr ? `: ${stderr}` : ''}. Fix codex${again}.`,
    probeTimedOut: (command: string, seconds: number) =>
      `${skipped}: \`${command}\` timed out after ${seconds}s.${retry}`,
    codexTooOld: (found: string | null, minimum: string) =>
      `${skipped}: found codex ${found ?? 'with an unreadable version'}, needs ${minimum} or later. Update Codex${again}.`,
    homeMissing: (path: string) =>
      `${skipped}: CODEX_HOME is ${path}, which does not exist (Codex fails too: failed to resolve CODEX_HOME). Create it or unset CODEX_HOME${again}.`,
    stateUnreadable: (path: string, error?: string) =>
      `${skipped}: ${path} cannot be ${error ? `read (${error})` : 'parsed'}. Fix it${again}.`,
    homeMoved: (recorded: string, current: string, commands: readonly string[]) =>
      [
        `${skipped}: forge installed plugins under CODEX_HOME ${recorded}, but CODEX_HOME is now ${current}. Remove them from ${recorded} first:`,
        ...commands.map((command) => `  ${command}`),
      ].join('\n'),
    disabled: (name: string) => `${name} is disabled in Codex; forge does not update it`,
    disabledOutOfDate: (name: string) =>
      `${name} is disabled in Codex and out of date; enable it in Codex and run forge sync --global`,
    recordUnreadable: (path: string) => `The Codex activation record ${path} is unreadable; forge reads it as empty.`,
    recordWriteFailed: (path: string, error: string) =>
      `Could not write the Codex activation record ${path}: ${error}. The next \`forge sync --global\` decides again from Codex's state.`,
    stepFailed: (error: string) =>
      `Codex activation stopped: ${error}. The sync itself is committed; run \`forge sync --global\` again to retry.`,
  }
}

function activationMessages(uninstall: boolean) {
  const retry = uninstall ? '' : ' The next `forge sync --global` retries it.'
  const again = uninstall ? '' : ', then run `forge sync --global` again'
  return {
    header: (cli: boolean, dryRun: boolean) =>
      `${cli ? 'Droid CLI activation (plugin_activation: cli)' : 'Droid CLI teardown (left by an earlier plugin_activation: cli)'}${dryRun ? ', would run:' : ':'}`,
    staleKept:
      'Droid still records crucible-forge-user at ~/.crucible/forge/marketplaces/crucible-forge-user, so the marketplace key and that directory stay until `droid plugin marketplace remove crucible-forge-user` succeeds.',
    keyRestoreFailed: (error: string) =>
      `Could not restore forge's keys in ~/.factory/settings.json after the droid commands: ${error}.${uninstall ? '' : ' The next `forge sync --global` writes them.'}`,
    nothing: 'no droid command to run',
    ran: (command: string) => `ran ${command}`,
    wouldSkip: (command: string, key: string) =>
      `${command} (skipped: ${key} in ~/.factory/settings.json was changed outside forge)`,
    ownerSkipped: (command: string, key: string) =>
      `Skipped \`${command}\`: ${key} in ~/.factory/settings.json was changed outside forge, so it belongs to you now.`,
    failed: (command: string, exitCode: number | null, stderr: string) =>
      `\`${command}\` failed (exit ${exitCode ?? 'by signal'})${stderr ? `: ${stderr}` : ''}.${retry}`,
    timedOut: (command: string, seconds: number) => `\`${command}\` timed out after ${seconds}s.${retry}`,
    skipped: (commands: readonly string[]) =>
      `${uninstall ? 'Not run after the timeout' : 'Not run, left for the next `forge sync --global`'}: ${commands.map((command) => `\`${command}\``).join(', ')}.`,
    droidMissing: `Droid CLI activation skipped: no droid on PATH. Install Droid 1.27.0 or later or put it on PATH${again}.`,
    droidNeedsShell: (path: string) =>
      `Droid CLI activation skipped: droid resolves to ${path}, which needs a shell to run. Put droid's executable on PATH ahead of it${again}.`,
    probeFailed: (command: string, exitCode: number | null, stderr: string) =>
      `Droid CLI activation skipped: \`${command}\` failed (exit ${exitCode ?? 'by signal'})${stderr ? `: ${stderr}` : ''}. Fix droid${again}.`,
    probeTimedOut: (command: string, seconds: number) =>
      `Droid CLI activation skipped: \`${command}\` timed out after ${seconds}s.${uninstall ? '' : ' Run `forge sync --global` again.'}`,
    droidTooOld: (found: string | null, minimum: string) =>
      `Droid CLI activation skipped: found droid ${found ?? 'with an unreadable version'}, needs ${minimum} or later. Update Droid${again}.`,
    recordUnreadable: (path: string) => `The activation record ${path} is unreadable; forge reads it as empty.`,
    recordWriteFailed: (path: string, error: string) =>
      `Could not write the activation record ${path}: ${error}. The next \`forge sync --global\` decides again from Droid's registry.`,
    stepFailed: (error: string) =>
      `Droid CLI activation stopped: ${error}. The sync itself is committed; run \`forge sync --global\` again to retry.`,
  }
}
