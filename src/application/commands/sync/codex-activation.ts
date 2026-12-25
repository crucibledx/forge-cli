import {join} from 'node:path'

import type {
  CodexActivationPlan,
  CodexCommand,
  CodexRecord,
  CodexRun,
  CodexState,
  CommandOutcome,
  DeliveredPlugin,
} from '@domain/plugins'
import {
  CODEX_ENTRIES,
  CODEX_RUNS,
  CODEX_STEPS,
  codexRecordAfter,
  COMMAND_OUTCOMES,
  keepCodexRecord,
  mayRunCodex,
  planCodexActivation,
  pluginId,
  USER_MARKETPLACE,
} from '@domain/plugins'
import type {CodexResolution, HarnessRun} from '@infrastructure/plugins'
import {
  CODEX_ACTIVATION_RECORD_PATH,
  CODEX_COMMAND_TIMEOUT_MS,
  CODEX_MIN_VERSION,
  CODEX_STATE_READS,
  deleteCodexActivationRecord,
  meetsCodexMinimum,
  parseCodexVersion,
  readCodexActivationRecord,
  readCodexState,
  RECORD_STATES,
  resolveCodex,
  runHarnessCli,
  samePath,
  writeCodexActivationRecord,
} from '@infrastructure/plugins'

import {SYNC_MESSAGES} from './messages'

const messagesFor = (run: CodexRun) =>
  run === CODEX_RUNS.UNINSTALL ? SYNC_MESSAGES.uninstallCodexActivation : SYNC_MESSAGES.codexActivation

/** Spec 0008 §6 "Codex CLI activation", for a user sync that delivers to Codex or tears down, or an uninstall. */
export interface CodexActivationStep {
  run: CodexRun
  delivered: DeliveredPlugin[]
  /** Forge's Codex root, absolute. */
  root: string
  /** `$CODEX_HOME` resolved, else `~/.codex`. */
  codexHome: string
  /** Whether `CODEX_HOME` was set: a set home that does not exist skips the step. */
  codexHomeSet: boolean
  /** Delivered plugins whose Codex tree has `hooks/hooks.json`: Codex asks the user to review them after an `add`. */
  hooks?: readonly string[]
  /** Dry run: the commands the step would run. Committed run: the commands that succeeded. */
  lines?: string[]
  /** Delivered plugins disabled in Codex, which forge leaves alone. */
  notes?: string[]
  warnings?: string[]
  /** Committed run: each planned command that did not succeed, ready to run by hand. */
  unfinished?: string[]
}

// PowerShell reads `,` as an array and a leading `@` as splatting, so neither counts as safe.
const SHELL_SAFE = /^(?!@)[\w@%+=:./-]+$/

/**
 * Quotes an argument for pasting: single quotes keep `$`, backticks and backslashes literal in POSIX shells and in
 * PowerShell, the shell these lines target on Windows; only the way to write a quote inside differs.
 */
const shellQuoted = (arg: string, platform: NodeJS.Platform) =>
  SHELL_SAFE.test(arg)
    ? arg
    : platform === 'win32'
      ? `'${arg.replaceAll("'", "''")}'`
      : `'${arg.replaceAll("'", `'\\''`)}'`

export const codexCommandLine = (command: Pick<CodexCommand, 'args'>, platform = process.platform) =>
  ['codex', ...command.args.map((arg) => shellQuoted(arg, platform))].join(' ')

const recordPath = join('~', CODEX_ACTIVATION_RECORD_PATH).replaceAll('\\', '/')

const teardownArgs = (plugins: Readonly<Record<string, string>>) => [
  ...Object.keys(plugins).map((name) => ['plugin', 'remove', pluginId(name)]),
  ['plugin', 'marketplace', 'remove', USER_MARKETPLACE],
]

/**
 * The commands that remove forge's plugins and marketplace from a `CODEX_HOME` forge no longer uses. PowerShell has
 * no per-command environment, so each Windows line sets `CODEX_HOME` and puts the previous value back.
 */
export const movedHomeCommands = (
  recorded: string,
  plugins: Readonly<Record<string, string>>,
  platform = process.platform,
) =>
  teardownArgs(plugins).map((args) => {
    const home = shellQuoted(recorded, platform)
    const line = codexCommandLine({args}, platform)
    return platform === 'win32'
      ? `& { $h = $env:CODEX_HOME; $env:CODEX_HOME = ${home}; ${line}; $env:CODEX_HOME = $h }`
      : `CODEX_HOME=${home} ${line}`
  })

/** What a skipped uninstall leaves to run by hand: removing each recorded plugin and the marketplace. */
const leftByUninstall = (record: CodexRecord, codexHome: string) =>
  record.codexHome && !samePath(record.codexHome, codexHome)
    ? movedHomeCommands(record.codexHome, record.plugins)
    : teardownArgs(record.plugins).map((args) => codexCommandLine({args}))

type Prepared =
  | {skip: true; record: CodexRecord}
  | {skip: false; state: CodexState; record: CodexRecord; recordState: string; dropRecord: boolean}

/**
 * Reads the record and Codex's state, both read-only, and settles a record left for another `CODEX_HOME`: with
 * nothing of forge's left there, the record goes; otherwise the step stops and says how to clean up that home.
 */
async function prepare(step: CodexActivationStep, home: string, warnings: string[]): Promise<Prepared> {
  const M = messagesFor(step.run)
  const read = await readCodexActivationRecord(home)
  if (read.state === RECORD_STATES.UNREADABLE) warnings.push(M.recordUnreadable(recordPath))
  const current = await readCodexState(step.codexHome, step.root, {homeRequired: step.codexHomeSet})
  if (current.status === CODEX_STATE_READS.MISSING_HOME)
    return (warnings.push(M.homeMissing(step.codexHome)), {skip: true, record: read.record})
  if (current.status === CODEX_STATE_READS.UNREADABLE)
    return (warnings.push(M.stateUnreadable(current.path, current.error)), {skip: true, record: read.record})
  let record = read.record
  let dropRecord = false
  const recordedHome = record.codexHome
  if (recordedHome && !samePath(recordedHome, step.codexHome)) {
    const there = await readCodexState(recordedHome, step.root)
    const empty =
      there.status === CODEX_STATE_READS.OK &&
      there.state.marketplace === CODEX_ENTRIES.NONE &&
      !there.state.plugins.length
    if (!empty) {
      warnings.push(M.homeMoved(recordedHome, step.codexHome, movedHomeCommands(recordedHome, record.plugins)))
      return {skip: true, record}
    }
    record = {plugins: {}}
    dropRecord = true
  }
  return {skip: false, state: current.state, record, recordState: read.state, dropRecord}
}

const inputFor = (step: CodexActivationStep, state: CodexState, record: CodexRecord) => ({
  run: step.run,
  delivered: step.delivered,
  root: step.root,
  state,
  record,
})

/** The dry run runs no command, not even `codex --version`: it lists what the step would run. */
export async function previewCodexActivation(step: CodexActivationStep, home: string): Promise<void> {
  const M = messagesFor(step.run)
  const warnings: string[] = []
  step.warnings = warnings
  step.lines = []
  step.notes = []
  const prepared = await prepare(step, home, warnings)
  if (prepared.skip) return
  const plan = planCodexActivation(inputFor(step, prepared.state, prepared.record))
  step.lines = plan.commands.map((command) => codexCommandLine(command))
  step.notes = plan.disabled.map(({name}) => M.disabled(name))
}

export interface CodexActivationDependencies {
  resolve?: (recorded?: string) => CodexResolution
  run?: (path: string, args: readonly string[], timeoutMs: number) => Promise<HarnessRun>
  timeoutMs?: number
}

const activationTimeout = () => Number(process.env.FORGE_TEST_CODEX_TIMEOUT_MS) || CODEX_COMMAND_TIMEOUT_MS

const firstLine = (text: string) =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean) ?? ''

const without = (plugins: Readonly<Record<string, string>>, names: readonly string[]) =>
  Object.fromEntries(Object.entries(plugins).filter(([name]) => !names.includes(name)))

/**
 * Runs the step after the commit. Nothing here can roll the sync back: every failure is a warning, and the next sync
 * decides again from Codex's state and the record, so it retries what failed.
 */
export async function runCodexActivation(
  step: CodexActivationStep,
  home: string,
  dependencies: CodexActivationDependencies = {},
): Promise<void> {
  const M = messagesFor(step.run)
  const lines: string[] = []
  const warnings: string[] = []
  const notes: string[] = []
  const unfinished: string[] = []
  Object.assign(step, {lines, warnings, notes, unfinished})
  const prepared = await prepare(step, home, warnings)
  if (prepared.skip) {
    // No later sync retries an uninstall: the record goes, and what it names is left to run by hand.
    if (step.run === CODEX_RUNS.UNINSTALL) {
      unfinished.push(...leftByUninstall(prepared.record, step.codexHome))
      await deleteCodexActivationRecord(home)
    }
    return
  }
  if (prepared.dropRecord) await deleteCodexActivationRecord(home)
  let codex = prepared.record.codex
  let plugins: Record<string, string> = {...prepared.record.plugins}
  let saved = prepared.recordState === RECORD_STATES.OK && !prepared.dropRecord ? JSON.stringify(plugins) : null
  const save = async () => {
    if (!codex) return
    try {
      await writeCodexActivationRecord(home, {codex, codexHome: step.codexHome, plugins})
      saved = JSON.stringify(plugins)
    } catch (error) {
      warnings.push(M.recordWriteFailed(recordPath, error instanceof Error ? error.message : String(error)))
    }
  }
  const disabled = (plan: CodexActivationPlan) => {
    for (const {name, outOfDate} of plan.disabled)
      if (outOfDate) warnings.push(M.disabledOutOfDate(name))
      else notes.push(M.disabled(name))
  }
  const first = planCodexActivation(inputFor(step, prepared.state, prepared.record))
  plugins = without(plugins, first.dropped)
  const done: Array<{command: CodexCommand; outcome: CommandOutcome}> = []
  let planned = first.commands
  let after = prepared.state
  try {
    if (!first.commands.length) disabled(first)
    else {
      const resolved = (dependencies.resolve ?? resolveCodex)(prepared.record.codex)
      const run = dependencies.run ?? runHarnessCli
      const timeout = dependencies.timeoutMs ?? activationTimeout()
      let blocked: string | undefined
      if ('npmShim' in resolved) blocked = M.codexExeMissing(resolved.npmShim)
      else if ('missing' in resolved)
        blocked = resolved.shellScript ? M.codexNeedsExe(resolved.shellScript) : M.codexMissing(CODEX_MIN_VERSION)
      else {
        const probe = await run(resolved.path, ['--version'], timeout)
        const version = probe.outcome === COMMAND_OUTCOMES.SUCCEEDED ? parseCodexVersion(probe.stdout) : null
        const probeLine = codexCommandLine({args: ['--version']})
        if (probe.outcome === COMMAND_OUTCOMES.FAILED)
          blocked = M.probeFailed(probeLine, probe.exitCode, firstLine(probe.stderr))
        else if (probe.outcome === COMMAND_OUTCOMES.TIMED_OUT) blocked = M.probeTimedOut(probeLine, timeout / 1000)
        else if (!version || !meetsCodexMinimum(version)) blocked = M.codexTooOld(version, CODEX_MIN_VERSION)
      }
      if ('missing' in resolved || blocked !== undefined) {
        if (blocked !== undefined) warnings.push(blocked)
        // The disabled plugins come from the state already read, whether or not codex can run.
        disabled(first)
      } else {
        const path = resolved.path
        codex = path
        const execute = async (commands: readonly CodexCommand[]) => {
          for (const command of commands) {
            let outcome: CommandOutcome = COMMAND_OUTCOMES.SKIPPED
            if (mayRunCodex(command, done)) {
              const result = await run(path, command.args, timeout)
              outcome = result.outcome
              if (outcome === COMMAND_OUTCOMES.SUCCEEDED) {
                lines.push(M.ran(codexCommandLine(command)))
                if (command.step === CODEX_STEPS.ADD && command.plugin && step.hooks?.includes(command.plugin))
                  notes.push(M.hookReview(command.plugin))
              } else if (outcome === COMMAND_OUTCOMES.FAILED)
                warnings.push(M.failed(codexCommandLine(command), result.exitCode, firstLine(result.stderr)))
              else warnings.push(M.timedOut(codexCommandLine(command), timeout / 1000))
            }
            done.push({command, outcome})
            const before = JSON.stringify(plugins)
            plugins = codexRecordAfter(plugins, command, outcome)
            if (outcome === COMMAND_OUTCOMES.SUCCEEDED || JSON.stringify(plugins) !== before) await save()
          }
        }
        const marketplace = first.commands.filter((command) => command.step === CODEX_STEPS.MARKETPLACE)
        let rest = first.commands.filter((command) => command.step !== CODEX_STEPS.MARKETPLACE)
        let plan = first
        await execute(marketplace)
        if (marketplace.length) {
          // A marketplace `remove` and `add` may change what Codex records: plan steps 2 and 3 afresh.
          const reread = await readCodexState(step.codexHome, step.root)
          if (reread.status === CODEX_STATE_READS.OK) {
            plan = planCodexActivation(inputFor(step, reread.state, {codex, plugins}), {afterMarketplace: true})
            plugins = without(plugins, plan.dropped)
            rest = plan.commands
          }
          planned = [...marketplace, ...rest]
        }
        disabled(plan)
        await execute(rest)
        const skipped = done.filter(({outcome}) => outcome === COMMAND_OUTCOMES.SKIPPED)
        if (skipped.length) warnings.push(M.skipped(skipped.map(({command}) => codexCommandLine(command))))
      }
    }
  } finally {
    // A missing codex or a run that threw leaves every planned command that did not succeed.
    const outcomes = new Map(done.map(({command, outcome}) => [command, outcome]))
    for (const command of planned)
      if (outcomes.get(command) !== COMMAND_OUTCOMES.SUCCEEDED) unfinished.push(codexCommandLine(command))
  }
  if (done.length) {
    const reread = await readCodexState(step.codexHome, step.root)
    // An unreadable re-read keeps the record: it may still be the only trace of a pending teardown.
    after = reread.status === CODEX_STATE_READS.OK ? reread.state : {...after, marketplace: CODEX_ENTRIES.AT_ROOT}
  }
  if (!keepCodexRecord(step.run, plugins, after.marketplace)) {
    if (prepared.recordState !== RECORD_STATES.MISSING || saved !== null) await deleteCodexActivationRecord(home)
  } else if (JSON.stringify(plugins) !== saved) await save()
}

/** Runs the step after a committed sync; a step that throws is one warning, the sync stands. */
export async function activateCodexAfterCommit(step: CodexActivationStep, home: string): Promise<void> {
  try {
    await runCodexActivation(step, home)
  } catch (error) {
    step.warnings = [
      ...(step.warnings ?? []),
      messagesFor(step.run).stepFailed(error instanceof Error ? error.message : String(error)),
    ]
  }
}
