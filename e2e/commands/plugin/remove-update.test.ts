/**
 * E2E tests for `forge plugin remove` and `forge plugin update` (spec 0003 §7) in a project: agent mode, the
 * confirmation and its cancel, removal of every cached version, `update` relocking a moved `ref` to its new SHA, and
 * the `GeneratedPlugin` refusal (spec 0005 §5). Covers the `remove` and `update` clauses of 0003-AC-19.
 */

import {existsSync} from 'node:fs'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {writeConfig, writeSourceTree} from '@e2e/fixtures'
import {HELLO_PLUGIN_V1, HELLO_PLUGIN_V2, pluginManifest} from '@e2e/fixtures/plugin-packages'
import {
  bareRepoCommit,
  configFilePath,
  createBareRepo,
  N,
  runCommand,
  runPluginSession,
  runSync,
  setBareRepoRef,
  TIMEOUT_MS,
  useTmpDir,
} from '@e2e/framework'

const getDir = useTmpDir('forge-plugin-remove-update')
const LOCK = '.crucible/forge.lock'
const CONFIG =
  '# team config, keep this comment\nversion: "1"\nharnesses:\n  - id: droid\n    enabled: true\nsources: []\n'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (output: string): any => JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))
const plugin = (dir: string, args: string[]) => runCommand(dir, 'plugin', args)

async function setup() {
  const dir = getDir()
  await writeConfig(dir, CONFIG)
  await writeSourceTree(join(dir, 'plugins', 'hello'), {
    'plugin.json': pluginManifest('hello', '1.0.0'),
    skills: {hello: {'SKILL.md': '---\nname: hello\ndescription: Say hello.\n---\n\nHello\n'}},
  })
  expect((await plugin(dir, ['add', 'hello', '--source', 'local:plugins/hello', '--yes'])).exitCode).toBe(0)
  const config = () => readFile(configFilePath(dir), 'utf8')
  return {dir, config, has: (path: string) => existsSync(join(dir, path))}
}

describe('forge plugin remove (spec 0003 §7)', () => {
  it(
    '0003-AC-19: --yes --json removes the entry, its keys and every cached version; a second remove fails',
    async () => {
      const {dir, config, has} = await setup()
      // An older version left in the cache goes too.
      await mkdir(join(dir, '.crucible/plugins/hello/0.9.0'), {recursive: true})
      await writeFile(join(dir, '.crucible/plugins/hello/0.9.0/plugin.json'), pluginManifest('hello', '0.9.0'))
      const result = await plugin(dir, ['remove', 'hello', '--yes', '--json'])
      expect(result.exitCode).toBe(0)
      const out = json(result.output)
      expect(out).toMatchObject({command: 'plugin remove', plugin: 'hello', applied: true, lock: null, error: null})
      expect(out.changes).toContainEqual({
        path: '.factory/settings.local.json',
        setting: expect.stringMatching(/^enabledPlugins\["hello@crucible-forge-[0-9a-f]+"\]$/),
        status: 'remove',
      })
      const text = await config()
      expect(text).toContain('# team config, keep this comment')
      expect(text).toContain('plugins: []')
      expect(has('.crucible/plugins/hello')).toBe(false)
      expect(!has(LOCK) || (await readJson(join(dir, LOCK))).plugins.length === 0).toBe(true)
      expect((await readJson(join(dir, '.factory/settings.local.json'))).enabledPlugins).toBeUndefined()

      const again = await plugin(dir, ['remove', 'hello', '--yes', '--json'])
      expect(again.exitCode).toBe(1)
      expect(json(again.output).error.message).toBe(
        'Plugin "hello" is not in .crucible/forge.config.yaml (PluginNotFound)',
      )
    },
    TIMEOUT_MS,
  )

  it.skipIf(process.platform === 'win32')(
    '0003-AC-19: answering no, or no terminal without --yes, exits non-zero and writes nothing',
    async () => {
      const {dir, config, has} = await setup()
      const before = await config()
      const cancelled = await runPluginSession(dir, ['remove', 'hello'], (cli) =>
        cli.waitForText('Remove hello from .crucible/forge.config.yaml and apply this plan?').pressKey(N).pressEnter(),
      )
      expect(cancelled.exitCode).toBe(1)
      expect(cancelled.output).toContain('Cancelled; nothing was written')
      const refused = await plugin(dir, ['remove', 'hello'])
      expect(refused.exitCode).toBe(1)
      expect(refused.output).toContain('forge plugin remove asks before it writes, and cannot ask here')
      expect(await config()).toBe(before)
      expect(has('.crucible/plugins/hello/1.0.0')).toBe(true)
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: removes a hand-written entry that never installed, and one whose first sync failed',
    async () => {
      for (const path of ['plugins/hello', 'plugins/missing']) {
        const dir = getDir()
        await writeConfig(dir, `${CONFIG}plugins:\n  - name: hello\n    source: {type: local, path: ${path}}\n`)
        await writeSourceTree(join(dir, 'plugins', 'hello'), {
          'plugin.json': pluginManifest('hello', '1.0.0'),
          skills: {hello: {'SKILL.md': '---\nname: hello\ndescription: Say hello.\n---\n\nHello\n'}},
        })
        if (path === 'plugins/missing') expect((await runSync(dir)).exitCode).toBe(1)
        expect(existsSync(join(dir, LOCK))).toBe(false)
        const result = await plugin(dir, ['remove', 'hello', '--yes', '--json'])
        expect(json(result.output)).toMatchObject({command: 'plugin remove', applied: true, error: null})
        expect(result.exitCode).toBe(0)
        const text = await readFile(configFilePath(dir), 'utf8')
        expect(text).toContain('# team config, keep this comment')
        expect(text).not.toContain('name: hello')
      }
    },
    TIMEOUT_MS,
  )

  it(
    '0005-AC-16: remove and update refuse a generated plugin with GeneratedPlugin',
    async () => {
      const {dir, config} = await setup()
      const lock = await readJson(join(dir, LOCK))
      lock.plugins.push({...lock.plugins[0], name: 'crucible-guardian', source: {type: 'generated'}})
      await writeFile(join(dir, LOCK), JSON.stringify(lock, null, 2) + '\n')
      const before = await config()
      for (const command of ['remove', 'update']) {
        const result = await plugin(dir, [command, 'crucible-guardian', '--yes', '--json'])
        expect(result.exitCode).toBe(1)
        expect(json(result.output).error.message).toBe(
          `Plugin "crucible-guardian" is generated by forge and cannot be changed with forge plugin ${command} (GeneratedPlugin)`,
        )
      }
      expect(await config()).toBe(before)
    },
    TIMEOUT_MS,
  )
})

describe('forge plugin update (spec 0003 §7)', () => {
  async function gitSetup() {
    const dir = getDir()
    await writeConfig(dir, CONFIG)
    const remote = join(dir, 'remote')
    await mkdir(remote)
    const repo = await createBareRepo(remote, HELLO_PLUGIN_V1)
    const add = ['add', 'hello', '--source', `git:${repo}`, '--path', 'plugins/hello', '--ref', 'main', '--yes']
    expect((await plugin(dir, add)).exitCode).toBe(0)
    const lock = async () => (await readJson(join(dir, LOCK))).plugins[0]
    return {dir, remote, repo, lock}
  }

  it(
    '0003-AC-19: update relocks a moved ref to its new SHA, which sync alone does not; then it is up to date',
    async () => {
      const {dir, remote, repo, lock} = await gitSetup()
      const old = await bareRepoCommit(remote, repo, 'main')
      expect((await lock()).resolved).toBe(old)
      await setBareRepoRef(remote, repo, 'refs/heads/main', HELLO_PLUGIN_V2)
      const moved = await bareRepoCommit(remote, repo, 'main')
      expect(moved).not.toBe(old)
      expect((await runSync(dir)).exitCode).toBe(0)
      expect((await lock()).resolved).toBe(old)

      const dry = await plugin(dir, ['update', 'hello', '--dry-run', '--json'])
      expect(dry.exitCode).toBe(0)
      expect(json(dry.output)).toMatchObject({applied: false, updated: ['hello'], lock: {resolved: moved}})
      expect((await lock()).resolved).toBe(old)

      const result = await plugin(dir, ['update', 'hello', '--yes', '--json'])
      expect(result.exitCode).toBe(0)
      expect(json(result.output)).toMatchObject({
        command: 'plugin update',
        plugin: 'hello',
        applied: true,
        updated: ['hello'],
        lock: {version: '1.1.0', resolved: moved},
        error: null,
      })
      expect(await lock()).toMatchObject({version: '1.1.0', resolved: moved})

      const again = await plugin(dir, ['update', 'hello', '--yes'])
      expect(again.exitCode).toBe(0)
      expect(again.output).toContain('hello is up to date')
      const all = await plugin(dir, ['update', '--yes', '--json'])
      expect(all.exitCode).toBe(0)
      expect(json(all.output)).toMatchObject({plugin: null, applied: true, updated: [], error: null})
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: update with no name relocks every moved plugin; a name not in the config fails',
    async () => {
      const {dir, remote, repo, lock} = await gitSetup()
      await setBareRepoRef(remote, repo, 'refs/heads/main', HELLO_PLUGIN_V2)
      const result = await plugin(dir, ['update', '--yes', '--json'])
      expect(result.exitCode).toBe(0)
      expect(json(result.output)).toMatchObject({plugin: null, updated: ['hello']})
      expect((await lock()).version).toBe('1.1.0')
      const missing = await plugin(dir, ['update', 'nope', '--yes'])
      expect(missing.exitCode).toBe(1)
      expect(missing.output).toContain('Plugin "nope" is not in .crucible/forge.config.yaml (PluginNotFound)')
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: a name not in the config fails with PluginNotFound before any source is fetched',
    async () => {
      const unavailable = `${CONFIG.replace('sources: []\n', 'sources:\n  - name: gone\n    type: local\n    path: ./missing/\n')}plugins:\n  - name: hello\n    source: {type: local, path: plugins/hello}\n`
      for (const config of [CONFIG, unavailable]) {
        const dir = getDir()
        await writeConfig(dir, config)
        const result = await plugin(dir, ['update', 'nope', '--yes', '--json'])
        expect(result.exitCode).toBe(1)
        expect(json(result.output).error.message).toBe(
          'Plugin "nope" is not in .crucible/forge.config.yaml (PluginNotFound)',
        )
      }
    },
    TIMEOUT_MS,
  )

  it.skipIf(process.platform === 'win32')(
    '0003-AC-19: answering no cancels the update with a non-zero exit and keeps the lock',
    async () => {
      const {dir, remote, repo, lock} = await gitSetup()
      const old = (await lock()).resolved
      await setBareRepoRef(remote, repo, 'refs/heads/main', HELLO_PLUGIN_V2)
      const cancelled = await runPluginSession(dir, ['update', 'hello'], (cli) =>
        cli.waitForText('Update hello and apply this plan?').pressKey(N).pressEnter(),
      )
      expect(cancelled.exitCode).toBe(1)
      expect((await lock()).resolved).toBe(old)
    },
    TIMEOUT_MS,
  )
})
