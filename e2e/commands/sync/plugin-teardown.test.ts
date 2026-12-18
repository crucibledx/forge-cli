/**
 * E2E tests for leaving the Droid CLI activation behind (spec 0003 §5): the teardown after a switch to `settings`, the
 * marketplace cleanup and the key restore (state table rows C3 and S1 to S3), with a fake `droid` on PATH. Covers
 * 0003-AC-28 (mode switch and last-plugin removal), 0003-AC-31, 0003-AC-36 and 0003-AC-37.
 */

import {existsSync} from 'node:fs'
import {rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {writeConfig} from '@e2e/fixtures'
import type {PluginEntry} from '@e2e/fixtures/droid-activation'
import {
  config,
  flat,
  KNOWN_MARKETPLACES,
  readJson,
  RECORD,
  ROOT,
  SETTINGS,
  setupDroidHome,
  writePlugin,
} from '@e2e/fixtures/droid-activation'
import {useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-plugin-teardown')
const ID = 'hello@crucible-forge-user'
const UNINSTALL = `plugin uninstall ${ID} --scope user`
const CLEANUP = 'plugin marketplace remove crucible-forge-user'
const STATE = '.crucible/sync-state.json'

/** A home where a `cli` sync already installed `hello` through the Droid-only root (row C1). */
async function activated() {
  const setup = await setupDroidHome(getDir)
  const hello = join(setup.home, 'src', 'hello')
  await writePlugin(hello, 'hello')
  const sync = async (
    activation: string,
    plugins: PluginEntry[],
    env: Record<string, string> = {},
    args: string[] = [],
  ) => {
    await writeConfig(setup.home, config(activation, plugins))
    return setup.run(args, env)
  }
  expect((await sync('cli', [hello])).exitCode).toBe(0)
  expect(await setup.commands()).toEqual([
    `plugin marketplace add ${join(setup.real, ROOT)}`,
    `plugin install ${ID} --scope user`,
  ])
  const cacheKey = {source: {source: 'local', path: join(setup.real, '.crucible/forge/plugins')}}
  const has = (path: string) => existsSync(join(setup.home, path))
  return {...setup, hello, sync, cacheKey, has}
}

describe.skipIf(process.platform === 'win32')(
  'forge sync --global — leaving the Droid CLI activation (spec 0003 §5)',
  () => {
    it('0003-AC-28, AC-36, AC-37 C3: removing the last plugin in cli mode uninstalls, cleans up, and the key restore removes the root and key', async () => {
      const {sync, run, commands, settings, has, home, hello} = await activated()
      const result = await sync('cli', [])
      expect(result.exitCode).toBe(0)
      expect(await commands()).toEqual([UNINSTALL, CLEANUP])
      expect(has(ROOT)).toBe(false)
      expect(has(RECORD)).toBe(false)
      expect(has(join(KNOWN_MARKETPLACES, 'crucible-forge-user-0000.json'))).toBe(false)
      const after = await settings()
      expect(after.extraKnownMarketplaces?.['crucible-forge-user']).toBeUndefined()
      expect(after.enabledPlugins?.[ID]).toBeUndefined()
      expect((await readJson(join(home, STATE))).files[SETTINGS]).toBeUndefined()
      // C3 → C4, and C4 runs no command once Droid records nothing more of forge's. The plugin stays for Claude Code
      // only, since a config with nothing to deliver and nothing left behind is not a valid sync.
      await writeConfig(home, config('cli', [{path: hello, harnesses: ['claude-code']}], ['droid', 'claude-code']))
      expect((await run()).exitCode).toBe(0)
      expect(await commands()).toEqual([])
    })

    it('0003-AC-31, AC-36, AC-37 S1: switching to settings uninstalls, cleans up, writes the plugin key back, and Droid installs from the cache root', async () => {
      const {sync, commands, settings, has, droid, hello, cacheKey} = await activated()
      expect((await sync('settings', [hello])).exitCode).toBe(0)
      expect(await commands()).toEqual([UNINSTALL, CLEANUP])
      const after = await settings()
      expect(after.enabledPlugins).toEqual({[ID]: true})
      expect(after.extraKnownMarketplaces['crucible-forge-user']).toEqual(cacheKey)
      expect(has(ROOT)).toBe(false)
      expect(has(RECORD)).toBe(false)
      // Droid now lists forge's marketplace at the cache root and installs from it.
      expect(droid('plugin', 'marketplace', 'list').stdout).toContain(`crucible-forge-user ${cacheKey.source.path}`)
      expect(droid('plugin', 'install', ID, '--scope', 'user').exitCode).toBe(0)
      // S1 → S3: the install Droid made from the settings-declared marketplace is not forge's to remove.
      expect((await sync('settings', [hello])).exitCode).toBe(0)
      expect(await commands()).toEqual([])
    })

    it('0003-AC-36: switching to settings while removing the last plugin cleans up; a later settings plugin lists and installs', async () => {
      const {sync, commands, settings, has, droid, hello, cacheKey} = await activated()
      expect((await sync('settings', [])).exitCode).toBe(0)
      expect(await commands()).toEqual([UNINSTALL, CLEANUP])
      expect((await settings()).extraKnownMarketplaces?.['crucible-forge-user']).toBeUndefined()
      expect(has(ROOT)).toBe(false)
      expect((await sync('settings', [hello])).exitCode).toBe(0)
      expect(await commands()).toEqual([])
      expect(droid('plugin', 'marketplace', 'list').stdout).toContain(`crucible-forge-user ${cacheKey.source.path}`)
      expect(droid('plugin', 'install', ID, '--scope', 'user').exitCode).toBe(0)
    })

    for (const [mode, env] of [
      ['failing', {FAKE_DROID_FAIL: 'remove'}],
      ['timed-out', {FAKE_DROID_SLEEP: 'remove', FORGE_TEST_DROID_TIMEOUT_MS: '1500'}],
    ] as const)
      it(`0003-AC-36: a ${mode} marketplace remove after a successful uninstall keeps the root, key, record and Droid record, restores the plugin key in the same run, and the next sync converges`, async () => {
        const {sync, commands, settings, has, hello, cacheKey} = await activated()
        const result = await sync('settings', [hello], env)
        expect(result.exitCode).toBe(0)
        // The uninstall deleted the plugin key; the key restore must write it back in this run.
        expect(await commands()).toEqual([UNINSTALL, CLEANUP])
        expect(flat(result.output)).toContain(`\`droid ${CLEANUP}\``)
        expect(has(join(ROOT, '.factory-plugin/marketplace.json'))).toBe(true)
        expect(has(RECORD)).toBe(true)
        expect(has(join(KNOWN_MARKETPLACES, 'crucible-forge-user-0000.json'))).toBe(true)
        const after = await settings()
        expect(after.extraKnownMarketplaces['crucible-forge-user']).toEqual(cacheKey)
        expect(after.enabledPlugins).toEqual({[ID]: true})
        // The retry runs without plugins: the cleanup still runs, then the key goes with the root.
        expect((await sync('settings', [])).exitCode).toBe(0)
        expect(await commands()).toEqual([CLEANUP])
        expect(has(ROOT)).toBe(false)
        expect(has(RECORD)).toBe(false)
        expect((await settings()).extraKnownMarketplaces?.['crucible-forge-user']).toBeUndefined()
      })

    it('0003-AC-36: with the record deleted and the key removed by hand, a settings sync re-adds the key and runs the cleanup', async () => {
      const {sync, commands, settings, has, home} = await activated()
      await rm(join(home, RECORD))
      const edited = await settings()
      delete edited.extraKnownMarketplaces['crucible-forge-user']
      await writeFile(join(home, SETTINGS), JSON.stringify(edited, null, 2))
      expect((await sync('settings', [])).exitCode).toBe(0)
      expect(await commands()).toEqual([UNINSTALL, CLEANUP])
      expect(has(join(KNOWN_MARKETPLACES, 'crucible-forge-user-0000.json'))).toBe(false)
      expect(has(ROOT)).toBe(false)
      expect((await settings()).extraKnownMarketplaces?.['crucible-forge-user']).toBeUndefined()
    })

    it('0003-AC-36: a failing key restore warns, and the next sync transaction writes the same state without a command', async () => {
      const {sync, commands, settings, has, hello} = await activated()
      const failed = await sync('settings', [hello], {FORGE_TEST_FAIL_KEY_RESTORE: '1'})
      expect(failed.exitCode).toBe(0)
      expect(flat(failed.output)).toContain("Could not restore forge's keys in ~/.factory/settings.json")
      expect((await settings()).enabledPlugins?.[ID]).toBeUndefined()
      expect((await sync('settings', [hello])).exitCode).toBe(0)
      expect(await commands()).toEqual([])
      expect((await settings()).enabledPlugins).toEqual({[ID]: true})
      expect(has(ROOT)).toBe(false)
    })

    it('0003-AC-36: with the record unreadable, a failing uninstall holds the cleanup back and the next sync retries both', async () => {
      const {sync, commands, has, home} = await activated()
      await writeFile(join(home, RECORD), '{not json')
      const failed = await sync('settings', [], {FAKE_DROID_FAIL: 'uninstall'})
      expect(failed.exitCode).toBe(0)
      expect(flat(failed.output)).toContain('is unreadable; forge reads it as empty')
      expect(await commands()).toEqual([UNINSTALL])
      expect(has(join(ROOT, '.factory-plugin/marketplace.json'))).toBe(true)
      expect((await sync('settings', [])).exitCode).toBe(0)
      expect(await commands()).toEqual([UNINSTALL, CLEANUP])
      expect(has(ROOT)).toBe(false)
      expect(has(RECORD)).toBe(false)
    })

    it('0003-AC-31, AC-36: an uninstall skipped by the ownership check drops its entry and does not hold the cleanup back', async () => {
      const {sync, commands, settings, has, home} = await activated()
      // Droid also records ghost from crucible-forge-user, and the user disabled its key, which forge never owned.
      await writeFile(
        join(home, '.factory/plugins/installed_plugins/ghost--crucible-forge-user.json'),
        JSON.stringify({pluginId: 'ghost@crucible-forge-user', entry: {scope: 'user'}}),
      )
      const record = await readJson(join(home, RECORD))
      await writeFile(join(home, RECORD), JSON.stringify({...record, plugins: {...record.plugins, ghost: 'sha256:x'}}))
      const edited = await settings()
      edited.enabledPlugins['ghost@crucible-forge-user'] = false
      await writeFile(join(home, SETTINGS), JSON.stringify(edited, null, 2))
      const result = await sync('cli', [])
      expect(result.exitCode).toBe(0)
      expect(await commands()).toEqual([UNINSTALL, CLEANUP])
      expect(flat(result.output)).toContain(
        'Skipped `droid plugin uninstall ghost@crucible-forge-user --scope user`: enabledPlugins["ghost@crucible-forge-user"]',
      )
      expect(has(RECORD)).toBe(false)
      expect((await settings()).enabledPlugins['ghost@crucible-forge-user']).toBe(false)
    })

    it('0003-AC-31, AC-37 S2: a failing uninstall keeps its entry; the next settings sync runs only it and restores its key', async () => {
      const {sync, commands, settings, has, home, hello} = await activated()
      // Droid no longer records the marketplace at the root, so nothing is stale: row S2.
      await rm(join(home, KNOWN_MARKETPLACES), {recursive: true})
      expect((await sync('settings', [hello], {FAKE_DROID_FAIL: 'uninstall'})).exitCode).toBe(0)
      expect(await commands()).toEqual([UNINSTALL])
      expect(Object.keys((await readJson(join(home, RECORD))).plugins)).toEqual(['hello'])
      expect(has(ROOT)).toBe(false)
      expect((await sync('settings', [hello])).exitCode).toBe(0)
      expect(await commands()).toEqual([UNINSTALL])
      expect((await settings()).enabledPlugins).toEqual({[ID]: true})
      expect(has(RECORD)).toBe(false)
      // S2 → S3.
      expect((await sync('settings', [hello])).exitCode).toBe(0)
      expect(await commands()).toEqual([])
    })

    it("0003-AC-31: Droid leaving the plugin's harnesses uninstalls it and cleans up", async () => {
      const {run, commands, settings, has, home, hello} = await activated()
      await writeConfig(home, config('cli', [{path: hello, harnesses: ['claude-code']}], ['droid', 'claude-code']))
      expect((await run()).exitCode).toBe(0)
      expect(await commands()).toEqual([UNINSTALL, CLEANUP])
      expect(has(ROOT)).toBe(false)
      expect((await settings()).enabledPlugins?.[ID]).toBeUndefined()
    })

    it('0003-AC-31: disabling Droid runs nothing and keeps the record and the root', async () => {
      const {commands, has, home, run} = await activated()
      await writeConfig(
        home,
        'version: "1"\nharnesses:\n  - id: droid\n    enabled: false\n    plugin_activation: settings\n  - id: claude-code\n    enabled: true\nsources: []\n',
      )
      expect((await run()).exitCode).toBe(0)
      expect(await commands()).toEqual([])
      expect(has(RECORD)).toBe(true)
      expect(has(join(ROOT, '.factory-plugin/marketplace.json'))).toBe(true)
    })

    it('0003-AC-36: the dry run lists the teardown and says the marketplace key and the root stay', async () => {
      const {sync, calls, has} = await activated()
      const dry = await sync('settings', [], {}, ['--dry-run'])
      expect(dry.exitCode).toBe(0)
      expect(await calls()).toEqual([])
      expect(dry.output).toContain('Droid CLI teardown (left by an earlier plugin_activation: cli), would run:')
      expect(dry.output).toContain(`droid ${UNINSTALL}`)
      expect(dry.output).toContain(`droid ${CLEANUP}`)
      expect(flat(dry.output)).toContain('so the marketplace key and that directory stay until')
      expect(has(join(ROOT, '.factory-plugin/marketplace.json'))).toBe(true)
    })
  },
)
