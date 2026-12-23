/**
 * E2E tests for `forge plugin list [--json]` (spec 0003 §7): the locked plugins with version, source, per-harness
 * delivery and drift, and the lock's `variants`, in agent mode and as text. Covers the `plugin list` clause of
 * 0003-AC-19.
 */

import {existsSync} from 'node:fs'
import {mkdir, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {writeConfig, writeSourceTree} from '@e2e/fixtures'
import {HELLO_PLUGIN_V1, pluginManifest} from '@e2e/fixtures/plugin-packages'
import {createBareRepo, runCommand, TIMEOUT_MS, useTmpDir} from '@e2e/framework'
import {runPipe} from '@e2e/framework/pipe'

const getDir = useTmpDir('forge-plugin-list')
const CONFIG = ['version: "1"', 'harnesses:', '  - id: droid', '    enabled: true', 'sources: []', ''].join('\n')

const plugin = (dir: string, args: string[]) => runCommand(dir, 'plugin', args)
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const json = (output: string): any => JSON.parse(output.slice(output.indexOf('{'), output.lastIndexOf('}') + 1))

describe('forge plugin list (spec 0003 §7)', () => {
  it(
    '0003-AC-19: --json lists each locked plugin with its source, delivery, drift and the variants',
    async () => {
      const dir = getDir()
      await writeConfig(dir, CONFIG)
      const empty = await plugin(dir, ['list', '--json'])
      expect(empty.exitCode).toBe(0)
      expect(json(empty.output)).toEqual({
        scope: 'project',
        marketplace: null,
        plugins: [],
        drift: [],
        variants: {},
        error: null,
      })

      await writeSourceTree(join(dir, 'plugins', 'hello'), {
        'plugin.json': pluginManifest('hello', '1.0.0'),
        skills: {hello: {'SKILL.md': '---\nname: hello\ndescription: Say hello.\n---\n\nHello\n'}},
      })
      expect((await plugin(dir, ['add', 'hello', '--source', 'local:plugins/hello', '--yes'])).exitCode).toBe(0)
      const listed = await plugin(dir, ['list', '--json'])
      expect(listed.exitCode).toBe(0)
      const out = json(listed.output)
      const marketplace: string = out.marketplace
      expect(marketplace).toMatch(/^crucible-forge-[0-9a-f]+$/)
      expect(out).toMatchObject({
        scope: 'project',
        plugins: [
          {
            name: 'hello',
            version: '1.0.0',
            source: {type: 'local', path: 'plugins/hello'},
            resolved: null,
            harnesses: [{harness: 'droid', id: `hello@${marketplace}`, version: '1.0.0', installed: false}],
            drift: [],
          },
        ],
        drift: [],
        error: null,
      })
      expect(Object.keys(out.variants)).toEqual(['droid'])
      expect(out.variants.droid).toMatch(/^sha256:[0-9a-f]{64}$/)

      // Drift comes from the same check forge status runs.
      await rm(join(dir, '.crucible/plugins/hello/1.0.0/droid'), {recursive: true})
      const drifted = await plugin(dir, ['list', '--json'])
      expect(drifted.exitCode).toBe(0)
      expect(json(drifted.output).plugins[0].drift).toEqual([
        '.crucible/plugins/hello/1.0.0/droid is missing from the cache',
      ])

      const text = await plugin(dir, ['list'])
      expect(text.exitCode).toBe(0)
      expect(text.output).toContain(`Plugins (project scope, marketplace ${marketplace}):`)
      expect(text.output).toContain('hello 1.0.0 from local plugins/hello')
      expect(text.output).toContain(`Droid: hello@${marketplace} 1.0.0`)
      expect(text.output).toContain('.crucible/plugins/hello/1.0.0/droid is missing from the cache')
      expect(text.output).toContain(`Variants:\n    droid: ${out.variants.droid}`)
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: an unreadable lock fails with the error in the JSON result',
    async () => {
      const dir = getDir()
      await writeConfig(dir, CONFIG)
      await writeSourceTree(join(dir, '.crucible'), {'forge.lock': '{not json'})
      const result = await plugin(dir, ['list', '--json'])
      expect(result.exitCode).toBe(1)
      expect(json(result.output)).toMatchObject({plugins: [], variants: {}, error: {message: expect.any(String)}})
      expect((await plugin(dir, ['list'])).exitCode).toBe(1)
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: a credential in a git source url stays out of the --json result',
    async () => {
      const SECRET = 'SENTINEL-forge-secret'
      const dir = getDir()
      await writeConfig(dir, CONFIG)
      await mkdir(join(dir, 'remote'))
      const repo = await createBareRepo(join(dir, 'remote'), HELLO_PLUGIN_V1)
      const url = `https://forge:${SECRET}@example.invalid/repo.git`
      // git rewrites the credential-bearing url to the local fixture repository.
      const env = {GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${repo}.insteadOf`, GIT_CONFIG_VALUE_0: url}
      const added = await runCommand(
        dir,
        'plugin',
        ['add', 'hello', '--source', `git:${url}`, '--path', 'plugins/hello', '--yes'],
        env,
      )
      expect(added.exitCode).toBe(0)
      let raw = ''
      const listed = await runCommand(dir, 'plugin', ['list', '--json'], env, (cwd, argv, options) =>
        runPipe(cwd, argv, {
          ...options,
          inspectRaw: (stdout) => {
            raw = stdout
          },
        }),
      )
      expect(listed.exitCode).toBe(0)
      expect(raw).not.toContain(SECRET)
      expect(json(raw).plugins[0].source.url).toBe('https://[redacted]@example.invalid/repo.git')
    },
    TIMEOUT_MS,
  )

  it(
    '0003-AC-19: list opens no command log, and stdout is only the JSON result when the log path is blocked',
    async () => {
      const dir = getDir()
      await writeConfig(dir, CONFIG)
      for (const blocked of [false, true]) {
        const home = join(dir, blocked ? 'blocked-home' : 'home')
        await mkdir(join(home, '.crucible/forge'), {recursive: true})
        if (blocked) await writeFile(join(home, '.crucible/forge/logs'), 'storage blocked')
        let raw = ''
        const listed = await runCommand(dir, 'plugin', ['list', '--json'], {HOME: home}, (cwd, argv, options) =>
          runPipe(cwd, argv, {
            ...options,
            inspectRaw: (stdout) => {
              raw = stdout
            },
          }),
        )
        expect(listed.exitCode).toBe(0)
        expect(JSON.parse(raw)).toMatchObject({plugins: [], error: null})
        if (!blocked) expect(existsSync(join(home, '.crucible/forge/logs'))).toBe(false)
      }
    },
    TIMEOUT_MS,
  )
})
