/**
 * Shared setup for the Codex CLI activation e2e tests (spec 0008 §6): a home with the fake `codex` on PATH and a
 * sandbox `CODEX_HOME`, a user config builder, plugin writers and a snapshot of everything under `CODEX_HOME`.
 */
import {existsSync} from 'node:fs'
import {chmod, mkdir, readFile, realpath, rm, symlink} from 'node:fs/promises'
import {delimiter, join} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'

import {writeSourceTree} from '@e2e/fixtures'
import {pluginManifest} from '@e2e/fixtures/plugin-packages'
import {runCommand} from '@e2e/framework'

const FAKE_CODEX = join(import.meta.dir, 'fake-codex.ts')
export const CODEX_ROOT = '.crucible/forge/marketplaces/codex'
export const CODEX_RECORD = '.crucible/forge/marketplaces/codex-activation.json'
export const MARKETPLACE_ADD = 'plugin marketplace add'
export const CLEANUP = 'plugin marketplace remove crucible-forge-user'
export const add = (name: string) => `plugin add ${name}@crucible-forge-user`
export const remove = (name: string) => `plugin remove ${name}@crucible-forge-user`
export const hookNote = (name: string) =>
  `Codex will ask you to review ${name}'s hooks (/hooks, or Settings > Hooks in the app)`

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
export const flat = (text: string) => text.replace(/\s+/g, ' ')

/** A user config delivering local plugins; `codex` false keeps the entry but disables it, null leaves it out. */
export const codexConfig = (plugins: string[], codex: boolean | null = true) =>
  [
    'version: "1"',
    'harnesses:',
    '  - id: claude-code',
    '    enabled: true',
    ...(codex === null ? [] : ['  - id: codex', `    enabled: ${codex}`]),
    'sources: []',
    plugins.length ? 'plugins:' : 'plugins: []',
    ...plugins.map(
      (path) => `  - name: ${path.split('/').pop()}\n    source: {type: local, path: ${JSON.stringify(path)}}`,
    ),
  ].join('\n') + '\n'

const skill = (name: string, body: string) => ({
  [name]: {'SKILL.md': `---\nname: ${name}\ndescription: Say ${name}.\n---\n\n${body}\n`},
})

/**
 * A plugin with one skill. With `hooks` it is a Claude Code plugin with a `hooks/hooks.json` (an Agent Plugin keeps
 * hooks only under its vendor folder), which reaches the Codex tree and which Codex asks the user to review.
 */
export const writeCodexPlugin = (dir: string, name: string, options: {body?: string; hooks?: boolean} = {}) =>
  writeSourceTree(
    dir,
    options.hooks
      ? {
          '.claude-plugin': {'plugin.json': JSON.stringify({name, version: '1.0.0'})},
          skills: skill(name, options.body ?? 'Hello'),
          hooks: {
            'hooks.json': JSON.stringify({
              hooks: {PreToolUse: [{matcher: 'Bash', hooks: [{type: 'command', command: 'echo checked'}]}]},
            }),
          },
        }
      : {'plugin.json': pluginManifest(name, '1.0.0'), skills: skill(name, options.body ?? 'Hello')},
  )

/**
 * A home from `getDir` with `bin/` holding the fake codex, `nocodex/` holding only what the framework's cleanup probe
 * needs (`ps`), and `CODEX_HOME` at `<home>/codex-home`. `forge` runs with only those on PATH, so a codex installed
 * on the machine never answers.
 */
export async function setupCodexHome(getDir: () => string) {
  const home = getDir()
  const bin = join(home, 'bin')
  const bare = join(home, 'nocodex')
  const codexHome = join(home, 'codex-home')
  for (const dir of [bin, bare, codexHome]) await mkdir(dir, {recursive: true})
  await Bun.write(join(bin, 'codex'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE_CODEX}" "$@"\n`)
  await chmod(join(bin, 'codex'), 0o755)
  const ps = Bun.which('ps')
  if (ps === null) throw new Error('ps is not on the test PATH; the framework cleanup probe needs it')
  for (const dir of [bin, bare]) await symlink(ps, join(dir, 'ps'))
  const log = join(home, 'codex.log')
  const writesLog = join(home, 'codex-writes.log')
  const lines = async (path: string) =>
    existsSync(path)
      ? (await readFile(path, 'utf8'))
          .trim()
          .split('\n')
          .filter(Boolean)
          .map((line) => JSON.parse(line))
      : []
  /** The codex commands of the last forge run, `--version` left out. */
  const commands = async () =>
    ((await lines(log)) as string[][]).map((args) => args.join(' ')).filter((line) => line !== '--version')
  const calls = async () => ((await lines(log)) as string[][]).length
  /**
   * Runs `forge --global <args>` and checks spec 0008 BR-14: every path that changed under `CODEX_HOME` during the
   * run is one the fake codex logged as its own write.
   */
  const forge = async (args: string[], env: Record<string, string> = {}, codex = true) => {
    await rm(log, {force: true})
    await rm(writesLog, {force: true})
    const before = await snapshot(codexHome)
    const result = await runCommand(home, '--global', args, {
      HOME: home,
      CODEX_HOME: codexHome,
      PATH: codex ? [bin, bare].join(delimiter) : bare,
      FAKE_CODEX_LOG: log,
      FAKE_CODEX_WRITES: writesLog,
      ...env,
    })
    const after = await snapshot(codexHome)
    const changed = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
      (path) => JSON.stringify(before[path]) !== JSON.stringify(after[path]),
    )
    const written = new Set(await lines(writesLog))
    const foreign = changed.filter((path) => !written.has(path))
    if (foreign.length) throw new Error(`forge changed paths under CODEX_HOME: ${foreign.join(', ')}`)
    return result
  }
  const sync = (args: string[] = [], env: Record<string, string> = {}, codex = true) =>
    forge(['sync', ...args], env, codex)
  const config = async () =>
    existsSync(join(codexHome, 'config.toml'))
      ? (Bun.TOML.parse(await readFile(join(codexHome, 'config.toml'), 'utf8')) as {
          marketplaces?: Record<string, unknown>
          plugins?: Record<string, {enabled: boolean}>
        })
      : {}
  const real = await realpath(home)
  return {home, real, codexHome, root: join(real, CODEX_ROOT), forge, sync, commands, calls, config}
}
