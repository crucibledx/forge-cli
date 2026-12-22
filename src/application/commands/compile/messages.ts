import type {CompileStatus} from '@domain/compile'
import {COMPILE_STATUSES} from '@domain/compile'

import {SHARED_MESSAGES} from '../shared'

const chars = (count: number) => count.toLocaleString('en-US')
const entries = (count: number) => `${count} ${count === 1 ? 'entry' : 'entries'}`

export const COMPILE_MESSAGES = {
  description: 'Show what sync would compile for each harness, without writing anything',
  options: {
    harness: 'Only this harness (droid, claude-code)',
    scope: 'project or user (default: project, or user with --global)',
    json: 'Print the compile manifest document to stdout',
    check: "Exit 1 when the scope's plan differs from the lock or has an error diagnostic",
    strictCap: 'With --check, also exit 1 when a listing exceeds its measured cap',
    explain: 'Explain one component (<plugin>/<kind>/<name>): status, reasons and remedy',
  },
  planOnly: 'Plan only; nothing written. Run `forge sync` to apply.',
  errors: {
    ...SHARED_MESSAGES.errors,
    badScope: (scope: string) => `Unknown scope "${scope}"`,
    badScopeHint: 'Use --scope project or --scope user.',
    badHarness: (harness: string) => `"${harness}" is not a compile harness`,
    notSupported: (harness: string) => `compile is not supported for ${harness} yet`,
    badHarnessHint: (harnesses: readonly string[]) => `Use one of: ${harnesses.join(', ')}.`,
    explainWithJson: '--explain prints text; it cannot be combined with --json',
    explainWithJsonHint: 'Run `forge compile --json` for the manifest, or drop --json.',
    explainWithCheck: '--explain prints one component; it cannot be combined with --check',
    explainWithCheckHint: 'Run `forge compile --check` and `forge compile --explain <id>` separately.',
    harnessNotCompiled: (harness: string, scope: string) => `${harness} is not compiled in ${scope} scope`,
    harnessNotCompiledHint: (compiled: readonly string[]) =>
      compiled.length ? `Compiled harnesses: ${compiled.join(', ')}.` : 'No harness is compiled in this scope.',
    strictCapWithoutCheck: '--strict-cap only changes the exit code of --check',
    strictCapWithoutCheckHint: 'Run `forge compile --check --strict-cap`.',
    jsonNeedsHarness: (harnesses: readonly string[]) =>
      `--json prints one manifest document, and this plan compiles ${harnesses.join(' and ')}`,
    jsonNeedsHarnessHint: (harnesses: readonly string[]) =>
      `Add --harness ${harnesses[0]} (or ${harnesses.slice(1).join(', ')}).`,
    nothingCompiled: (scope: string) => `No harness is compiled in ${scope} scope, so there is no manifest to print`,
    nothingCompiledHint: 'Add plugins to the config and enable a harness with compile support, or set compile.enabled.',
    unknownComponent: (id: string, scope: string) => `No component "${id}" in the ${scope}-scope plan`,
    unknownComponentHint: (similar: readonly string[]) =>
      similar.length
        ? `Did you mean ${similar.join(', ')}?`
        : 'Component ids are <plugin>/<kind>/<name>; `forge compile --json --harness <id>` lists them.',
  },
  noPlugins: (scope: string) => `No plugins in ${scope} scope; nothing to compile.`,
  compileDisabled: 'compile.enabled is false: sync installs plugin output unchanged.',
  notSupported: (harness: string) => `${harness}: compile is not supported yet; sync installs its output unchanged.`,
  harnessHeader: (harness: string, scope: string) => `${harness} (${scope} scope):`,
  counts: (counts: Record<CompileStatus, number>) =>
    `components: ${Object.values(COMPILE_STATUSES)
      .map((status) => `${counts[status]} ${status}`)
      .join(', ')}`,
  listing: (label: string, used: number, count: number, budget: number | null) =>
    `${label} listing: forge ${chars(used)} chars (${entries(count)}), budget ${budget === null ? 'off' : chars(budget)}`,
  foreign: (used: number, count: number) =>
    `outside forge's plugins: ${chars(used)} chars (${entries(count)}, read-only scan of the harness's own directories)`,
  measuredCap: (total: number, cap: number) => `total ${chars(total)} of the measured cap of about ${chars(cap)} chars`,
  overCap: (label: string, total: number, cap: number) =>
    `the ${label} listing (${chars(total)} chars with entries outside forge) exceeds the measured cap of about ${chars(cap)}; the harness may drop entries`,
  contextHint: 'measured cap: unknown; run /context in Claude Code to see the whole listing',
  diagnosticsNone: 'diagnostics: none',
  diagnosticsHeader: 'diagnostics:',
  diagnostic: (severity: string, code: string, id: string, message: string) => `${severity} ${code} ${id}: ${message}`,
  unitDiagnostic: (severity: string, code: string, message: string) => `${severity} ${code}: ${message}`,
  checkPassed: 'Check passed: the plan matches the lock and has no error diagnostic.',
  checkFailed: 'Check failed:',
  drift: (lockPath: string) => `the plan differs from the lock (${lockPath}); run \`forge sync\` and commit the lock`,
  driftPlugin: (name: string, change: string) => `${name}: ${change}`,
  driftNew: 'not in the lock yet',
  driftRelock: (reason: string) => `would relock (${reason})`,
  driftDescriptor: 'source descriptor changed',
  driftRemoved: 'in the lock but no longer in the config',
  driftUpgrade: 'no compile entry in the lock yet',
  driftRecompile: (reason: string) => `would recompile: ${reason}`,
  errorDiagnostics: (count: number) => `${count} error diagnostic(s)`,
  capFailed: (label: string, harness: string) => `${harness} ${label} listing exceeds its measured cap (--strict-cap)`,
  explain: {
    header: (id: string, harness: string, scope: string, status: string) =>
      `${id} (${harness}, ${scope} scope): ${status}`,
    reasonsNone: 'reasons: none; no compile pass changed this component',
    reasonsHeader: 'reasons:',
    remedy: (text: string) => `remedy: ${text}`,
    storedRemedy: (harness: string) =>
      `not user-invocable on ${harness}: the store strategy left it out of its plugin; add the id to \`compile.keep\` to restore it`,
    remedies: {
      [COMPILE_STATUSES.LISTED]: 'nothing to do; the harness lists it',
      [COMPILE_STATUSES.DEFERRED]:
        'add the id to compile.keep to keep it listed, or raise the listing budget under compile.harnesses',
      [COMPILE_STATUSES.PRUNED]: 'add the id to compile.keep, or adjust compile.profile',
      [COMPILE_STATUSES.INVALID]: 'fix the error diagnostics in the plugin source, then sync again',
    } as Record<CompileStatus, string>,
  },
} as const
