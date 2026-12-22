import {describe, expect, it} from 'bun:test'

import type {CommandOutcome} from './activation'
import {COMMAND_OUTCOMES as O} from './activation'
import type {CodexActivationInput, CodexCommand, CodexPluginState, CodexState} from './codex-activation'
import {
  CODEX_ENTRIES as E,
  CODEX_RUNS,
  codexRecordAfter,
  keepCodexRecord,
  mayRunCodex,
  planCodexActivation,
} from './codex-activation'

const ROOT = '/home/u/.crucible/forge/marketplaces/codex'
const A = {name: 'alpha', hash: 'sha256:a1'}
const B = {name: 'beta', hash: 'sha256:b1'}

const installed = (name: string, extra: Partial<CodexPluginState> = {}): CodexPluginState => ({
  name,
  configured: true,
  disabled: false,
  installed: true,
  ...extra,
})
const input = (overrides: Partial<CodexActivationInput>): CodexActivationInput => ({
  run: CODEX_RUNS.SYNC,
  delivered: [],
  root: ROOT,
  state: {marketplace: E.NONE, plugins: []},
  record: {plugins: {}},
  ...overrides,
})
const argv = (commands: readonly CodexCommand[]) => commands.map((command) => command.args.join(' '))

/** Codex as probed (spec 0008 Sources): what each command does to its state when it succeeds. */
function applyToState(state: CodexState, command: CodexCommand, hashes: Map<string, string>): CodexState {
  const [, verb, target] = command.args
  if (verb === 'marketplace') return {...state, marketplace: target === 'add' ? E.AT_ROOT : E.NONE}
  const others = state.plugins.filter(({name}) => name !== command.plugin)
  if (verb === 'add') {
    hashes.set(command.plugin!, command.hash!)
    return {...state, plugins: [...others, installed(command.plugin!)]}
  }
  return {...state, plugins: others}
}

/** The step's control flow over a simulated Codex: step 1, a state re-read, then the rest, gated by `mayRunCodex`. */
function execute(
  start: CodexActivationInput,
  fail: (command: CodexCommand) => CommandOutcome | undefined = () => undefined,
) {
  let state = start.state
  let plugins: Record<string, string> = {...start.record.plugins}
  const hashes = new Map<string, string>()
  const history: Array<{command: CodexCommand; outcome: CommandOutcome}> = []
  const runAll = (commands: readonly CodexCommand[]) => {
    for (const command of commands) {
      const outcome = !mayRunCodex(command, history) ? O.SKIPPED : (fail(command) ?? O.SUCCEEDED)
      if (outcome === O.SUCCEEDED) state = applyToState(state, command, hashes)
      history.push({command, outcome})
      plugins = codexRecordAfter(plugins, command, outcome)
    }
  }
  const first = planCodexActivation(start)
  for (const name of first.dropped) delete plugins[name]
  const marketplace = first.commands.filter(({step}) => step === 'marketplace')
  runAll(marketplace)
  let rest = first.commands.filter(({step}) => step !== 'marketplace')
  if (marketplace.length) {
    const next = planCodexActivation({...start, state, record: {plugins}}, {afterMarketplace: true})
    for (const name of next.dropped) delete plugins[name]
    rest = next.commands
  }
  runAll(rest)
  return {history, state, plugins, keep: keepCodexRecord(start.run, plugins, state.marketplace)}
}

describe('0008 AC-11 planner: state table rows', () => {
  const cases: Array<{row: string; input: Partial<CodexActivationInput>; expected: string[]}> = [
    {
      row: 'X1: plugins, no entry',
      input: {delivered: [A, B], state: {marketplace: E.NONE, plugins: [installed('gone')]}},
      expected: [
        `plugin marketplace add ${ROOT}`,
        'plugin add alpha@crucible-forge-user',
        'plugin add beta@crucible-forge-user',
        'plugin remove gone@crucible-forge-user',
      ],
    },
    {
      row: 'X1: plugins, entry elsewhere',
      input: {
        delivered: [A],
        state: {marketplace: E.ELSEWHERE, plugins: [installed('alpha')]},
        record: {plugins: {alpha: A.hash}},
      },
      expected: ['plugin marketplace remove crucible-forge-user', `plugin marketplace add ${ROOT}`],
    },
    {
      row: 'X2: plugins, entry at the root',
      input: {
        delivered: [A, B],
        state: {marketplace: E.AT_ROOT, plugins: [installed('alpha'), installed('old')]},
        record: {plugins: {alpha: A.hash, old: 'sha256:o'}},
      },
      expected: ['plugin add beta@crucible-forge-user', 'plugin remove old@crucible-forge-user'],
    },
    {
      row: 'X3: no plugin, entry exists',
      input: {state: {marketplace: E.AT_ROOT, plugins: [installed('alpha'), installed('beta', {installed: false})]}},
      expected: [
        'plugin remove alpha@crucible-forge-user',
        'plugin remove beta@crucible-forge-user',
        'plugin marketplace remove crucible-forge-user',
      ],
    },
    {
      row: 'X3: entry elsewhere, nothing installed',
      input: {state: {marketplace: E.ELSEWHERE, plugins: []}},
      expected: ['plugin marketplace remove crucible-forge-user'],
    },
    {
      row: 'X4: no plugin, no entry, an install left',
      input: {state: {marketplace: E.NONE, plugins: [installed('alpha', {configured: false})]}},
      expected: ['plugin remove alpha@crucible-forge-user'],
    },
    {row: 'X4: no plugin, no entry, nothing installed', input: {}, expected: []},
    {
      row: 'U1: uninstall with an entry',
      input: {run: CODEX_RUNS.UNINSTALL, delivered: [], state: {marketplace: E.AT_ROOT, plugins: [installed('alpha')]}},
      expected: ['plugin remove alpha@crucible-forge-user', 'plugin marketplace remove crucible-forge-user'],
    },
    {
      row: 'U2: uninstall without an entry',
      input: {run: CODEX_RUNS.UNINSTALL, state: {marketplace: E.NONE, plugins: [installed('alpha')]}},
      expected: ['plugin remove alpha@crucible-forge-user'],
    },
  ]
  for (const {row, input: overrides, expected} of cases)
    it(row, () => expect(argv(planCodexActivation(input(overrides)).commands)).toEqual(expected))
})

describe('0008 AC-11 planner: step rows', () => {
  const at = (plugins: CodexPluginState[], record: Record<string, string> = {}) =>
    input({delivered: [A], state: {marketplace: E.AT_ROOT, plugins}, record: {plugins: record}})

  it('adds a delivered plugin that is not installed, including one configured without its cache copy', () => {
    expect(argv(planCodexActivation(at([])).commands)).toEqual(['plugin add alpha@crucible-forge-user'])
    // Recovery: the record hash matches, but Codex's copy was deleted.
    const recovery = planCodexActivation(at([installed('alpha', {installed: false})], {alpha: A.hash}))
    expect(argv(recovery.commands)).toEqual(['plugin add alpha@crucible-forge-user'])
    expect(recovery.commands[0]).toMatchObject({step: 'add', plugin: 'alpha', hash: A.hash})
  })

  it('re-adds an installed enabled plugin when the record hash differs or the record is empty, else nothing', () => {
    expect(argv(planCodexActivation(at([installed('alpha')], {alpha: 'sha256:old'})).commands)).toEqual([
      'plugin add alpha@crucible-forge-user',
    ])
    expect(argv(planCodexActivation(at([installed('alpha')])).commands)).toEqual([
      'plugin add alpha@crucible-forge-user',
    ])
    expect(planCodexActivation(at([installed('alpha')], {alpha: A.hash})).commands).toEqual([])
  })

  it('an empty record gives one add per installed enabled plugin', () => {
    const plan = planCodexActivation(
      input({delivered: [A, B], state: {marketplace: E.AT_ROOT, plugins: [installed('alpha'), installed('beta')]}}),
    )
    expect(argv(plan.commands)).toEqual(['plugin add alpha@crucible-forge-user', 'plugin add beta@crucible-forge-user'])
  })

  it('runs nothing for a disabled plugin and flags it out of date only when the record hash differs', () => {
    for (const plugin of [
      installed('alpha', {disabled: true}),
      installed('alpha', {disabled: true, installed: false}),
    ]) {
      const current = planCodexActivation(at([plugin], {alpha: A.hash}))
      expect(current.commands).toEqual([])
      expect(current.disabled).toEqual([{name: 'alpha', outOfDate: false}])
      const stale = planCodexActivation(at([plugin], {alpha: 'sha256:old'}))
      expect(stale.commands).toEqual([])
      expect(stale.disabled).toEqual([{name: 'alpha', outOfDate: true}])
    }
  })

  it('removes every plugin Codex knows from crucible-forge-user that is not delivered', () => {
    const plan = planCodexActivation(
      at([installed('alpha'), installed('x', {installed: false}), installed('y', {configured: false})], {
        alpha: A.hash,
      }),
    )
    expect(argv(plan.commands)).toEqual(['plugin remove x@crucible-forge-user', 'plugin remove y@crucible-forge-user'])
  })

  it('drops record entries whose plugin Codex no longer records', () => {
    const plan = planCodexActivation(at([installed('alpha')], {alpha: A.hash, lost: 'sha256:l'}))
    expect(plan.dropped).toEqual(['lost'])
    expect(planCodexActivation(at([], {constructor: 'x'})).dropped).toEqual(['constructor'])
  })

  it('re-plans steps 2 and 3 from the re-read state after step 1', () => {
    const plan = planCodexActivation(
      input({
        delivered: [A],
        state: {marketplace: E.NONE, plugins: [installed('alpha')]},
        record: {plugins: {alpha: A.hash}},
      }),
      {afterMarketplace: true},
    )
    expect(plan.commands).toEqual([])
    // Before step 1 the copy is installed and current; a re-read that shows it gone gives the re-plan an `add`.
    const before = input({
      delivered: [A],
      state: {marketplace: E.ELSEWHERE, plugins: [installed('alpha')]},
      record: {plugins: {alpha: A.hash}},
    })
    expect(argv(planCodexActivation(before).commands)).toEqual([
      'plugin marketplace remove crucible-forge-user',
      `plugin marketplace add ${ROOT}`,
    ])
    const reread = {...before, state: {marketplace: E.AT_ROOT, plugins: [installed('alpha', {installed: false})]}}
    expect(argv(planCodexActivation(reread, {afterMarketplace: true}).commands)).toEqual([
      'plugin add alpha@crucible-forge-user',
    ])
  })
})

describe('0008 AC-12 order rules', () => {
  const x1 = input({delivered: [A], state: {marketplace: E.ELSEWHERE, plugins: [installed('old')]}})
  const outcomes = (run: ReturnType<typeof execute>) =>
    run.history.map(({command, outcome}) => `${command.args.slice(1).join(' ')}: ${outcome}`)

  it('a timeout skips every later command', () => {
    const run = execute(x1, (command) => (command.args[2] === 'remove' ? O.TIMED_OUT : undefined))
    expect(outcomes(run)).toEqual([
      'marketplace remove crucible-forge-user: timed-out',
      `marketplace add ${ROOT}: skipped`,
      'add alpha@crucible-forge-user: skipped',
      'remove old@crucible-forge-user: skipped',
    ])
  })

  it('a failed step-1 remove skips its add and step 2, not step 3', () => {
    const run = execute(x1, (command) => (command.args[1] === 'marketplace' ? O.FAILED : undefined))
    expect(outcomes(run)).toEqual([
      'marketplace remove crucible-forge-user: failed',
      `marketplace add ${ROOT}: skipped`,
      'add alpha@crucible-forge-user: skipped',
      'remove old@crucible-forge-user: succeeded',
    ])
    expect(run.plugins).toEqual({})
  })

  it('a failed step-1 add skips step 2, not step 3', () => {
    const run = execute(x1, (command) => (command.args[2] === 'add' ? O.FAILED : undefined))
    expect(outcomes(run).slice(1)).toEqual([
      `marketplace add ${ROOT}: failed`,
      'add alpha@crucible-forge-user: skipped',
      'remove old@crucible-forge-user: succeeded',
    ])
  })

  it('the cleanup runs only after every step 3 succeeded', () => {
    const x3 = input({state: {marketplace: E.AT_ROOT, plugins: [installed('alpha'), installed('beta')]}})
    const failed = execute(x3, (command) => (command.plugin === 'beta' ? O.FAILED : undefined))
    expect(outcomes(failed)).toEqual([
      'remove alpha@crucible-forge-user: succeeded',
      'remove beta@crucible-forge-user: failed',
      'marketplace remove crucible-forge-user: skipped',
    ])
    expect(failed.plugins).toEqual({beta: ''})
    expect(failed.keep).toBe(true)
    const done = execute(x3)
    expect(outcomes(done).at(-1)).toBe('marketplace remove crucible-forge-user: succeeded')
    expect(done.keep).toBe(false)
  })

  it('a successful run moves X1 to X2 and X3 to X4', () => {
    const x1Done = execute(x1)
    expect(x1Done.state.marketplace).toBe(E.AT_ROOT)
    expect(x1Done.plugins).toEqual({alpha: A.hash})
    expect(planCodexActivation({...x1, state: x1Done.state, record: {plugins: x1Done.plugins}}).commands).toEqual([])
    const x3Done = execute(
      input({state: {marketplace: E.AT_ROOT, plugins: [installed('alpha')]}, record: {plugins: {alpha: A.hash}}}),
    )
    expect(x3Done.state).toEqual({marketplace: E.NONE, plugins: []})
    expect(x3Done.plugins).toEqual({})
  })
})

describe('0008 AC-12 record entries', () => {
  const add: CodexCommand = {step: 'add', args: [], plugin: 'alpha', hash: 'sha256:new'}
  const remove: CodexCommand = {step: 'remove', args: [], plugin: 'alpha'}
  const plugins = {alpha: 'sha256:old', beta: 'sha256:b'}

  it('sets an entry after a successful add and deletes it after a successful remove', () => {
    expect(codexRecordAfter(plugins, add, O.SUCCEEDED)).toEqual({alpha: 'sha256:new', beta: 'sha256:b'})
    expect(codexRecordAfter(plugins, add, O.FAILED)).toEqual(plugins)
    expect(codexRecordAfter(plugins, remove, O.SUCCEEDED)).toEqual({beta: 'sha256:b'})
  })

  it('keeps or adds an entry for a remove that did not succeed', () => {
    expect(codexRecordAfter(plugins, remove, O.TIMED_OUT)).toEqual(plugins)
    expect(codexRecordAfter({}, remove, O.SKIPPED)).toEqual({alpha: ''})
    expect(codexRecordAfter(plugins, {step: 'cleanup', args: []}, O.SUCCEEDED)).toEqual(plugins)
  })

  it('keeps the record while it has entries or Codex has the entry; an uninstall never keeps it', () => {
    expect(keepCodexRecord(CODEX_RUNS.SYNC, {}, E.NONE)).toBe(false)
    expect(keepCodexRecord(CODEX_RUNS.SYNC, {a: 'h'}, E.NONE)).toBe(true)
    expect(keepCodexRecord(CODEX_RUNS.SYNC, {}, E.AT_ROOT)).toBe(true)
    expect(keepCodexRecord(CODEX_RUNS.SYNC, {}, E.ELSEWHERE)).toBe(true)
    expect(keepCodexRecord(CODEX_RUNS.UNINSTALL, {a: 'h'}, E.AT_ROOT)).toBe(false)
  })
})
