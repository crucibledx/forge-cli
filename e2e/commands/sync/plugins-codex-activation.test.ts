/**
 * E2E tests for the Codex CLI activation (spec 0008 §6, BR-13, BR-14) with a fake `codex` on PATH and a sandbox
 * `CODEX_HOME`: sync, dry run, report, status, disabling Codex, leftovers and uninstall. Covers 0008-AC-14, AC-15,
 * AC-16, AC-17, AC-19, AC-20, AC-24 and AC-30. Every forge run checks that nothing under `CODEX_HOME` changed except
 * what the fake codex wrote (AC-15).
 */

import {existsSync} from 'node:fs'
import {readFile, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import {describe, expect, it} from 'bun:test'

import {writeConfig} from '@e2e/fixtures'
import {
  add,
  CLEANUP,
  CODEX_RECORD,
  CODEX_ROOT,
  codexConfig,
  flat,
  hookNote,
  MARKETPLACE_ADD,
  readJson,
  remove,
  setupCodexHome,
  writeCodexPlugin,
} from '@e2e/fixtures/codex-activation'
import {useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-codex-activation')
const count = (text: string, part: string) => text.split(part).length - 1
const INSTALL_NOTE = 'Codex forge installs it with the codex CLI after sync (CODEX_HOME: '
const INTERIM = 'Codex activation arrives in a later release'

/** A home whose user config delivers `alpha` and `hooked` (which has hooks) to Codex; `synced` runs the first sync. */
async function setup(synced = true) {
  const s = await setupCodexHome(getDir)
  const src = (name: string) => join(s.home, 'src', name)
  await writeCodexPlugin(src('alpha'), 'alpha')
  await writeCodexPlugin(src('hooked'), 'hooked', {hooks: true})
  await writeCodexPlugin(src('beta'), 'beta')
  const use = (names: string[], codex: boolean | null = true) => writeConfig(s.home, codexConfig(names.map(src), codex))
  await use(['alpha', 'hooked'])
  if (synced) expect((await s.sync()).exitCode).toBe(0)
  const has = (path: string) => existsSync(join(s.home, path))
  const edit = async (name: string, body: string) => {
    await writeCodexPlugin(src(name), name, {body, hooks: name === 'hooked'})
  }
  return {...s, src, use, has, edit}
}

describe.skipIf(process.platform === 'win32')('forge sync --global — Codex CLI activation (spec 0008 §6)', () => {
  it('0008-AC-14, AC-15, AC-24: adds, updates, removes and tears down through codex, and retries a failure', async () => {
    const {sync, use, edit, has, commands, calls, root, codexHome, home} = await setup(false)

    const first = await sync()
    expect(first.exitCode).toBe(0)
    expect(await commands()).toEqual([`${MARKETPLACE_ADD} ${root}`, add('alpha'), add('hooked')])
    expect(first.output).toContain('ran codex plugin add alpha@crucible-forge-user')
    expect(first.output).toContain('ran codex plugin add hooked@crucible-forge-user')
    expect(count(first.output, hookNote('hooked'))).toBe(1)
    expect(first.output).not.toContain(hookNote('alpha'))
    expect(count(first.output, INSTALL_NOTE)).toBe(2)
    expect(first.output).not.toContain(INTERIM)
    const lock = await readJson(join(home, '.crucible/forge/forge.lock'))
    const hashes = Object.fromEntries(lock.plugins.map((entry: any) => [entry.name, entry.outputs.codex])) // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(await readJson(join(home, CODEX_RECORD))).toEqual({
      version: 1,
      codex: join(home, 'bin', 'codex'),
      codexHome,
      plugins: hashes,
    })

    // Unchanged: no codex process at all, not even --version, and no hook note.
    const second = await sync()
    expect(second.exitCode).toBe(0)
    expect(await calls()).toBe(0)
    expect(second.output).not.toContain(hookNote('hooked'))
    expect(second.output).not.toContain('Codex activation (')

    // A content change without a version bump re-adds that plugin only.
    await edit('alpha', 'Hello again')
    await use(['alpha', 'hooked'])
    const changed = await sync()
    expect(await commands()).toEqual([add('alpha')])
    expect(changed.output).not.toContain(hookNote('hooked'))

    await use(['alpha', 'hooked', 'beta'])
    expect((await sync()).exitCode).toBe(0)
    expect(await commands()).toEqual([add('beta')])
    await use(['alpha', 'hooked'])
    expect((await sync()).exitCode).toBe(0)
    expect(await commands()).toEqual([remove('beta')])

    // A failing command keeps the sync at exit 0 with its warning; the next sync retries it.
    await edit('alpha', 'Hello a third time')
    const failed = await sync([], {FAKE_CODEX_FAIL: 'add'})
    expect(failed.exitCode).toBe(0)
    expect(flat(failed.output)).toContain(
      '`codex plugin add alpha@crucible-forge-user` failed (exit 1): Error: add refused. The next `forge sync --global` retries it.',
    )
    expect((await sync()).exitCode).toBe(0)
    expect(await commands()).toEqual([add('alpha')])

    // Removing the last plugin removes each install, then the marketplace; the root stays until a later sync.
    await use([])
    const last = await sync()
    expect(last.exitCode).toBe(0)
    expect(await commands()).toEqual([remove('alpha'), remove('hooked'), CLEANUP])
    expect((await readJson(join(home, CODEX_ROOT, '.agents/plugins/marketplace.json'))).plugins).toEqual([])
    expect(has(CODEX_RECORD)).toBe(false)
    expect((await sync()).exitCode).toBe(0)
    expect(await calls()).toBe(0)
    expect(has(CODEX_ROOT)).toBe(false)
  })

  it('0008-AC-16: the dry run lists the commands and the install note, runs no codex and changes no file', async () => {
    const {sync, calls, home} = await setup(false)
    const before = await snapshot(home)
    const plan = await sync(['--dry-run'])
    expect(plan.exitCode).toBe(0)
    const text = flat(plan.output)
    expect(text).toContain('Codex activation (CODEX_HOME: ')
    expect(text).toContain(', would run: codex plugin marketplace add ')
    expect(text).toContain(
      `${CODEX_ROOT} codex plugin add alpha@crucible-forge-user codex plugin add hooked@crucible-forge-user`,
    )
    expect(count(plan.output, INSTALL_NOTE)).toBe(2)
    expect(await calls()).toBe(0)
    // Only forge's machine-wide log, under a directory the log creates.
    const after = await snapshot(home)
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
      (path) => JSON.stringify(before[path]) !== JSON.stringify(after[path]),
    )
    expect(changed.filter((path) => path !== '.crucible/forge' && !path.startsWith('.crucible/forge/logs'))).toEqual([])
  })

  it('0008-AC-19: status shows installed and disabled; disabled is not drift, a missing Codex copy is', async () => {
    const {sync, forge, edit, use, commands, codexHome} = await setup()
    const status = await forge(['status'])
    expect(status.output).toContain('Codex: alpha@crucible-forge-user 1.0.0, installed')
    expect(status.output).toContain('Plugins match the lock')

    const configPath = join(codexHome, 'config.toml')
    const toml = await readFile(configPath, 'utf8')
    await writeFile(
      configPath,
      toml.replace(
        '[plugins."alpha@crucible-forge-user"]\nenabled = true',
        '[plugins."alpha@crucible-forge-user"]\nenabled = false',
      ),
    )
    const disabled = await forge(['status'])
    expect(disabled.output).toContain('Codex: alpha@crucible-forge-user 1.0.0, installed, disabled')
    expect(disabled.output).toContain('alpha is disabled in Codex; forge does not update it')
    expect(disabled.output).toContain('Plugins match the lock')

    // The report warns about a disabled plugin only once its hash differs from the record.
    const OUT_OF_DATE = 'alpha is disabled in Codex and out of date; enable it in Codex and run forge sync --global'
    const unchanged = await sync()
    expect(await commands()).toEqual([])
    expect(unchanged.output).not.toContain(OUT_OF_DATE)
    await edit('alpha', 'Hello again')
    await use(['alpha', 'hooked'])
    const stale = await sync()
    expect(stale.exitCode).toBe(0)
    expect(await commands()).toEqual([])
    expect(flat(stale.output)).toContain(OUT_OF_DATE)

    // Configured without a cache copy: drift, which the next sync repairs with one add.
    await rm(join(codexHome, 'plugins/cache/crucible-forge-user/hooked'), {recursive: true})
    const missing = await forge(['status'])
    expect(flat(missing.output)).toContain('Codex configures hooked@crucible-forge-user but has no installed copy in')
    expect(missing.output).not.toContain('Plugins match the lock')
    expect((await sync()).exitCode).toBe(0)
    expect(await commands()).toEqual([add('hooked')])
  })

  it('0008-AC-19: status and health report Codex state they cannot read as drift', async () => {
    const {forge, codexHome} = await setup()
    const configPath = join(codexHome, 'config.toml')
    await writeFile(configPath, '[plugins\n')
    // Output shows the sandbox home as <project>.
    const line = '/codex-home/config.toml could not be read for Codex plugin state (invalid TOML)'
    const status = await forge(['status'])
    expect(status.exitCode).toBe(0)
    expect(flat(status.output)).toContain(line)
    expect(status.output).not.toContain('Plugins match the lock')
    const health = await forge(['health'])
    expect(flat(health.output)).toContain(line)
  })

  it('0008-AC-20: disabling codex runs nothing and keeps the record and root; re-enabling with no plugin tears down', async () => {
    const {sync, use, has, calls, commands} = await setup()
    for (const codex of [false, null]) {
      await use(['alpha', 'hooked'], codex)
      expect((await sync()).exitCode).toBe(0)
      expect(await calls()).toBe(0)
      expect(has(CODEX_RECORD)).toBe(true)
      expect(has(join(CODEX_ROOT, 'alpha/1.0.0'))).toBe(true)
    }
    await use([])
    expect((await sync()).exitCode).toBe(0)
    expect(await commands()).toEqual([remove('alpha'), remove('hooked'), CLEANUP])
  })

  it.each(['the record', 'the marketplace entry'])(
    '0008-AC-30: with no plugins, lock, cache or root, %s alone still runs the teardown',
    async (leftover) => {
      const {sync, use, home, commands, config} = await setup()
      await use([])
      for (const path of ['.crucible/forge/plugins', '.crucible/forge/forge.lock', CODEX_ROOT])
        await rm(join(home, path), {recursive: true, force: true})
      if (leftover !== 'the record') await rm(join(home, CODEX_RECORD))
      const result = await sync()
      expect(result.exitCode).toBe(0)
      expect(await commands()).toEqual([remove('alpha'), remove('hooked'), CLEANUP])
      const left = await config()
      expect(left.marketplaces).toBeUndefined()
      expect(left.plugins).toBeUndefined()
    },
  )
})

describe.skipIf(process.platform === 'win32')('forge uninstall --global — Codex teardown (spec 0008 §6)', () => {
  it('0008-AC-17 U1: removes every install, then the marketplace, then the root and the record', async () => {
    const {forge, commands, has} = await setup()
    const result = await forge(['uninstall', '--yes'])
    expect(result.exitCode).toBe(0)
    expect(await commands()).toEqual([remove('alpha'), remove('hooked'), CLEANUP])
    expect(result.output).toContain('Codex teardown:')
    expect(has(CODEX_ROOT)).toBe(false)
    expect(has(CODEX_RECORD)).toBe(false)
    expect(flat(result.output)).not.toContain('run them by hand')
  })

  it('0008-AC-17: a failing remove skips the cleanup and prints each command left to run by hand', async () => {
    const {forge, commands, has} = await setup()
    const result = await forge(['uninstall', '--yes'], {FAKE_CODEX_FAIL: 'remove'})
    expect(result.exitCode).toBe(0)
    expect(await commands()).toEqual([remove('alpha'), remove('hooked')])
    expect(flat(result.output)).toContain(
      'No later sync retries these codex commands; run them by hand if you still want them: ' +
        `codex ${remove('alpha')} codex ${remove('hooked')} codex ${CLEANUP}`,
    )
    expect(has(CODEX_ROOT)).toBe(false)
    expect(has(CODEX_RECORD)).toBe(false)
  })
})
