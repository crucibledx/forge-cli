/**
 * E2E tests for `forge plugin add` (spec 0003 §7) in a project: agent mode with `--json` and `--yes`, the dry run,
 * the confirmation prompt and its cancel, flag errors, a git source pinned to its SHA, and the config edit landing
 * in the sync transaction. Covers the `plugin add` clauses of 0003-AC-19.
 */

import {existsSync} from 'node:fs'
import {mkdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {writeConfig, writeSourceTree} from '@e2e/fixtures'
import {HELLO_PLUGIN_V1, pluginManifest} from '@e2e/fixtures/plugin-packages'
import {
  bareRepoCommit,
  configFilePath,
  createBareRepo,
  N,
  runCommand,
  runPluginSession,
  TIMEOUT_MS,
  useTmpDir,
  Y,
} from '@e2e/framework'
import {runPipe} from '@e2e/framework/pipe'

const getDir = useTmpDir('forge-plugin-add')
const LOCK = '.crucible/forge.lock'
const CONFIG = ['# team config, keep this comment', 'version: "1"', 'harnesses:', '  - id: droid', '    enabled: true']
  .concat(['sources: []', ''])
  .join('\n')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
const add = (dir: string, args: string[], env: Record<string, string> = {}) =>
  runCommand(dir, 'plugin', ['add', ...args], env)
/** The JSON result: the only thing on stdout in `--json` mode. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (output: string): any => JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))

/** `--json` with the CLI's own stdout, before the transcript's diagnostic redaction. */
async function addRaw(dir: string, args: string[], env: Record<string, string> = {}) {
  let raw = ''
  const result = await runCommand(dir, 'plugin', ['add', ...args, '--yes', '--json'], env, (cwd, argv, options) =>
    runPipe(cwd, argv, {
      ...options,
      inspectRaw: (stdout) => {
        raw = stdout
      },
    }),
  )
  return {exitCode: result.exitCode, raw, out: json(raw)}
}

async function setup() {
  const dir = getDir()
  await writeConfig(dir, CONFIG)
  await writeSourceTree(join(dir, 'plugins', 'hello'), {
    'plugin.json': pluginManifest('hello', '1.0.0'),
    skills: {hello: {'SKILL.md': '---\nname: hello\ndescription: Say hello.\n---\n\nHello\n'}},
  })
  const config = () => readFile(configFilePath(dir), 'utf8')
  return {dir, config, has: (path: string) => existsSync(join(dir, path))}
}

describe('forge plugin add (spec 0003 §7)', () => {
  it(
    '0003-AC-19: --yes --json records the plugin, locks and installs it in one run, and refuses a second add',
    async () => {
      const {dir, config, has} = await setup()
      const result = await add(dir, ['hello', '--source', 'local:./plugins/hello', '--yes', '--json'])
      expect(result.exitCode).toBe(0)
      const out = json(result.output)
      expect(out).toMatchObject({
        command: 'plugin add',
        plugin: 'hello',
        scope: 'project',
        dryRun: false,
        applied: true,
        lock: {version: '1.0.0', source: {type: 'local', path: 'plugins/hello'}, resolved: null},
        warnings: expect.any(Array),
        error: null,
      })
      expect(out.variants.droid).toMatch(/^sha256:[0-9a-f]{64}$/)
      expect(out.changes).toContainEqual({
        path: '.factory/settings.local.json',
        setting: expect.stringMatching(/^enabledPlugins\["hello@crucible-forge-[0-9a-f]+"\]$/),
        status: 'add',
      })
      // Written relative to the project root, normalized; the user's comment stays.
      const text = await config()
      expect(text).toContain('# team config, keep this comment')
      expect(text).toContain('plugins:\n  - name: hello\n    source: { type: local, path: plugins/hello }\n')
      expect(text).toMatch(/lastSync: /)
      expect((await readJson(join(dir, LOCK))).plugins.map((entry: {name: string}) => entry.name)).toEqual(['hello'])
      expect(has('.crucible/plugins/hello/1.0.0')).toBe(true)
      expect(Object.keys((await readJson(join(dir, '.factory/settings.local.json'))).enabledPlugins)).toEqual([
        expect.stringMatching(/^hello@crucible-forge-[0-9a-f]+$/),
      ])

      const again = await add(dir, ['hello', '--source', 'local:plugins/hello', '--yes', '--json'])
      expect(again.exitCode).toBe(1)
      expect(json(again.output)).toMatchObject({
        applied: false,
        error: {message: 'Plugin "hello" is already in .crucible/forge.config.yaml (PluginExists)'},
      })
      expect(await config()).toBe(text)
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: --dry-run shows the plan and writes nothing; without --yes and a terminal it refuses',
    async () => {
      const {dir, config, has} = await setup()
      const before = await config()
      const dry = await add(dir, ['hello', '--source', 'local:plugins/hello', '--dry-run', '--json'])
      expect(dry.exitCode).toBe(0)
      expect(json(dry.output)).toMatchObject({dryRun: true, applied: false, lock: {version: '1.0.0'}, error: null})
      const human = await add(dir, ['hello', '--source', 'local:plugins/hello', '--dry-run'])
      expect(human.exitCode).toBe(0)
      expect(human.output).toContain('hello 1.0.0: resolved and locked')
      for (const args of [[], ['--json']]) {
        const refused = await add(dir, ['hello', '--source', 'local:plugins/hello', ...args])
        expect(refused.exitCode).toBe(1)
        expect(refused.output).toContain('forge plugin add asks before it writes, and cannot ask here')
      }
      expect(await config()).toBe(before)
      expect(has(LOCK)).toBe(false)
      expect(has('.crucible/plugins')).toBe(false)
    },
    TIMEOUT_MS,
  )

  it.skipIf(process.platform === 'win32')(
    '0003-AC-19: answering no cancels with a non-zero exit and writes nothing; yes applies',
    async () => {
      const {dir, config, has} = await setup()
      const before = await config()
      const args = ['add', 'hello', '--source', 'local:plugins/hello']
      const cancelled = await runPluginSession(dir, args, (cli) =>
        cli.waitForText('Add hello to .crucible/forge.config.yaml and apply this plan?').pressKey(N).pressEnter(),
      )
      expect(cancelled.exitCode).toBe(1)
      expect(cancelled.output).toContain('Cancelled; nothing was written')
      expect(await config()).toBe(before)
      expect(has(LOCK)).toBe(false)

      const applied = await runPluginSession(dir, args, (cli) =>
        cli.waitForText('apply this plan?').pressKey(Y).pressEnter().waitForText('Added hello'),
      )
      expect(applied.exitCode).toBe(0)
      expect(has(LOCK)).toBe(true)
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: a git source with --path and --ref locks the commit the ref names',
    async () => {
      const {dir, config} = await setup()
      await mkdir(join(dir, 'remote'))
      const repo = await createBareRepo(join(dir, 'remote'), HELLO_PLUGIN_V1)
      const sha = await bareRepoCommit(join(dir, 'remote'), repo, 'main')
      const result = await add(dir, [
        'hello',
        '--source',
        `git:${repo}`,
        '--path',
        'plugins/hello',
        '--ref',
        'main',
        '--yes',
        '--json',
      ])
      expect(result.exitCode).toBe(0)
      expect(json(result.output).lock).toEqual({
        version: '1.0.0',
        // The transcript shows the project directory as <project>.
        source: {type: 'git', url: expect.stringMatching(/remote\/repo\.git$/), path: 'plugins/hello', ref: 'main'},
        resolved: sha,
      })
      expect(await config()).toContain(`source: { type: git, url: ${repo}, path: plugins/hello, ref: main }`)
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: flag errors and a failed commit leave the config as it was',
    async () => {
      const {dir, config, has} = await setup()
      const before = await config()
      for (const [args, message] of [
        [['--source', 'svn:x'], 'Unknown plugin source "svn:x"'],
        [[], 'forge plugin add needs --source'],
        [['--source', 'local:plugins/hello', '--ref', 'main'], '--path and --ref apply to git sources only'],
        [['--source', 'local:plugins/hello', '--scope', 'user'], 'Plugin scope mismatch: "hello" has scope: user'],
      ] as const) {
        const result = await add(dir, ['hello', ...args, '--yes'])
        expect(result.exitCode).toBe(1)
        expect(result.output).toContain(message)
      }
      const failed = await add(dir, ['hello', '--source', 'local:plugins/hello', '--yes'], {
        FORGE_TEST_FAIL_COMMIT: '.crucible/sync-state.json',
      })
      expect(failed.exitCode).toBe(1)
      expect(await config()).toBe(before)
      expect(has(LOCK)).toBe(false)
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: the --json result is redacted: a credential in the git url, a warning and a validation failure',
    async () => {
      const SECRET = 'SENTINEL-forge-secret'
      const {dir} = await setup()
      await mkdir(join(dir, 'remote'))
      const repo = await createBareRepo(join(dir, 'remote'), HELLO_PLUGIN_V1)
      const url = `https://forge:${SECRET}@example.invalid/repo.git`
      // git rewrites the credential-bearing url to the local fixture repository.
      const env = {GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${repo}.insteadOf`, GIT_CONFIG_VALUE_0: url}
      const added = await addRaw(dir, ['hello', '--source', `git:${url}`, '--path', 'plugins/hello'], env)
      expect(added.raw).not.toContain(SECRET)
      expect(added).toMatchObject({exitCode: 0, out: {applied: true, error: null}})
      expect(added.out.lock.source.url).toBe('https://[redacted]@example.invalid/repo.git')

      await writeSourceTree(join(dir, 'plugins', 'warned'), {
        'plugin.json': pluginManifest('warned', '1.0.0', {[`password=${SECRET}`]: true}),
        skills: {warned: {'SKILL.md': '---\nname: warned\ndescription: Warn.\n---\n\nWarn\n'}},
      })
      const warned = await addRaw(dir, ['warned', '--source', 'local:plugins/warned'])
      expect(warned.raw).not.toContain(SECRET)
      expect(warned).toMatchObject({exitCode: 0, out: {applied: true, error: null}})
      expect(warned.out.warnings).toContainEqual(
        expect.stringContaining('unknown top-level field "password=[redacted]'),
      )

      await writeSourceTree(join(dir, 'plugins', 'invalid'), {
        'plugin.json': pluginManifest('invalid', `1.0.0 password=${SECRET}`),
        skills: {invalid: {'SKILL.md': '---\nname: invalid\ndescription: Invalid.\n---\n\nInvalid\n'}},
      })
      const invalid = await addRaw(dir, ['invalid', '--source', 'local:plugins/invalid'])
      expect(invalid.raw).not.toContain(SECRET)
      expect(invalid).toMatchObject({exitCode: 1, out: {applied: false}})
      expect(invalid.out.error.details).toContainEqual(expect.stringContaining('password=[redacted]'))
    },
    TIMEOUT_MS,
  )
})
