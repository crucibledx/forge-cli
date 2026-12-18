/**
 * E2E tests for the opt-in Droid CLI activation (spec 0003 §5, BR-12) with a fake `droid` on PATH: the config key,
 * the Droid-only root, steps 1 to 3 for rows C1, C2 and C4, failures, the dry run and the duplicate-marketplace
 * warning. Covers 0003-AC-27, 0003-AC-28, 0003-AC-29, 0003-AC-30, 0003-AC-32, 0003-AC-33 and 0003-AC-34.
 */

import {existsSync} from 'node:fs'
import {chmod, mkdir, readdir, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {delimiter, join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {writeConfig, writeSourceTree} from '@e2e/fixtures'
import {pluginManifest} from '@e2e/fixtures/plugin-packages'
import {runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-plugin-activation')
const FAKE_DROID = join(import.meta.dir, '../../fixtures/fake-droid.ts')
const ROOT = '.crucible/forge/marketplaces/crucible-forge-user'
const RECORD = '.crucible/forge/marketplaces/activation.json'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
const flat = (text: string) => text.replace(/\s+/g, ' ')

const config = (activation: string | null, plugins: string[], harnesses = ['droid']) =>
  [
    'version: "1"',
    'harnesses:',
    ...harnesses.map(
      (id) =>
        `  - id: ${id}\n    enabled: true${id === 'droid' && activation ? `\n    plugin_activation: ${activation}` : ''}`,
    ),
    'sources: []',
    plugins.length ? 'plugins:' : '',
    ...plugins.map(
      (path) => `  - name: ${path.split('/').pop()}\n    source: {type: local, path: ${JSON.stringify(path)}}`,
    ),
  ].join('\n') + '\n'

const writePlugin = (dir: string, name: string, body = 'Hello') =>
  writeSourceTree(dir, {
    'plugin.json': pluginManifest(name, '1.0.0'),
    skills: {[name]: {'SKILL.md': `---\nname: ${name}\ndescription: Say ${name}.\n---\n\n${body}\n`}},
  })

/**
 * A home with a `bin/` holding the fake droid, and `nodroid/` holding only what the framework's cleanup probe needs
 * (`ps`). `run` syncs with only those on PATH, so a droid installed on the machine never answers.
 */
async function setup() {
  const home = getDir()
  const bin = join(home, 'bin')
  const bare = join(home, 'nodroid')
  await mkdir(bin, {recursive: true})
  await mkdir(bare, {recursive: true})
  await writeFile(join(bin, 'droid'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_DROID}" "$@"\n`)
  await chmod(join(bin, 'droid'), 0o755)
  const ps = Bun.which('ps')
  if (ps === null) throw new Error('ps is not on the test PATH; the framework cleanup probe needs it')
  for (const dir of [bin, bare]) await symlink(ps, join(dir, 'ps'))
  const log = join(home, 'droid.log')
  const calls = async () =>
    existsSync(log)
      ? (await readFile(log, 'utf8'))
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line) as {args: string[]; stdin: string})
      : []
  const commands = async () => (await calls()).map(({args}) => args.join(' ')).filter((line) => line !== '--version')
  const run = async (args: string[] = [], env: Record<string, string> = {}, droid = true) => {
    await rm(log, {force: true})
    return runCommand(home, '--global', ['sync', ...args], {
      HOME: home,
      PATH: droid ? [bin, bare].join(delimiter) : bare,
      FAKE_DROID_LOG: log,
      ...env,
    })
  }
  return {home, bin, run, calls, commands, real: await realpath(home)}
}

describe.skipIf(process.platform === 'win32')('forge sync --global — Droid CLI activation (spec 0003 §5)', () => {
  it('0003-AC-27: runs no harness CLI with settings, the key absent, or in a project sync', async () => {
    const {home, run, calls} = await setup()
    const plugin = join(home, 'src', 'hello')
    await writePlugin(plugin, 'hello')
    // Droid records an install from crucible-forge-user through the settings-declared marketplace at the cache root.
    await mkdir(join(home, '.factory/plugins/installed_plugins'), {recursive: true})
    await writeFile(
      join(home, '.factory/plugins/installed_plugins/hello.json'),
      JSON.stringify({pluginId: 'hello@crucible-forge-user', entry: {scope: 'user'}}),
    )
    for (const activation of ['settings', null]) {
      await writeConfig(home, config(activation, [plugin]))
      expect((await run()).exitCode).toBe(0)
      expect(await calls()).toEqual([])
    }
    expect(existsSync(join(home, ROOT))).toBe(false)

    // A project sync never runs droid, whatever the user config says.
    await writeConfig(home, config('cli', [plugin]))
    const project = join(home, 'project')
    await writeConfig(
      project,
      config(null, []).replace(
        'sources: []',
        `sources:\n  - name: s\n    type: local\n    path: ${JSON.stringify(join(home, 'src'))}`,
      ),
    )
    const result = await runCommand(project, 'sync', [], {
      HOME: home,
      PATH: [join(home, 'bin'), join(home, 'nodroid')].join(delimiter),
      FAKE_DROID_LOG: join(home, 'droid.log'),
    })
    expect(result.exitCode).toBe(0)
    expect(await calls()).toEqual([])
  })

  it('0003-AC-28, AC-29, AC-30: writes the Droid-only root, then adds, installs, updates and uninstalls (C1, C2, C4)', async () => {
    const {home, run, calls, commands, real} = await setup()
    const hello = join(home, 'src', 'hello')
    await writePlugin(hello, 'hello')
    await writeConfig(home, config('cli', [hello], ['droid', 'claude-code']))

    // An injected apply failure rolls the root back with the rest and runs no droid command.
    const failed = await run([], {FORGE_TEST_FAIL_COMMIT: '.crucible/sync-state.json'})
    expect(failed.exitCode).toBe(1)
    expect(existsSync(join(home, ROOT))).toBe(false)
    expect(await calls()).toEqual([])

    // C1: no marketplace record.
    const first = await run()
    expect(first.exitCode).toBe(0)
    const root = join(real, ROOT)
    expect(await commands()).toEqual([
      `plugin marketplace add ${root}`,
      'plugin install hello@crucible-forge-user --scope user',
    ])
    expect((await calls()).every(({stdin}) => stdin === 'closed')).toBe(true)
    expect(await readJson(join(home, ROOT, '.factory-plugin/marketplace.json'))).toEqual({
      name: 'crucible-forge-user',
      owner: {name: 'Crucible Forge'},
      plugins: [{name: 'hello', version: '1.0.0', source: './hello/1.0.0'}],
    })
    const cacheTree = join(home, '.crucible/forge/plugins/hello/1.0.0/droid')
    for (const file of await readdir(cacheTree, {recursive: true, withFileTypes: true}))
      if (file.isFile()) {
        const rel = join(file.parentPath, file.name).slice(cacheTree.length + 1)
        expect(await readFile(join(home, ROOT, 'hello/1.0.0', rel))).toEqual(await readFile(join(cacheTree, rel)))
      }
    const lock = await readJson(join(home, '.crucible/forge/forge.lock'))
    const settings = await readJson(join(home, '.factory/settings.json'))
    expect(settings.extraKnownMarketplaces['crucible-forge-user']).toEqual({source: {source: 'local', path: root}})
    expect(settings.enabledPlugins).toEqual({'hello@crucible-forge-user': true})
    // Claude Code's keys and both cache catalogs are as in settings mode.
    const claude = await readJson(join(home, '.claude/settings.json'))
    expect(claude.extraKnownMarketplaces['crucible-forge-user'].source.path).toBe(join(real, '.crucible/forge/plugins'))
    expect((await readJson(join(home, '.crucible/forge/plugins/.factory-plugin/marketplace.json'))).plugins).toEqual([
      {name: 'hello', version: '1.0.0', source: './hello/1.0.0/droid'},
    ])
    const record = await readJson(join(home, RECORD))
    expect(record).toEqual({
      version: 1,
      droid: join(home, 'bin', 'droid'),
      plugins: {hello: lock.plugins[0].outputs.droid},
    })
    expect(first.output).toContain('Droid forge installs it with the droid CLI after sync')
    expect(first.output).toContain('ran droid plugin install hello@crucible-forge-user --scope user')
    expect(first.output).toContain('Droid has installed it')

    // C2 with an up-to-date record: nothing to run. Droid reformatted settings.json, which is not drift (AC-34).
    const second = await run()
    expect(second.exitCode).toBe(0)
    expect(await calls()).toEqual([])
    expect(second.output).not.toContain('drift')

    // C2 with a changed plugin: update. With the record gone, update every installed plugin.
    await writePlugin(hello, 'hello', 'Hello again')
    await writeConfig(home, config('cli', [hello], ['droid', 'claude-code']))
    expect((await run()).exitCode).toBe(0)
    expect(await commands()).toEqual(['plugin update hello@crucible-forge-user --scope user'])
    await rm(join(home, RECORD))
    expect((await run()).exitCode).toBe(0)
    expect(await commands()).toEqual(['plugin update hello@crucible-forge-user --scope user'])

    // C4: the last plugin for Droid goes while Droid records no marketplace at the root (a record there is C3). Its
    // keys go in the transaction, then uninstall; root and record go.
    await rm(join(home, '.factory/plugins/known_marketplaces'), {recursive: true})
    await writeConfig(home, config('cli', [], ['droid', 'claude-code']))
    expect((await run()).exitCode).toBe(0)
    expect(await commands()).toEqual(['plugin uninstall hello@crucible-forge-user --scope user'])
    expect(existsSync(join(home, ROOT))).toBe(false)
    expect(existsSync(join(home, RECORD))).toBe(false)
    expect((await readJson(join(home, '.factory/settings.json'))).enabledPlugins).toBeUndefined()
  })

  for (const [mode, env] of [
    ['fails', {FAKE_DROID_FAIL: 'uninstall'}],
    ['times out', {FAKE_DROID_SLEEP: 'uninstall', FORGE_TEST_DROID_TIMEOUT_MS: '1500'}],
  ] as const)
    it(`0003-AC-31, AC-32: when the last plugin's uninstall ${mode} (C4), a sync with nothing else to do retries it`, async () => {
      const {home, run, commands} = await setup()
      const hello = join(home, 'src', 'hello')
      await writePlugin(hello, 'hello')
      await writeConfig(home, config('cli', [hello]))
      expect((await run()).exitCode).toBe(0)
      await rm(join(home, '.factory/plugins/known_marketplaces'), {recursive: true})
      // No sources and no plugins: the lock, the cache and the root go in this sync.
      await writeConfig(home, config('cli', []))
      expect((await run([], env)).exitCode).toBe(0)
      expect(await commands()).toEqual(['plugin uninstall hello@crucible-forge-user --scope user'])
      expect(existsSync(join(home, ROOT))).toBe(false)
      expect((await readJson(join(home, RECORD))).plugins).toEqual({hello: expect.any(String)})

      const retry = await run()
      expect(retry.exitCode).toBe(0)
      expect(await commands()).toEqual(['plugin uninstall hello@crucible-forge-user --scope user'])
      expect(existsSync(join(home, RECORD))).toBe(false)
      // Nothing is left to retry, so a config with nothing to deliver is invalid again.
      expect((await run()).exitCode).toBe(1)
      expect(await commands()).toEqual([])
    })

  it('0003-AC-29: removes and re-adds a marketplace Droid records at another path; a failed add skips install', async () => {
    const {home, run, commands, real} = await setup()
    const hello = join(home, 'src', 'hello')
    await writePlugin(hello, 'hello')
    await writeConfig(home, config('cli', [hello]))
    await mkdir(join(home, '.factory/plugins/known_marketplaces'), {recursive: true})
    const elsewhere = join(home, 'elsewhere', 'crucible-forge-user')
    const stale = {name: 'crucible-forge-user', entry: {source: {source: 'local', path: elsewhere}}}
    await writeFile(
      join(home, '.factory/plugins/known_marketplaces/crucible-forge-user-0000.json'),
      JSON.stringify(stale),
    )
    // A failing remove skips add and install but not the rest; the next sync retries.
    const blocked = await run([], {FAKE_DROID_FAIL: 'remove'})
    expect(blocked.exitCode).toBe(0)
    expect(await commands()).toEqual(['plugin marketplace remove crucible-forge-user'])
    expect(flat(blocked.output)).toContain(
      '`droid plugin marketplace remove crucible-forge-user` failed (exit 1): Error: remove refused.',
    )
    expect(flat(blocked.output)).toContain('Not run, left for the next `forge sync --global`')
    expect((await run()).exitCode).toBe(0)
    expect(await commands()).toEqual([
      'plugin marketplace remove crucible-forge-user',
      `plugin marketplace add ${join(real, ROOT)}`,
      'plugin install hello@crucible-forge-user --scope user',
    ])
  })

  it('0003-AC-32: a missing, old or failing droid and a timeout warn, keep the commit, exit 0, and the next sync retries', async () => {
    const {home, run, commands} = await setup()
    const hello = join(home, 'src', 'hello')
    await writePlugin(hello, 'hello')
    await writeConfig(home, config('cli', [hello]))

    const missing = await run([], {}, false)
    expect(missing.exitCode).toBe(0)
    expect(flat(missing.output)).toContain('Droid CLI activation skipped: no droid on PATH.')
    expect(existsSync(join(home, ROOT, '.factory-plugin/marketplace.json'))).toBe(true)
    expect(flat(missing.output)).toContain('Run `forge sync --global` again to retry the activation.')

    const old = await run([], {FAKE_DROID_VERSION: '1.26.9'})
    expect(old.exitCode).toBe(0)
    expect(flat(old.output)).toContain('found droid 1.26.9, needs 1.27.0 or later')
    expect(await commands()).toEqual([])

    // A failing or hanging version probe reports itself, not an old droid.
    const probeFailed = await run([], {FAKE_DROID_FAIL: 'version'})
    expect(probeFailed.exitCode).toBe(0)
    expect(flat(probeFailed.output)).toContain(
      'Droid CLI activation skipped: `droid --version` failed (exit 1): Error: version refused.',
    )
    expect(flat(probeFailed.output)).not.toContain('needs 1.27.0')
    const probeHung = await run([], {FAKE_DROID_SLEEP: 'version', FORGE_TEST_DROID_TIMEOUT_MS: '1500'})
    expect(probeHung.exitCode).toBe(0)
    expect(flat(probeHung.output)).toContain('Droid CLI activation skipped: `droid --version` timed out after 1.5s.')
    expect(await commands()).toEqual([])

    const timedOut = await run([], {FAKE_DROID_SLEEP: 'add', FORGE_TEST_DROID_TIMEOUT_MS: '1500'})
    expect(timedOut.exitCode).toBe(0)
    expect(flat(timedOut.output)).toContain('timed out after 1.5s')
    expect(flat(timedOut.output)).toContain('`droid plugin install hello@crucible-forge-user --scope user`')

    const failing = await run([], {FAKE_DROID_FAIL: 'install'})
    expect(failing.exitCode).toBe(0)
    expect(flat(failing.output)).toContain(
      '`droid plugin install hello@crucible-forge-user --scope user` failed (exit 1): Error: install refused.',
    )
    // An empty record with no stale marketplace record is deleted; Droid's registry still drives the retry.
    expect(existsSync(join(home, RECORD))).toBe(false)

    // The retry installs; with droid off PATH afterwards, the record's droid runs the update.
    expect((await run()).exitCode).toBe(0)
    expect(await commands()).toEqual(['plugin install hello@crucible-forge-user --scope user'])
    await writePlugin(hello, 'hello', 'Changed')
    expect((await run([], {}, false)).exitCode).toBe(0)
    expect(await commands()).toEqual(['plugin update hello@crucible-forge-user --scope user'])
  })

  it('0003-AC-33: the dry run lists the commands and runs none; a duplicate marketplace warns in both modes', async () => {
    const {home, run, calls, real} = await setup()
    const hello = join(home, 'src', 'hello')
    await writePlugin(hello, 'hello')
    await writeConfig(home, config('cli', [hello]))
    await mkdir(join(home, '.factory/plugins/known_marketplaces'), {recursive: true})
    const duplicate = {name: 'plugins', entry: {source: {source: 'local', path: join(home, '.crucible/forge/plugins')}}}
    await writeFile(join(home, '.factory/plugins/known_marketplaces/plugins-0000.json'), JSON.stringify(duplicate))

    // The framework masks the home in output as <project>; the commands print resolved paths.
    const unmask = (text: string) => text.replaceAll('<project>', home)
    const dry = await run(['--dry-run'])
    dry.output = unmask(dry.output)
    expect(dry.exitCode).toBe(0)
    expect(await calls()).toEqual([])
    expect(dry.output).toContain('Droid CLI activation (plugin_activation: cli), would run:')
    expect(dry.output).toContain(`droid plugin marketplace add ${join(real, ROOT)}`)
    expect(dry.output).toContain('droid plugin install hello@crucible-forge-user --scope user')
    expect(dry.output).toContain('Droid forge installs it with the droid CLI after sync')
    const warning = `Droid also records forge's marketplace as "plugins" (${join(real, '.crucible/forge/plugins')})`
    expect(flat(dry.output)).toContain(warning)
    expect(flat(dry.output)).toContain('Remove it with `droid plugin marketplace remove plugins`')
    expect(existsSync(join(home, ROOT))).toBe(false)

    await writeConfig(home, config('settings', [hello]))
    const settings = await run()
    expect(flat(unmask(settings.output))).toContain(warning)
    expect(await calls()).toEqual([])
  })
})
