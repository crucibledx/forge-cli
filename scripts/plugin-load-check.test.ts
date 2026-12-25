import {mkdirSync, mkdtempSync, renameSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {
  catalogDropped,
  claudeInitAgents,
  claudeInitPlugins,
  claudeTrust,
  codexMarketplaceAdd,
  CRUCIBLE_LOOP_IF_RULES,
  crucibleLoopHookChecks,
  disposeSandbox,
  droidListed,
  droidListShows,
  fixtureRules,
  FIXTURES,
  installedCopyChecks,
  layoutChecks,
  type LoadCheckReport,
  type LoadCheckRun,
  lockedVersion,
  type RunDependencies,
  runLoadChecks,
  runName,
  selectJobs,
  selectRuns,
  SEQUENCE_BUDGET_MS,
  sessionChecks,
  settingsChecks,
  settingsOf,
} from './plugin-load-check'
import {pluginLoadCheckJobs} from './validation-lanes'

const MARKETPLACE = 'crucible-forge-user'

/** A forge-shaped cache root holding one emitted cover-all tree for the harness, and the settings that point at it. */
function delivery(harness: 'claude-code' | 'droid') {
  const root = mkdtempSync(join(tmpdir(), 'load-check-layout-'))
  const tree = join(root, 'cover-all', '1.0.0', harness)
  mkdirSync(join(tree, '.claude-plugin'), {recursive: true})
  writeFileSync(join(tree, '.claude-plugin', 'plugin.json'), JSON.stringify({name: 'cover-all', version: '1.0.0'}))
  const catalogDir = join(root, harness === 'droid' ? '.factory-plugin' : '.claude-plugin')
  mkdirSync(catalogDir, {recursive: true})
  const catalog = {
    name: MARKETPLACE,
    plugins: [{name: 'cover-all', version: '1.0.0', source: `./cover-all/1.0.0/${harness}`}],
  }
  writeFileSync(join(catalogDir, 'marketplace.json'), JSON.stringify(catalog))
  const settings = {
    extraKnownMarketplaces: {
      [MARKETPLACE]: {source: {source: harness === 'droid' ? 'local' : 'directory', path: root}},
    },
    enabledPlugins: {[`cover-all@${MARKETPLACE}`]: true},
  }
  return {root, tree, catalogDir, catalog, settings}
}

const failing = (checks: {check: string; ok: boolean}[]) => checks.filter((item) => !item.ok).map((item) => item.check)

describe('plugin load check (spec 0004)', () => {
  it('0004-AC-1 runs one job per harness and scope, selectable from the CI matrix env', () => {
    const coverAll = pluginLoadCheckJobs.filter((job) => !('fixture' in job))
    expect(coverAll).toHaveLength(4)
    expect(selectJobs({})).toEqual(coverAll)
    expect(selectJobs({LOAD_CHECK_FIXTURE: ''})).toEqual(coverAll)
    expect(selectJobs({LOAD_CHECK_FIXTURE: 'broken-manifest-path'})).toEqual(coverAll)
    expect(selectJobs({LOAD_CHECK_FIXTURE: 'crucible-loop', LOAD_CHECK_HARNESS: 'droid'})).toEqual([
      {harness: 'droid', scope: 'project', fixture: 'crucible-loop'},
    ])
    expect(() => selectJobs({LOAD_CHECK_FIXTURE: 'crucible-loop', LOAD_CHECK_SCOPE: 'user'})).toThrow(
      'No load-check job',
    )
    expect(selectJobs({LOAD_CHECK_FIXTURE: 'cli-activation'})).toEqual([
      {harness: 'droid', scope: 'user', fixture: 'cli-activation'},
    ])
    expect(selectJobs({LOAD_CHECK_HARNESS: 'droid', LOAD_CHECK_SCOPE: 'project'})).toEqual([
      {harness: 'droid', scope: 'project'},
    ])
    expect(() => selectJobs({LOAD_CHECK_HARNESS: 'cursor'})).toThrow('No load-check job')
  })

  for (const harness of ['claude-code', 'droid'] as const)
    it(`0004-AC-4,7 fallback layout walk accepts a valid ${harness} delivery and rejects a wrong manifest path`, async () => {
      const {tree, settings} = delivery(harness)
      expect(failing(settingsChecks(settings, harness, MARKETPLACE, true))).toEqual([])
      expect(failing(await layoutChecks(settings, harness, MARKETPLACE, '1.0.0'))).toEqual([])
      expect(failing(await layoutChecks(settings, harness, MARKETPLACE, '2.0.0'))).toHaveLength(1)

      renameSync(join(tree, '.claude-plugin', 'plugin.json'), join(tree, 'plugin.json'))
      expect(failing(await layoutChecks(settings, harness, MARKETPLACE, '1.0.0'))).toEqual([
        `layout: ${join(tree, '.claude-plugin', 'plugin.json')} names cover-all 1.0.0`,
      ])
    })

  it('0004-AC-4 fallback fails closed on wrong settings, a foreign catalog or a misdirected entry', async () => {
    const {root, catalogDir, catalog, settings} = delivery('droid')
    // A Claude Code directory source is not the Droid local source forge writes.
    expect(failing(settingsChecks(settings, 'claude-code', MARKETPLACE, true))).toHaveLength(1)
    expect(failing(settingsChecks({}, 'droid', MARKETPLACE, true))).toHaveLength(2)
    expect(failing(await layoutChecks({}, 'droid', MARKETPLACE, '1.0.0'))).toHaveLength(1)
    // Droid reads .factory-plugin/; a Claude Code catalog alone is not a Droid delivery.
    expect(failing(await layoutChecks(settings, 'claude-code', MARKETPLACE, '1.0.0'))).toHaveLength(1)

    writeFileSync(join(catalogDir, 'marketplace.json'), JSON.stringify({...catalog, name: 'other'}))
    expect(failing(await layoutChecks(settings, 'droid', MARKETPLACE, '1.0.0'))).toEqual([
      `layout: catalog is named ${MARKETPLACE}`,
    ])
    const misdirected = {...catalog, plugins: [{...catalog.plugins[0], source: './cover-all/1.0.0/claude-code'}]}
    writeFileSync(join(catalogDir, 'marketplace.json'), JSON.stringify(misdirected))
    expect(failing(await layoutChecks(settings, 'droid', MARKETPLACE, '1.0.0'))).toHaveLength(1)
    expect((await catalogDropped(root, 'droid')).ok).toBe(false)
    writeFileSync(join(catalogDir, 'marketplace.json'), JSON.stringify({...catalog, plugins: []}))
    expect((await catalogDropped(root, 'droid')).ok).toBe(true)
    // A corrupt catalog is not a dropped entry.
    writeFileSync(join(catalogDir, 'marketplace.json'), '{"name":')
    expect((await catalogDropped(root, 'droid')).ok).toBe(false)
  })

  it('0004-AC-6 a missing settings file counts as removed, a corrupt one fails', () => {
    expect(settingsOf({state: 'missing'}, 'settings.json')).toEqual({settings: {}})
    expect(settingsOf({state: 'ok', value: {a: 1}}, 'settings.json')).toEqual({settings: {a: 1}})
    expect(settingsOf({state: 'invalid', error: 'SyntaxError'}, 'settings.json').problem).toEqual({
      check: 'settings.json is readable JSON',
      ok: false,
      detail: 'SyntaxError',
    })
  })

  it('0004-AC-6 removal requires the settings keys to be gone', () => {
    const {settings} = delivery('claude-code')
    expect(failing(settingsChecks(settings, 'claude-code', MARKETPLACE, false))).toHaveLength(2)
    expect(failing(settingsChecks({model: 'sonnet'}, 'claude-code', MARKETPLACE, false))).toEqual([])
  })

  it('0004-AC-4 reads the plugins a Claude Code session loaded and the Droid plugin list', () => {
    const init = {
      type: 'system',
      subtype: 'init',
      plugins: [{name: 'cover-all', source: 'cover-all@m', version: '1.0.0'}],
    }
    expect(claudeInitPlugins([{type: 'result'}, init])).toEqual([{source: 'cover-all@m', version: '1.0.0'}])
    expect(claudeInitPlugins([{type: 'result'}])).toBeUndefined()

    const list =
      'Installed plugins (project):\n\n  cover-all@m\n    Version: 1.0.0\n    Status: Enabled\n\n  other@m\n    Status: Disabled\n'
    expect(droidListShows(list, 'cover-all@m', '1.0.0')).toBe(true)
    expect(droidListShows(list, 'cover-all@m', '1.1.0')).toBe(false)
    expect(droidListShows(list.replace('Enabled', 'Disabled'), 'cover-all@m', '1.0.0')).toBe(false)
    expect(droidListShows('No plugins installed in project scope.', 'cover-all@m', '1.0.0')).toBe(false)
    // Whole fields only: a longer id or a version that merely contains the locked one does not match.
    expect(droidListShows(list.replace('1.0.0', '11.0.0'), 'cover-all@m', '1.0.0')).toBe(false)
    expect(droidListShows(list.replace('cover-all@m', 'cover-all@m-2'), 'cover-all@m', '1.0.0')).toBe(false)
    expect(droidListShows('cover-all@m (v1.0.0) Enabled', 'cover-all@m', '1.0.0')).toBe(true)
    // Without a version (a CLI install carries Droid's own version id), the id and Enabled still count as whole fields.
    expect(droidListShows(list.replace('1.0.0', 'a1b2c3d'), 'cover-all@m')).toBe(true)
    expect(droidListShows(list.replace('Enabled', 'Disabled'), 'cover-all@m')).toBe(false)
    expect(droidListShows(list.replace('cover-all@m', 'cover-all@m-2'), 'cover-all@m')).toBe(false)

    const ran = {code: 0, timedOut: false, stdout: list, stderr: ''}
    expect(droidListed(ran, 'cover-all@m', '1.0.0')).toBe(true)
    expect(droidListed({...ran, code: 1}, 'cover-all@m', '1.0.0')).toBe(false)
    expect(droidListed({...ran, error: 'Cleanup failed'}, 'cover-all@m', '1.0.0')).toBe(false)
  })

  it('0004-AC-2,4 a Claude session counts only when it ran to completion, even with valid output', () => {
    const events = [
      {type: 'assistant', message: {model: '<synthetic>'}},
      {type: 'result', total_cost_usd: 0, duration_api_ms: 0, modelUsage: {}},
    ]
    // The credential-less run exits 1 by design.
    const ran = {code: 1, timedOut: false, stdout: '', stderr: ''}
    expect(failing(sessionChecks('session', ran, events))).toEqual([])
    expect(failing(sessionChecks('session', {...ran, error: 'Cleanup failed: EPERM'}, events))).toEqual([
      'session ran to completion',
    ])
    expect(failing(sessionChecks('session', {...ran, code: null, timedOut: true}, events))).toEqual([
      'session ran to completion',
    ])
    expect(failing(sessionChecks('session', ran, events.slice(0, 1)))).toEqual(['session made no model call'])
  })

  it('0004-AC-6 takes the expected rule text from the fixture, without frontmatter', async () => {
    expect(await fixtureRules()).toEqual({
      api: 'Validate every request body with a schema.',
      style: 'Write comments that explain why, not what.',
    })
  })
  it('0006-AC-14 checks the crucible-loop hook each harness receives, the session agents and the emitted version', () => {
    const copies = CRUCIBLE_LOOP_IF_RULES.map((rule) => ({type: 'command', if: rule, command: 'x'}))
    const group = (extra: object) => ({hooks: {PreToolUse: [{hooks: copies, ...extra}]}})
    const ifCheck = `h runs the handler once per pattern, with if ${CRUCIBLE_LOOP_IF_RULES.join(', ')}`
    expect(failing(crucibleLoopHookChecks(group({matcher: 'Bash'}), 'claude-code', 'h'))).toEqual([])
    expect(failing(crucibleLoopHookChecks(group({matcher: 'Execute'}), 'claude-code', 'h'))).toEqual([
      'h has the PreToolUse matcher Bash',
    ])
    expect(failing(crucibleLoopHookChecks(group({matcher: 'Bash', commandRegex: 'x'}), 'claude-code', 'h'))).toEqual([
      'h has no commandRegex',
    ])
    for (const hooks of [copies.slice(0, 2), [...copies].reverse(), copies.map(({if: _, ...handler}) => handler)])
      expect(failing(crucibleLoopHookChecks(group({matcher: 'Bash', hooks}), 'claude-code', 'h'))).toEqual([ifCheck])
    expect(failing(crucibleLoopHookChecks(group({matcher: 'Execute', commandRegex: 'x'}), 'droid', 'h'))).toEqual([])
    expect(failing(crucibleLoopHookChecks({PreToolUse: []}, 'claude-code', 'h'))).toEqual(['h is a wrapped hooks file'])
    const bare = {PreToolUse: [{hooks: [], matcher: 'Execute', commandRegex: 'x'}]}
    expect(failing(crucibleLoopHookChecks(bare, 'droid', 'h'))).toEqual([])
    expect(failing(crucibleLoopHookChecks('nope', 'droid', 'h'))).toEqual(['h is a wrapped hooks file'])

    const init = {type: 'system', subtype: 'init', plugins: [], agents: ['Explore', 'p:b', 'p:a', 'other:c']}
    expect(claudeInitAgents([init], 'p')).toEqual(['a', 'b'])
    expect(claudeInitAgents([{type: 'result'}], 'p')).toEqual([])
    expect(FIXTURES['crucible-loop'].agents).toHaveLength(5)

    const lock = {plugins: [{name: 'p', version: '0.1.0', emitted: {'claude-code': '0.1.0-c-1234abcd'}}]}
    expect(lockedVersion(lock, 'p', 'claude-code')).toBe('0.1.0-c-1234abcd')
    expect(lockedVersion(lock, 'p', 'droid')).toBe('0.1.0')
    expect(lockedVersion(lock, 'q', 'droid')).toBeUndefined()
  })

  it('0007-AC-12 selects the native-codex jobs and compares Claude Code installed copies with the emitted files', async () => {
    expect(selectJobs({LOAD_CHECK_FIXTURE: 'native-codex'})).toEqual([
      {harness: 'claude-code', scope: 'project', fixture: 'native-codex'},
      {harness: 'droid', scope: 'project', fixture: 'native-codex'},
    ])
    const root = mkdtempSync(join(tmpdir(), 'load-check-copies-'))
    const tree = join(root, 'tree')
    mkdirSync(join(tree, 'hooks'), {recursive: true})
    writeFileSync(join(tree, '.mcp.json'), '{"mcpServers": {}}\n')
    writeFileSync(join(tree, 'hooks', 'hooks.json'), '{"hooks": {}}\n')
    const files = FIXTURES['native-codex'].installedCopies!
    const cache = join(root, 'cache')
    const named = (checks: {check: string; ok: boolean; detail?: string}[]) => checks.map((c) => [c.ok, c.detail])
    expect(named(await installedCopyChecks(tree, cache, 'native-codex', files))).toEqual([
      [true, 'no installed copy: loaded in place'],
      [true, 'no installed copy: loaded in place'],
    ])
    const copy = join(cache, 'm', 'native-codex', '1.2.0')
    mkdirSync(join(copy, 'hooks'), {recursive: true})
    writeFileSync(join(copy, '.mcp.json'), '{"mcpServers": {}}\n')
    writeFileSync(join(copy, 'hooks', 'hooks.json'), '{"hooks": {"Stop": []}}\n')
    // Another plugin's copy is not compared.
    mkdirSync(join(cache, 'm', 'other'), {recursive: true})
    writeFileSync(join(cache, 'm', 'other', '.mcp.json'), '{}')
    expect(named(await installedCopyChecks(tree, cache, 'native-codex', files))).toEqual([
      [true, 'missing: none; differing: none'],
      [false, 'missing: none; differing: m/native-codex/1.2.0/hooks/hooks.json'],
    ])
    // A copy without one of the files fails that file's check instead of reading as loaded in place.
    const partial = join(cache, 'n', 'native-codex', '1.3.0')
    mkdirSync(partial, {recursive: true})
    writeFileSync(join(partial, '.mcp.json'), '{"mcpServers": {}}\n')
    writeFileSync(join(copy, 'hooks', 'hooks.json'), '{"hooks": {}}\n')
    expect(named(await installedCopyChecks(tree, cache, 'native-codex', files))).toEqual([
      [true, 'missing: none; differing: none'],
      [false, 'missing: n/native-codex/1.3.0/hooks/hooks.json; differing: none'],
    ])
  })
})

describe('plugin load check on Windows paths (spec 0008 §8)', () => {
  it('trusts the project under the forward-slash key Claude Code looks up on Windows', () => {
    expect(claudeTrust('C:\\Users\\runner\\project', 'win32')).toEqual({
      projects: {
        'C:\\Users\\runner\\project': {hasTrustDialogAccepted: true},
        'C:/Users/runner/project': {hasTrustDialogAccepted: true},
      },
    })
    expect(claudeTrust('/home/runner/project', 'linux')).toEqual({
      projects: {'/home/runner/project': {hasTrustDialogAccepted: true}},
    })
  })

  it('expects the marketplace add line quoted the way forge prints a Windows path', () => {
    const root = "C:\\Users\\o'neil\\.crucible\\forge\\marketplaces\\codex"
    expect(codexMarketplaceAdd(root, 'win32')).toBe(
      "codex plugin marketplace add 'C:\\Users\\o''neil\\.crucible\\forge\\marketplaces\\codex'",
    )
    expect(codexMarketplaceAdd('/home/u/.crucible/forge/marketplaces/codex', 'linux')).toBe(
      'codex plugin marketplace add /home/u/.crucible/forge/marketplaces/codex',
    )
  })
})

describe('plugin load check sequence on macOS (spec 0008 §8)', () => {
  const report = (run: LoadCheckRun, ok: boolean) => ({
    job: run.job,
    mode: 'harness (test)',
    checks: [{check: 'loaded', ok}],
    transcript: ok ? [] : [{label: 'session', text: 'no plugin'}],
  })
  const deps = (check: RunDependencies['check'], now: () => number = () => 0) => {
    const log: string[] = []
    const summary: string[] = []
    return {
      log,
      summary,
      deps: {
        check,
        now,
        annotate: true,
        log: (line) => log.push(line),
        summary: (md) => summary.push(md),
      } satisfies RunDependencies,
    }
  }

  it('0008-AC-32 LOAD_CHECK_FIXTURE=all selects every job with its own fixture, and nothing else does', () => {
    const runs = selectRuns({LOAD_CHECK_FIXTURE: 'all'})
    expect(runs.map(({job}) => job)).toEqual([...pluginLoadCheckJobs])
    expect(runs.map(runName)).toEqual([
      'claude-code, user scope',
      'claude-code, project scope',
      'droid, user scope',
      'droid, project scope',
      'claude-code, project scope, crucible-loop',
      'droid, project scope, crucible-loop',
      'claude-code, project scope, native-codex',
      'droid, project scope, native-codex',
      'droid, user scope, cli-activation',
      'codex, user scope, codex-target',
    ])
    expect(() => selectRuns({LOAD_CHECK_FIXTURE: 'all', LOAD_CHECK_HARNESS: 'droid'})).toThrow(
      'set no harness or scope',
    )
    expect(() => selectRuns({LOAD_CHECK_FIXTURE: 'every'})).toThrow('Unknown LOAD_CHECK_FIXTURE=every')
    expect(selectRuns({LOAD_CHECK_FIXTURE: 'cli-activation'})).toEqual([
      {job: {harness: 'droid', scope: 'user', fixture: 'cli-activation'}, fixture: 'cli-activation'},
    ])
  })

  it('0008-AC-32 runs every job after a failure, reports each by name and fails if any failed', async () => {
    const runs = selectRuns({LOAD_CHECK_FIXTURE: 'all'})
    const ran: string[] = []
    const {
      log,
      summary,
      deps: run,
    } = deps(async (item) => {
      ran.push(runName(item))
      if (item.job.harness === 'codex') throw new Error('sandbox setup failed')
      return report(item, runName(item) !== 'droid, user scope')
    })
    expect(await runLoadChecks(runs, run)).toBe(false)
    expect(ran).toEqual(runs.map(runName))
    for (const name of runs.map(runName)) {
      const failed = name === 'droid, user scope' || name.startsWith('codex')
      expect(log).toContain(
        `${failed ? 'FAIL' : 'PASS'} ${name} (mode: ${failed && name.startsWith('codex') ? 'not reached' : 'harness (test)'})`,
      )
      expect(summary.some((line) => line.startsWith(`| ${name} | ${failed ? 'FAIL' : 'PASS'} |`))).toBe(true)
    }
    expect(log).toContain('plugin load check: 8 of 10 jobs passed')
    expect(log.filter((line) => line.startsWith('::error'))).toEqual([
      '::error title=plugin-load-check (droid, user scope)::droid, user scope failed; see its FAIL line in the log',
      '::error title=plugin-load-check (codex, user scope, codex-target)::codex, user scope, codex-target failed; see its FAIL line in the log',
    ])
    const passing = deps(async (item) => report(item, true))
    expect(await runLoadChecks(runs, passing.deps)).toBe(true)
    expect(passing.log.filter((line) => line.startsWith('::error'))).toEqual([])
  })

  it('0008-AC-32 starts no job after the sequence budget, and reports the rest as failed by name', async () => {
    const runs = selectRuns({LOAD_CHECK_FIXTURE: 'all'}).slice(0, 3)
    let clock = 0
    const deadlines: number[] = []
    const {
      log,
      summary,
      deps: run,
    } = deps(
      async (item, deadline) => {
        deadlines.push(deadline)
        clock += SEQUENCE_BUDGET_MS
        return report(item, true)
      },
      () => clock,
    )
    expect(await runLoadChecks(runs, run)).toBe(false)
    expect(deadlines).toEqual([SEQUENCE_BUDGET_MS])
    expect(log).toContain('FAIL claude-code, project scope (not started: the 8-minute sequence budget ran out)')
    expect(log).toContain('FAIL droid, user scope (not started: the 8-minute sequence budget ran out)')
    expect(summary.filter((line) => line.includes('not started'))).toHaveLength(2)
  })
  it('escapes a pipe in a mode so the job summary table keeps its columns', async () => {
    const [run] = selectRuns({})
    const {summary, deps: d} = deps(async (item) => ({...report(item, true), mode: 'fallback (a | b)'}))
    expect(await runLoadChecks([run], d)).toBe(true)
    expect(summary.at(-1)).toBe('| claude-code, user scope | PASS | fallback (a \\| b) | 0 |\n')
  })
  it('reports a failed sandbox cleanup as a warning with the path, never as a failed load check', async () => {
    const [run] = selectRuns({})
    const root = 'C:\\Temp\\forge-load-check-uSE7yZ'
    const busy = Object.assign(new Error(`EBUSY: resource busy or locked, rm '${root}'`), {code: 'EBUSY'})
    const passing: LoadCheckReport = report(run, true)
    disposeSandbox(passing, {
      root,
      dispose: () => {
        throw busy
      },
    })
    expect(passing.checks).toEqual([{check: 'loaded', ok: true}])
    expect(passing.cleanup).toBe(`${root}: Error: EBUSY: resource busy or locked, rm '${root}'`)
    const {log, deps: d} = deps(async () => passing)
    expect(await runLoadChecks([run], d)).toBe(true)
    expect(log).toContain('PASS claude-code, user scope (mode: harness (test))')
    expect(log).toContain(`WARN claude-code, user scope: sandbox cleanup failed: ${passing.cleanup}`)
    expect(log).toContain(
      `::warning title=plugin-load-check (claude-code, user scope)::sandbox cleanup failed: ${passing.cleanup}`,
    )
    expect(log.filter((line) => line.startsWith('::error'))).toEqual([])

    const failing = {...report(run, false), cleanup: passing.cleanup}
    const failed = deps(async () => failing)
    expect(await runLoadChecks([run], failed.deps)).toBe(false)
    expect(failed.log).toContain(`WARN claude-code, user scope: sandbox cleanup failed: ${passing.cleanup}`)

    const clean: LoadCheckReport = report(run, true)
    disposeSandbox(clean, {root, dispose: () => {}})
    expect(clean).not.toHaveProperty('cleanup')
  })
})
