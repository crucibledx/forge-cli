/**
 * E2E tests for `forge uninstall --global` after the Droid CLI activation (spec 0003 §5, state table rows U1 and U2),
 * with a fake `droid` on PATH. Covers the uninstall cases of 0003-AC-31 and 0003-AC-36, and 0003-AC-37 rows U1, U2.
 */

import {existsSync} from 'node:fs'
import {readFile, rm, writeFile} from 'node:fs/promises'
import {delimiter, join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {STATE_PATH} from '@domain/config/paths'
import {writeConfig} from '@e2e/fixtures'
import {
  config,
  flat,
  KNOWN_MARKETPLACES,
  RECORD,
  ROOT,
  SETTINGS,
  setupDroidHome,
  writePlugin,
} from '@e2e/fixtures/droid-activation'
import {runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-uninstall-activation')
const ID = 'hello@crucible-forge-user'
const UNINSTALL = `plugin uninstall ${ID} --scope user`
const CLEANUP = 'plugin marketplace remove crucible-forge-user'
const DROID_RECORD = join(KNOWN_MARKETPLACES, 'crucible-forge-user-0000.json')

/** A home where a sync in `activation` mode delivered `hello` to Droid. */
async function synced(activation: string) {
  const setup = await setupDroidHome(getDir)
  const hello = join(setup.home, 'src', 'hello')
  await writePlugin(hello, 'hello')
  await writeConfig(setup.home, config(activation, [hello]))
  expect((await setup.run()).exitCode).toBe(0)
  const cacheKey = {source: {source: 'local', path: join(setup.real, '.crucible/forge/plugins')}}
  const has = (path: string) => existsSync(join(setup.home, path))
  const uninstall = (env: Record<string, string> = {}, droid = true) => setup.forge(['uninstall', '--yes'], env, droid)
  return {...setup, cacheKey, has, uninstall}
}

describe.skipIf(process.platform === 'win32')('forge uninstall --global — Droid CLI activation (spec 0003 §5)', () => {
  it('0003-AC-31, AC-36, AC-37 U1: uninstalls every install, removes the marketplace, then the root, the key and the record', async () => {
    const {uninstall, commands, settings, has} = await synced('cli')
    const result = await uninstall()
    expect(result.exitCode).toBe(0)
    expect(await commands()).toEqual([UNINSTALL, CLEANUP])
    expect(has(ROOT)).toBe(false)
    expect(has(RECORD)).toBe(false)
    expect(has(DROID_RECORD)).toBe(false)
    const after = await settings()
    expect(after.extraKnownMarketplaces?.['crucible-forge-user']).toBeUndefined()
    expect(after.enabledPlugins?.[ID]).toBeUndefined()
    expect(flat(result.output)).not.toContain('run them by hand')
  })

  it('0003-AC-36 U1: a failing marketplace remove keeps the root and the key at the cache root and prints the remove command and the root', async () => {
    const {uninstall, commands, settings, has, cacheKey, droid} = await synced('cli')
    const result = await uninstall({FAKE_DROID_FAIL: 'remove'})
    expect(result.exitCode).toBe(0)
    expect(await commands()).toEqual([UNINSTALL, CLEANUP])
    const output = flat(result.output)
    expect(output).toContain(`\`droid ${CLEANUP}\` failed (exit 1): Error: remove refused`)
    expect(output).toContain(`run them by hand if you still want them: droid ${CLEANUP} `)
    expect(output).toContain(`Kept <project>/${ROOT} and extraKnownMarketplaces["crucible-forge-user"]`)
    expect(output).toContain(`then delete <project>/${ROOT}.`)
    expect(has(ROOT)).toBe(true)
    expect(has(RECORD)).toBe(false)
    expect(has('.crucible/forge.config.yaml')).toBe(false)
    const after = await settings()
    expect(after.extraKnownMarketplaces?.['crucible-forge-user']).toEqual(cacheKey)
    expect(after.enabledPlugins?.[ID]).toBeUndefined()
    // The printed command works: the key it needs is still there.
    expect(droid('plugin', 'marketplace', 'remove', 'crucible-forge-user').exitCode).toBe(0)
    expect(has(DROID_RECORD)).toBe(false)
  })

  it('0003-AC-36 U1: with settings, a stale Droid record and no activation record, uninstall runs the cleanup and prints it when it fails', async () => {
    const {home, uninstall, commands, settings, has, cacheKey} = await synced('cli')
    await rm(join(home, RECORD))
    await writeConfig(home, config('settings', [join(home, 'src', 'hello')]))
    const result = await uninstall({FAKE_DROID_FAIL: 'remove'})
    expect(result.exitCode).toBe(0)
    expect(await commands()).toEqual([UNINSTALL, CLEANUP])
    const output = flat(result.output)
    expect(output).toContain(`run them by hand if you still want them: droid ${CLEANUP} `)
    expect(output).toContain(`then delete <project>/${ROOT}.`)
    expect(has(ROOT)).toBe(true)
    expect((await settings()).extraKnownMarketplaces?.['crucible-forge-user']).toEqual(cacheKey)
  })

  it('0003-AC-31, AC-37 U2: with Droid recording the marketplace elsewhere only the uninstall runs, the root goes, and a failure is printed', async () => {
    const {home, uninstall, commands, has, real} = await synced('cli')
    const elsewhere = join(real, '.crucible/forge/plugins')
    await writeFile(
      join(home, DROID_RECORD),
      JSON.stringify({name: 'crucible-forge-user', entry: {source: {source: 'local', path: elsewhere}}}),
    )
    const result = await uninstall({FAKE_DROID_FAIL: 'uninstall'})
    expect(result.exitCode).toBe(0)
    expect(await commands()).toEqual([UNINSTALL])
    const output = flat(result.output)
    expect(output).toContain(`run them by hand if you still want them: droid ${UNINSTALL}`)
    expect(output).not.toContain(CLEANUP)
    expect(has(ROOT)).toBe(false)
    expect(has(RECORD)).toBe(false)
  })

  it('0003-AC-31, AC-36: a plugin key set to false skips its uninstall with a warning, keeps its bytes, and does not hold the cleanup back', async () => {
    const {home, uninstall, commands, settings, has} = await synced('cli')
    const before = await settings()
    before.enabledPlugins[ID] = false
    await writeFile(join(home, SETTINGS), JSON.stringify(before, null, 2) + '\n')
    const result = await uninstall()
    expect(result.exitCode).toBe(0)
    expect(await commands()).toEqual([CLEANUP])
    const output = flat(result.output)
    expect(output).toContain(`Skipped \`droid ${UNINSTALL}\`: enabledPlugins["${ID}"]`)
    expect(output).toContain(`droid ${UNINSTALL} (blocked: enabledPlugins["${ID}"]`)
    const after = await settings()
    expect(after.enabledPlugins).toEqual({[ID]: false})
    expect(after.extraKnownMarketplaces?.['crucible-forge-user']).toBeUndefined()
    expect(has(ROOT)).toBe(false)
  })

  it('0003-AC-31: with no droid on PATH or in the record, prints every command to run by hand and keeps the root and the key', async () => {
    const {uninstall, calls, settings, has, cacheKey, bin} = await synced('cli')
    // The record names the droid the sync used, and forge falls back to it: take that one away too.
    await rm(join(bin, 'droid'))
    const result = await uninstall({}, false)
    expect(result.exitCode).toBe(0)
    expect(await calls()).toEqual([])
    const output = flat(result.output)
    expect(output).toContain('no droid on PATH')
    expect(output).toContain(`run them by hand if you still want them: droid ${UNINSTALL} droid ${CLEANUP}`)
    expect(has(ROOT)).toBe(true)
    expect((await settings()).extraKnownMarketplaces?.['crucible-forge-user']).toEqual(cacheKey)
  })

  it('0003-AC-31: a droid that cannot be started prints every command to run by hand and keeps the root and the key', async () => {
    const {uninstall, calls, settings, has, cacheKey, bin} = await synced('cli')
    // An executable on PATH whose interpreter is missing passes the lookup, but spawning it throws.
    await writeFile(join(bin, 'droid'), '#!/nonexistent/forge-test-interpreter\n', {mode: 0o755})
    const result = await uninstall()
    expect(result.exitCode).toBe(0)
    expect(await calls()).toEqual([])
    const output = flat(result.output)
    expect(output).toContain('The Droid CLI teardown stopped')
    expect(output).toContain(`run them by hand if you still want them: droid ${UNINSTALL} droid ${CLEANUP}`)
    expect(has(ROOT)).toBe(true)
    expect((await settings()).extraKnownMarketplaces?.['crucible-forge-user']).toEqual(cacheKey)
  })

  it('0003-AC-27: with settings, no record and no stale marketplace record, uninstall runs no droid command', async () => {
    const {uninstall, calls, settings} = await synced('settings')
    const result = await uninstall()
    expect(result.exitCode).toBe(0)
    expect(await calls()).toEqual([])
    expect(flat(result.output)).not.toContain('Droid CLI teardown')
    expect((await settings()).extraKnownMarketplaces).toBeUndefined()
  })

  it('0003-AC-31: a settings sync that left a pending uninstall in the record still gets it run by uninstall', async () => {
    const {home, uninstall, commands, run, has} = await synced('cli')
    // Switching to settings with the uninstall failing keeps the record entry (row S1 with a failed uninstall).
    await writeConfig(home, config('settings', [join(home, 'src', 'hello')]))
    expect((await run([], {FAKE_DROID_FAIL: 'uninstall'})).exitCode).toBe(0)
    expect(has(RECORD)).toBe(true)
    const result = await uninstall()
    expect(result.exitCode).toBe(0)
    expect(await commands()).toEqual([UNINSTALL, CLEANUP])
    expect(has(ROOT)).toBe(false)
    expect(has(RECORD)).toBe(false)
  })

  it('0003-AC-31: refuses a malformed Droid settings file before any change, even with no sync state', async () => {
    const setup = await synced('cli')
    const {home, uninstall, commands, has} = setup
    await writeConfig(home, config('cli', [join(home, 'src', 'hello')]) + 'sync:\n  schedule: "0 9 * * 1"\n')
    // The sandbox PATH carries the offline scheduler backend, so this install and the uninstall below are real for it.
    const sandbox = {HOME: home}
    expect((await runCommand(home, '--global', ['scheduler', 'install'], sandbox)).exitCode).toBe(0)
    await rm(join(home, STATE_PATH))
    const malformed = '{"enabledPlugins": '
    await writeFile(join(home, SETTINGS), malformed)

    const result = await uninstall({PATH: [setup.bin, process.env.PATH ?? ''].join(delimiter)})
    expect(result.exitCode).toBe(1)
    expect(flat(result.output)).toContain(SETTINGS)
    expect(await commands()).toEqual([])
    expect((await runCommand(home, '--global', ['scheduler', 'status'], sandbox)).output).toContain(
      'Scheduler: installed',
    )
    expect(await readFile(join(home, SETTINGS), 'utf8')).toBe(malformed)
    expect(has(ROOT)).toBe(true)
    expect(has(RECORD)).toBe(true)
  })
})
