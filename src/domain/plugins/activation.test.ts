import {describe, expect, it} from 'bun:test'

import type {
  ActivationCommand,
  ActivationInput,
  ActivationLayout,
  ActivationRun,
  CommandOutcome,
  DroidRegistry,
} from './activation'
import {
  activationLayout,
  COMMAND_OUTCOMES as O,
  isStale,
  keepRecord,
  MARKETPLACE_KEY,
  mayRun,
  planActivation,
  pluginKey,
  recordAfter,
} from './activation'

const ROOT = '/home/u/.crucible/forge/marketplaces/crucible-forge-user'
const CACHE = '/home/u/.crucible/forge/plugins'
const A = {name: 'alpha', hash: 'sha256:a1'}
const B = {name: 'beta', hash: 'sha256:b1'}

const input = (overrides: Partial<ActivationInput>): ActivationInput => ({
  run: 'cli',
  delivered: [],
  root: ROOT,
  registry: {marketplacePath: null, installed: []},
  record: {plugins: {}},
  foreignKeys: new Set(),
  ...overrides,
})
const argv = (commands: readonly ActivationCommand[]) => commands.map((command) => command.args.join(' '))

/** Droid as probed (§11): what each command does to its registry when it succeeds. */
function applyToRegistry(registry: DroidRegistry, command: ActivationCommand): DroidRegistry {
  const [, verb, target] = command.args
  const installed = new Set(registry.installed)
  if (verb === 'marketplace') return {...registry, marketplacePath: target === 'add' ? command.args[3] : null}
  if (verb === 'install') installed.add(command.plugin!)
  if (verb === 'uninstall') installed.delete(command.plugin!)
  return {...registry, installed: [...installed].sort()}
}

/**
 * The activation step's control flow over a simulated Droid: step 1, a registry re-read, then the rest, each command
 * gated by `mayRun` and the record updated after each one. `fail` gives the outcome of a command that does not succeed.
 */
function execute(
  start: ActivationInput,
  fail: (command: ActivationCommand) => CommandOutcome | undefined = () => undefined,
) {
  let registry = start.registry
  let plugins: Record<string, string> = {...start.record.plugins}
  const history: Array<{command: ActivationCommand; outcome: CommandOutcome}> = []
  const runAll = (commands: ReturnType<typeof planActivation>['commands']) => {
    for (const command of commands) {
      const outcome = command.skipped
        ? O.SKIPPED_OWNER
        : !mayRun(command, history)
          ? O.SKIPPED
          : (fail(command) ?? O.SUCCEEDED)
      if (outcome === O.SUCCEEDED) registry = applyToRegistry(registry, command)
      plugins = recordAfter(plugins, command, outcome)
      history.push({command, outcome})
    }
  }
  const first = planActivation(start)
  for (const name of first.dropped) delete plugins[name]
  const marketplace = first.commands.filter((command) => command.step === 'marketplace')
  if (marketplace.length) {
    runAll(marketplace)
    runAll(planActivation({...start, registry, record: {plugins}}, {afterMarketplace: true}).commands)
  } else runAll(first.commands)
  const next = {...start, registry, record: {plugins}}
  return {history, next, keep: keepRecord(start.run, plugins, isStale(next)), layout: activationLayout(next)}
}

interface Row {
  row: string
  run: ActivationRun
  delivered: ActivationInput['delivered']
  registry: DroidRegistry
  record: Record<string, string>
  layout: ActivationLayout
  commands: string[]
  dropped?: string[]
  /** After every command succeeded: the key restore's layout, and whether the record file stays. */
  restored: ActivationLayout
  keep: boolean
}

const ADD = `plugin marketplace add ${ROOT}`
const REMOVE = 'plugin marketplace remove crucible-forge-user'
const verb = (action: string, name: string) => `plugin ${action} ${name}@crucible-forge-user --scope user`
const ROOT_LAYOUT: ActivationLayout = {root: 'write', marketplaceKey: 'root'}
const KEPT: ActivationLayout = {root: 'keep', marketplaceKey: 'cache'}

// The §5 state table, one case per row and activation record state. Columns: sync transaction (`layout`), commands,
// key restore and record (`restored`, `keep`).
const ROWS: Row[] = [
  {
    row: 'C1, Droid has no marketplace record',
    run: 'cli',
    delivered: [A, B],
    registry: {marketplacePath: null, installed: []},
    record: {},
    layout: ROOT_LAYOUT,
    commands: [ADD, verb('install', 'alpha'), verb('install', 'beta')],
    restored: ROOT_LAYOUT,
    keep: true,
  },
  {
    row: 'C1, record at another path, empty activation record',
    run: 'cli',
    delivered: [A, B],
    registry: {marketplacePath: CACHE, installed: ['alpha']},
    record: {},
    layout: ROOT_LAYOUT,
    commands: [REMOVE, ADD, verb('update', 'alpha'), verb('install', 'beta')],
    restored: ROOT_LAYOUT,
    keep: true,
  },
  {
    row: 'C2, record current for one plugin, stale for another, and an install no longer delivered',
    run: 'cli',
    delivered: [A, B],
    registry: {marketplacePath: ROOT, installed: ['alpha', 'beta', 'gamma']},
    record: {alpha: A.hash, beta: 'sha256:old', gamma: 'sha256:g'},
    layout: ROOT_LAYOUT,
    commands: [verb('update', 'beta'), verb('uninstall', 'gamma')],
    restored: ROOT_LAYOUT,
    keep: true,
  },
  {
    row: 'C2, empty activation record: one update per installed plugin',
    run: 'cli',
    delivered: [A, B],
    registry: {marketplacePath: ROOT, installed: ['alpha', 'beta']},
    record: {},
    layout: ROOT_LAYOUT,
    commands: [verb('update', 'alpha'), verb('update', 'beta')],
    restored: ROOT_LAYOUT,
    keep: true,
  },
  {
    row: 'C3, stale record, entries for a plugin Droid dropped',
    run: 'cli',
    delivered: [],
    registry: {marketplacePath: ROOT, installed: ['alpha']},
    record: {alpha: A.hash, gone: 'sha256:x'},
    layout: KEPT,
    commands: [verb('uninstall', 'alpha'), REMOVE],
    dropped: ['gone'],
    restored: {root: 'remove', marketplaceKey: 'none'},
    keep: false,
  },
  {
    row: 'C4, record at another path, an install left from crucible-forge-user',
    run: 'cli',
    delivered: [],
    registry: {marketplacePath: CACHE, installed: ['alpha']},
    record: {},
    layout: {root: 'remove', marketplaceKey: 'none'},
    commands: [verb('uninstall', 'alpha')],
    restored: {root: 'remove', marketplaceKey: 'none'},
    keep: false,
  },
  {
    row: 'C4, nothing left',
    run: 'cli',
    delivered: [],
    registry: {marketplacePath: null, installed: []},
    record: {},
    layout: {root: 'remove', marketplaceKey: 'none'},
    commands: [],
    restored: {root: 'remove', marketplaceKey: 'none'},
    keep: false,
  },
  {
    row: 'S1, stale record with plugins delivered: every install goes, record or not',
    run: 'settings',
    delivered: [A],
    registry: {marketplacePath: ROOT, installed: ['alpha', 'beta']},
    record: {},
    layout: KEPT,
    commands: [verb('uninstall', 'alpha'), verb('uninstall', 'beta'), REMOVE],
    restored: {root: 'remove', marketplaceKey: 'cache'},
    keep: false,
  },
  {
    row: 'S1, stale record and no plugin delivered: the key stays for the cleanup',
    run: 'settings',
    delivered: [],
    registry: {marketplacePath: ROOT, installed: []},
    record: {alpha: A.hash},
    layout: KEPT,
    commands: [REMOVE],
    dropped: ['alpha'],
    restored: {root: 'remove', marketplaceKey: 'none'},
    keep: false,
  },
  {
    row: "S2, record entries: only the record's plugins Droid still records",
    run: 'settings',
    delivered: [A],
    registry: {marketplacePath: CACHE, installed: ['alpha', 'beta']},
    record: {beta: B.hash, gone: 'sha256:x'},
    layout: {root: 'remove', marketplaceKey: 'cache'},
    commands: [verb('uninstall', 'beta')],
    dropped: ['gone'],
    restored: {root: 'remove', marketplaceKey: 'cache'},
    keep: false,
  },
  {
    row: "S3, Droid's own settings-mode installs and no record: nothing runs",
    run: 'settings',
    delivered: [A],
    registry: {marketplacePath: CACHE, installed: ['alpha']},
    record: {},
    layout: {root: 'remove', marketplaceKey: 'cache'},
    commands: [],
    restored: {root: 'remove', marketplaceKey: 'cache'},
    keep: false,
  },
  {
    row: 'S3, no plugin delivered',
    run: 'settings',
    delivered: [],
    registry: {marketplacePath: null, installed: []},
    record: {},
    layout: {root: 'remove', marketplaceKey: 'none'},
    commands: [],
    restored: {root: 'remove', marketplaceKey: 'none'},
    keep: false,
  },
  {
    row: 'U1, stale record',
    run: 'uninstall',
    delivered: [],
    registry: {marketplacePath: ROOT, installed: ['alpha']},
    record: {alpha: A.hash},
    layout: KEPT,
    commands: [verb('uninstall', 'alpha'), REMOVE],
    restored: {root: 'remove', marketplaceKey: 'none'},
    keep: false,
  },
  {
    row: 'U2, record at another path: every install from crucible-forge-user, record or not',
    run: 'uninstall',
    delivered: [],
    registry: {marketplacePath: CACHE, installed: ['alpha', 'beta']},
    record: {alpha: A.hash},
    layout: {root: 'remove', marketplaceKey: 'none'},
    commands: [verb('uninstall', 'alpha'), verb('uninstall', 'beta')],
    restored: {root: 'remove', marketplaceKey: 'none'},
    keep: false,
  },
]

describe('Droid CLI activation planner (spec 0003 §5 state table)', () => {
  for (const row of ROWS) {
    const start = input({run: row.run, delivered: row.delivered, registry: row.registry, record: {plugins: row.record}})

    it(`${row.row}: transaction, commands, key restore and record`, () => {
      expect(activationLayout(start)).toEqual(row.layout)
      const plan = planActivation(start)
      expect(argv(plan.commands)).toEqual(row.commands)
      expect(plan.dropped).toEqual(row.dropped ?? [])
      const done = execute(start)
      expect(done.history.every(({outcome}) => outcome === O.SUCCEEDED)).toBe(true)
      expect(done.layout).toEqual(row.restored)
      expect(done.keep).toBe(row.keep)
    })

    it(`${row.row}: a fully successful run leaves nothing for the next run`, () => {
      const {next} = execute(start)
      expect(argv(planActivation(next).commands)).toEqual([])
    })

    row.commands.forEach((failing, index) => {
      for (const outcome of [O.FAILED, O.TIMED_OUT])
        it(`${row.row}: command ${index + 1} ${outcome}, the next run retries it and nothing that succeeded`, () => {
          const first = execute(start, (command) => (command.args.join(' ') === failing ? outcome : undefined))
          const succeeded = argv(
            first.history.filter((entry) => entry.outcome === O.SUCCEEDED).map((entry) => entry.command),
          )
          const retry = argv(planActivation(first.next).commands)
          expect(retry).toContain(failing)
          expect(retry.filter((command) => succeeded.includes(command))).toEqual([])
          // While Droid still records the root, the root and the marketplace key stay.
          if (first.next.registry.marketplacePath === ROOT) expect(first.layout.root).not.toBe('remove')
          if (first.next.registry.marketplacePath === ROOT) expect(first.layout.marketplaceKey).not.toBe('none')
          const second = execute(first.next)
          expect(second.history.every((entry) => entry.outcome === O.SUCCEEDED)).toBe(true)
          expect(second.next.registry).toEqual(execute(start).next.registry)
          expect(second.layout).toEqual(row.restored)
        })
    })
  }

  it('S2: a failing uninstall keeps its record entry, so the next settings sync, with no stale record, retries only it', () => {
    const start = input({
      run: 'settings',
      delivered: [A],
      registry: {marketplacePath: null, installed: ['alpha', 'beta']},
      record: {plugins: {alpha: A.hash, beta: B.hash}},
    })
    const first = execute(start, (command) => (command.plugin === 'alpha' ? O.FAILED : undefined))
    expect(first.next.record.plugins).toEqual({alpha: A.hash})
    expect(first.keep).toBe(true)
    expect(argv(planActivation(first.next).commands)).toEqual([verb('uninstall', 'alpha')])
  })

  it('C1 with add succeeding and install failing is C2 next time, retrying only the install', () => {
    const start = input({delivered: [A], registry: {marketplacePath: null, installed: []}})
    const first = execute(start, (command) => (command.step === 'install' ? O.FAILED : undefined))
    expect(first.next.registry.marketplacePath).toBe(ROOT)
    expect(argv(planActivation(first.next).commands)).toEqual([verb('install', 'alpha')])
  })

  it('plans step 2 from the install records re-read after step 1', () => {
    const start = input({
      delivered: [A],
      registry: {marketplacePath: CACHE, installed: ['alpha']},
      record: {plugins: {alpha: A.hash}},
    })
    // `marketplace remove` dropped the install: step 2 installs instead of skipping a current plugin.
    const reread = {...start, registry: {marketplacePath: ROOT, installed: []}}
    expect(argv(planActivation(reread, {afterMarketplace: true}).commands)).toEqual([verb('install', 'alpha')])
  })
})

describe('ownership check', () => {
  it('skips a command whose key holds a value forge did not write, and drops its uninstall entry', () => {
    const start = input({
      run: 'uninstall',
      registry: {marketplacePath: ROOT, installed: ['alpha', 'beta']},
      record: {plugins: {alpha: A.hash, beta: B.hash}},
      foreignKeys: new Set([pluginKey('alpha')]),
    })
    const plan = planActivation(start)
    expect(plan.commands.map((command) => [command.args[1], command.plugin, command.skipped])).toEqual([
      ['uninstall', 'alpha', true],
      ['uninstall', 'beta', undefined],
      ['marketplace', undefined, undefined],
    ])
    const done = execute(start)
    expect(done.history.map((entry) => entry.outcome)).toEqual([O.SKIPPED_OWNER, O.SUCCEEDED, O.SUCCEEDED])
    expect(done.next.record.plugins).toEqual({})
  })

  it('a skipped step 1 holds step 2 back but not step 3', () => {
    const start = input({
      delivered: [A],
      registry: {marketplacePath: null, installed: ['beta']},
      foreignKeys: new Set([MARKETPLACE_KEY]),
    })
    expect(execute(start).history.map((entry) => [entry.command.args[1], entry.outcome])).toEqual([
      ['marketplace', O.SKIPPED_OWNER],
      ['install', O.SKIPPED],
      ['uninstall', O.SUCCEEDED],
    ])
  })
})

describe('plugin names that objects inherit as properties', () => {
  const NAMES = ['constructor', '__proto__', 'toString']
  // Object.fromEntries defines own properties, as JSON.parse does when it reads the record.
  const own = (name: string, hash: string) => Object.fromEntries([[name, hash]]) as Record<string, string>

  for (const name of NAMES) {
    it(`S3: a Droid install named ${name} without a record entry is left alone`, () => {
      const start = input({
        run: 'settings',
        delivered: [A],
        registry: {marketplacePath: CACHE, installed: [name]},
      })
      expect(planActivation(start)).toEqual({commands: [], dropped: []})
    })

    it(`S2: a record entry named ${name} plans its uninstall`, () => {
      const start = input({
        run: 'settings',
        delivered: [A],
        registry: {marketplacePath: CACHE, installed: [name]},
        record: {plugins: own(name, 'sha256:x')},
      })
      expect(argv(planActivation(start).commands)).toEqual([verb('uninstall', name)])
    })

    it(`C1 to C2: ${name} is installed once, recorded as an own entry, and not updated again`, () => {
      const plugin = {name, hash: 'sha256:n1'}
      const first = execute(input({delivered: [plugin]}))
      expect(argv(first.history.map((entry) => entry.command))).toEqual([ADD, verb('install', name)])
      expect(Object.hasOwn(first.next.record.plugins, name)).toBe(true)
      expect(Object.entries(first.next.record.plugins)).toEqual([[name, plugin.hash]])
      expect(argv(planActivation(first.next).commands)).toEqual([])
      expect(argv(planActivation({...first.next, record: {plugins: {}}}).commands)).toEqual([verb('update', name)])
    })

    it(`recordAfter adds and drops an own entry named ${name}`, () => {
      const command: ActivationCommand = {step: 'install', args: [], key: pluginKey(name), plugin: name, hash: 'h'}
      const added = recordAfter({alpha: 'a'}, command, O.SUCCEEDED)
      expect(Object.entries(added)).toEqual([
        ['alpha', 'a'],
        [name, 'h'],
      ])
      expect(Object.getPrototypeOf(added)).toBe(Object.prototype)
      const dropped = recordAfter(added, {...command, step: 'uninstall'}, O.SUCCEEDED)
      expect(Object.entries(dropped)).toEqual([['alpha', 'a']])
    })
  }
})
describe('mayRun', () => {
  const command = (step: ActivationCommand['step']): ActivationCommand => ({step, args: [], key: MARKETPLACE_KEY})
  const after = (...entries: Array<[ActivationCommand['step'], CommandOutcome]>) =>
    entries.map(([step, outcome]) => ({command: command(step), outcome}))

  it('skips every command after a timeout', () => {
    for (const step of ['marketplace', 'install', 'uninstall', 'cleanup'] as const)
      expect(mayRun(command(step), after(['uninstall', O.TIMED_OUT]))).toBe(false)
  })

  it('a failed marketplace command skips install and update, not uninstall', () => {
    expect(mayRun(command('install'), after(['marketplace', O.FAILED]))).toBe(false)
    expect(mayRun(command('uninstall'), after(['marketplace', O.FAILED]))).toBe(true)
  })

  it('the cleanup waits for every uninstall to succeed or be skipped by the ownership check', () => {
    expect(mayRun(command('cleanup'), after(['uninstall', O.SUCCEEDED], ['uninstall', O.SKIPPED_OWNER]))).toBe(true)
    expect(mayRun(command('cleanup'), after(['uninstall', O.SUCCEEDED], ['uninstall', O.FAILED]))).toBe(false)
    expect(mayRun(command('cleanup'), after(['install', O.FAILED]))).toBe(true)
  })
})

describe('recordAfter and keepRecord', () => {
  const install: ActivationCommand = {step: 'install', args: [], key: pluginKey('alpha'), plugin: 'alpha', hash: 'h2'}
  const uninstall: ActivationCommand = {step: 'uninstall', args: [], key: pluginKey('alpha'), plugin: 'alpha'}

  it('keeps an entry until its command succeeds', () => {
    expect(recordAfter({alpha: 'h1'}, install, O.SUCCEEDED)).toEqual({alpha: 'h2'})
    expect(recordAfter({alpha: 'h1'}, install, O.FAILED)).toEqual({alpha: 'h1'})
    expect(recordAfter({alpha: 'h1'}, uninstall, O.TIMED_OUT)).toEqual({alpha: 'h1'})
    expect(recordAfter({alpha: 'h1'}, uninstall, O.SKIPPED)).toEqual({alpha: 'h1'})
    expect(recordAfter({alpha: 'h1'}, uninstall, O.SUCCEEDED)).toEqual({})
  })

  it('adds a pending entry for an uninstall that did not succeed when the record had none', () => {
    for (const outcome of [O.FAILED, O.TIMED_OUT, O.SKIPPED])
      expect(recordAfter({beta: 'b'}, uninstall, outcome)).toEqual({beta: 'b', alpha: ''})
    expect(recordAfter({}, uninstall, O.SKIPPED_OWNER)).toEqual({})
    expect(keepRecord('cli', recordAfter({}, uninstall, O.FAILED), false)).toBe(true)
  })

  it('a sync keeps the record while it has entries or Droid has a stale record; an uninstall never keeps it', () => {
    expect(keepRecord('settings', {}, false)).toBe(false)
    expect(keepRecord('settings', {}, true)).toBe(true)
    expect(keepRecord('cli', {alpha: 'h'}, false)).toBe(true)
    expect(keepRecord('uninstall', {alpha: 'h'}, true)).toBe(false)
  })
})
