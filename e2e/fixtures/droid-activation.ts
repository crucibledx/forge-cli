/**
 * Shared setup for the Droid CLI activation e2e tests (spec 0003 §5): a home with the fake `droid` on PATH, a user
 * config builder and a local plugin writer.
 */
import {existsSync} from 'node:fs'
import {chmod, mkdir, readFile, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {delimiter, join} from 'node:path'

import {writeSourceTree} from '@e2e/fixtures'
import {pluginManifest} from '@e2e/fixtures/plugin-packages'
import {runCommand} from '@e2e/framework'

const FAKE_DROID = join(import.meta.dir, 'fake-droid.ts')
export const ROOT = '.crucible/forge/marketplaces/crucible-forge-user'
export const RECORD = '.crucible/forge/marketplaces/activation.json'
export const SETTINGS = '.factory/settings.json'
export const KNOWN_MARKETPLACES = '.factory/plugins/known_marketplaces'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
export const flat = (text: string) => text.replace(/\s+/g, ' ')

/** A local plugin: a path, delivered to every enabled harness unless `harnesses` narrows it. */
export type PluginEntry = string | {path: string; harnesses: string[]}

export const config = (activation: string | null, plugins: PluginEntry[], harnesses = ['droid']) =>
  [
    'version: "1"',
    'harnesses:',
    ...harnesses.map(
      (id) =>
        `  - id: ${id}\n    enabled: true${id === 'droid' && activation ? `\n    plugin_activation: ${activation}` : ''}`,
    ),
    'sources: []',
    plugins.length ? 'plugins:' : '',
    ...plugins.map((entry) => {
      const {path, harnesses: only} = typeof entry === 'string' ? {path: entry, harnesses: undefined} : entry
      const name = path.split('/').pop()
      const narrowed = only ? `\n    harnesses: [${only.join(', ')}]` : ''
      return `  - name: ${name}\n    source: {type: local, path: ${JSON.stringify(path)}}${narrowed}`
    }),
  ].join('\n') + '\n'

export const writePlugin = (dir: string, name: string, body = 'Hello') =>
  writeSourceTree(dir, {
    'plugin.json': pluginManifest(name, '1.0.0'),
    skills: {[name]: {'SKILL.md': `---\nname: ${name}\ndescription: Say ${name}.\n---\n\n${body}\n`}},
  })

/**
 * A home from `getDir` with a `bin/` holding the fake droid, and `nodroid/` holding only what the framework's cleanup
 * probe needs (`ps`). `run` syncs with only those on PATH, so a droid installed on the machine never answers.
 */
export async function setupDroidHome(getDir: () => string) {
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
  /** Runs `forge --global <args>`. */
  const forge = async (args: string[], env: Record<string, string> = {}, droid = true) => {
    await rm(log, {force: true})
    return runCommand(home, '--global', args, {
      HOME: home,
      PATH: droid ? [bin, bare].join(delimiter) : bare,
      FAKE_DROID_LOG: log,
      ...env,
    })
  }
  const run = (args: string[] = [], env: Record<string, string> = {}, droid = true) =>
    forge(['sync', ...args], env, droid)
  /** Runs the fake droid directly, as the user would after a sync. */
  const droid = (...args: string[]) => {
    const result = Bun.spawnSync([join(bin, 'droid'), ...args], {env: {HOME: home, PATH: bin}, stdin: 'ignore'})
    return {exitCode: result.exitCode, stdout: result.stdout.toString()}
  }
  const settings = async () => (existsSync(join(home, SETTINGS)) ? readJson(join(home, SETTINGS)) : {})
  return {home, bin, forge, run, calls, commands, droid, settings, real: await realpath(home)}
}
