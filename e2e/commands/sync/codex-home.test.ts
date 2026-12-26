/**
 * E2E tests for spec 0009 part A1b: `$CODEX_HOME` resolved once per run (0009-AC-4), a moved `$CODEX_HOME`
 * (0009-AC-5), and Codex paths that are symlinks or junctions (0009-AC-6).
 */

import {createHash} from 'node:crypto'
import {existsSync} from 'node:fs'
import {chmod, mkdir, readdir, readFile, rename, rm, symlink, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import {STATE_PATH} from '@domain/config/paths'
import type {SyncState} from '@domain/sync/state'
import {buildConfigYaml, writeConfig} from '@e2e/fixtures'
import {runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-sync-codex-home')

const FIXTURE = join(import.meta.dir, '..', '..', 'fixtures', 'loose', 'codex')
const SKILL = join('deploy', 'SKILL.md')
const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir'
const RETAINED = 'Retaining tracked path with disabled, unknown or ambiguous ownership'
const unusable = (path: string, reason: string) =>
  `Codex: $CODEX_HOME (${path}) is ${reason}; agents and rules are not delivered`
const moved = (folder: string, count: number) =>
  `Codex: CODEX_HOME changed; forge keeps what it delivered under ~/${folder} (${count} tracked items); delete them by hand`

/** A home with a project inside it, both configured over the fixture; `codexHome` is CODEX_HOME ('' leaves it unset). */
async function setup(harnesses: string[], codexHome = '') {
  const dir = getDir()
  const home = join(dir, 'home')
  const proj = join(home, 'proj')
  await mkdir(proj, {recursive: true})
  const yaml = buildConfigYaml({assistants: harnesses, localSource: {path: FIXTURE}})
  await writeConfig(proj, yaml)
  await writeConfig(home, yaml)
  const env = {HOME: home, USERPROFILE: home, CODEX_HOME: codexHome}
  return {
    dir,
    home,
    proj,
    env,
    project: (command: string, ...args: string[]) => runCommand(proj, command, args, env),
    user: (command: string, ...args: string[]) => runCommand(home, '--global', [command, ...args], env),
  }
}

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex')
const readState = async (root: string): Promise<SyncState> => JSON.parse(await readFile(join(root, STATE_PATH), 'utf8'))
const writeState = (root: string, state: SyncState) =>
  writeFile(join(root, STATE_PATH), JSON.stringify(state, null, 2) + '\n')

/** Tracks `paths` (written to disk under `root`) as forge deliveries, beside what state already holds. */
async function track(root: string, paths: string[], ownedKeys?: Record<string, string>) {
  const state = await readState(root)
  for (const path of paths) {
    await mkdir(join(root, path, '..'), {recursive: true})
    const content = `delivered ${path}\n`
    await writeFile(join(root, path), content)
    state.files[path] = {
      hash: sha256(content),
      sourceName: 'local',
      baseline: 'installed',
      ...(ownedKeys && {ownedKeys}),
    }
  }
  await writeState(root, state)
}

describe('0009-AC-4 $CODEX_HOME resolution', () => {
  it.each([
    ['unset, with ~/.codex', '', ['.codex'], null],
    ['unset, without ~/.codex', '', [], unusable('~/.codex', 'missing: create it or run codex once')],
    ['relative to the working directory', 'tools/codex', ['tools/codex'], null],
    ['relative and missing', 'gone', [], unusable('~/gone', 'missing: create it or run codex once')],
    ['the home directory', '.', [], unusable('~', 'your home directory')],
    ['inside ~/.factory', '.factory/codex', ['.factory/codex'], unusable('~/.factory/codex', "inside Droid's folder")],
  ])(
    '%s: the dry run and the sync print the expected $CODEX_HOME line, and skills still land',
    async (_, codexHome, made, line) => {
      const run = await setup(['codex'], codexHome)
      for (const folder of made) await mkdir(join(run.home, folder), {recursive: true})
      for (const args of [['--dry-run'], []]) {
        const result = await run.user('sync', ...args)
        expect(result.exitCode).toBe(0)
        if (line) expect(result.output).toContain(line)
        else expect(result.output).not.toContain('$CODEX_HOME (')
      }
      expect(existsSync(join(run.home, '.agents', 'skills', SKILL))).toBe(true)
      for (const folder of made) expect(await readdir(join(run.home, folder))).toEqual([])
    },
  )

  it('follows a symlinked CODEX_HOME to its real folder: usable inside the home, rejected outside', async () => {
    const run = await setup(['codex'], 'codex-link')
    await mkdir(join(run.home, 'tools', 'codex'), {recursive: true})
    await symlink(join(run.home, 'tools', 'codex'), join(run.home, 'codex-link'), LINK_TYPE)
    const inside = await run.user('sync', '--dry-run')
    expect(inside.exitCode).toBe(0)
    expect(inside.output).not.toContain('$CODEX_HOME (')
    await rm(join(run.home, 'codex-link'), {recursive: true})
    await mkdir(join(run.dir, 'outside'))
    await symlink(join(run.dir, 'outside'), join(run.home, 'codex-link'), LINK_TYPE)
    const outside = await run.user('sync', '--dry-run')
    expect(outside.exitCode).toBe(0)
    expect(outside.output).toContain(unusable('~/codex-link', 'outside your home directory'))
  })

  it('retains earlier deliveries under an unusable home and writes nothing there', async () => {
    const run = await setup(['codex'], '.codex')
    await mkdir(join(run.home, '.codex'))
    expect((await run.user('sync')).exitCode).toBe(0)
    await track(run.home, ['.codex/agents/reviewer.toml'])
    const before = await readState(run.home)
    await rm(join(run.home, '.codex', 'agents'), {recursive: true})
    await mkdir(join(run.home, '.factory', 'codex', 'agents'), {recursive: true})
    await track(run.home, ['.factory/codex/agents/reviewer.toml'])
    const result = await runCommand(run.home, '--global', ['sync'], {
      ...run.env,
      CODEX_HOME: join(run.home, '.factory', 'codex'),
    })
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(unusable('~/.factory/codex', "inside Droid's folder"))
    expect(result.output).toContain(`${RETAINED}: .factory/codex/agents/reviewer.toml`)
    expect(await readFile(join(run.home, '.factory/codex/agents/reviewer.toml'), 'utf8')).toBe(
      'delivered .factory/codex/agents/reviewer.toml\n',
    )
    const after = await readState(run.home)
    expect(after.files['.codex/agents/reviewer.toml']).toEqual(before.files['.codex/agents/reviewer.toml'])
    expect(after.files['.factory/codex/agents/reviewer.toml']).toBeDefined()
  })

  it('resolves a relative CODEX_HOME against the working directory of a user-scope run', async () => {
    const run = await setup(['codex'], 'tools/codex')
    await mkdir(join(run.home, 'tools', 'codex'), {recursive: true})
    const fromProject = () => runCommand(run.proj, '--global', ['sync', '--dry-run'], run.env)
    const missing = await fromProject()
    expect(missing.exitCode).toBe(0)
    expect(missing.output).toContain(unusable('~/proj/tools/codex', 'missing: create it or run codex once'))
    await mkdir(join(run.proj, 'tools', 'codex'), {recursive: true})
    const found = await fromProject()
    expect(found.exitCode).toBe(0)
    expect(found.output).not.toContain('$CODEX_HOME (')
  })

  const unresolvable = [
    [
      'a symlink loop',
      'loop',
      async (home: string) => {
        await symlink(join(home, 'loop'), join(home, 'loop'))
      },
    ],
    [
      'under an unreadable folder',
      'locked/codex',
      async (home: string) => {
        await mkdir(join(home, 'locked', 'codex'), {recursive: true})
        await chmod(join(home, 'locked'), 0o000)
      },
    ],
  ] as const
  it
    .skipIf(process.platform === 'win32' || process.getuid?.() === 0)
    .each(
      unresolvable.flatMap(([name, codexHome, make]) =>
        [true, false].map((codex) => [name, codex, codexHome, make] as const),
      ),
    )(
    'a CODEX_HOME %s (Codex enabled: %p) reads as missing and the sync still succeeds',
    async (_, codex, codexHome, make) => {
      const run = await setup(codex ? ['codex', 'claude-code'] : ['claude-code'], codexHome)
      await make(run.home)
      try {
        const result = await run.user('sync')
        expect(result.exitCode).toBe(0)
        if (codex) expect(result.output).toContain(unusable(`~/${codexHome}`, 'missing: create it or run codex once'))
        else expect(result.output).not.toContain('$CODEX_HOME (')
        expect(existsSync(join(run.home, '.claude', 'skills', SKILL))).toBe(true)
      } finally {
        if (existsSync(join(run.home, 'locked'))) await chmod(join(run.home, 'locked'), 0o755)
      }
    },
  )

  it('prints no $CODEX_HOME line at project scope', async () => {
    const run = await setup(['codex'], 'gone')
    const result = await run.project('sync')
    expect(result.exitCode).toBe(0)
    expect(result.output).not.toContain('$CODEX_HOME (')
    expect(existsSync(join(run.proj, '.agents', 'skills', SKILL))).toBe(true)
  })
})

describe('0009-AC-5 CODEX_HOME changed between runs', () => {
  async function movedFrom(source: 'record' | 'block' | 'none', trackedUnderOld = true) {
    const run = await setup(['codex'], 'old')
    await mkdir(join(run.home, 'old'))
    await mkdir(join(run.home, 'new'))
    expect((await run.user('sync')).exitCode).toBe(0)
    if (trackedUnderOld) await track(run.home, ['old/agents/reviewer.toml'])
    if (source === 'block') await track(run.home, ['old/AGENTS.md'], {'block.rules': sha256('block')})
    if (source === 'record') {
      const record = join(run.home, '.crucible', 'forge', 'marketplaces', 'codex-activation.json')
      await mkdir(join(record, '..'), {recursive: true})
      await writeFile(
        record,
        JSON.stringify({version: 1, codex: '0.179.0', codexHome: join(run.home, 'old'), plugins: {}}),
      )
    }
    const before = await readState(run.home)
    const result = await runCommand(run.home, '--global', ['sync'], {...run.env, CODEX_HOME: 'new'})
    return {run, before, result}
  }

  it.each([
    ['the activation record', 'record', 1],
    ['a tracked block.rules entry', 'block', 2],
  ] as const)('names the old home from %s and keeps every entry', async (_, source, count) => {
    const {run, before, result} = await movedFrom(source)
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(moved('old', count))
    expect(result.output).toContain(`${RETAINED}: old/agents/reviewer.toml`)
    expect(existsSync(join(run.home, 'old', 'agents', 'reviewer.toml'))).toBe(true)
    expect(existsSync(join(run.home, '.agents', 'skills', SKILL))).toBe(true)
    const after = await readState(run.home)
    for (const [path, entry] of Object.entries(before.files)) expect(after.files[path]).toEqual(entry)
  })

  it('names the recorded home even when nothing is tracked under it', async () => {
    const {result} = await movedFrom('record', false)
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(moved('old', 0))
  })

  it('without either source prints only the ownership warnings', async () => {
    const {run, before, result} = await movedFrom('none')
    expect(result.exitCode).toBe(0)
    expect(result.output).not.toContain('CODEX_HOME changed')
    expect(result.output).toContain(`${RETAINED}: old/agents/reviewer.toml`)
    expect((await readState(run.home)).files['old/agents/reviewer.toml']).toEqual(
      before.files['old/agents/reviewer.toml'],
    )
  })
})

describe('0009-AC-6 symlinked Codex skill folders', () => {
  const scopes = ['project', 'user'] as const
  const rootOf = (run: Awaited<ReturnType<typeof setup>>, scope: (typeof scopes)[number]) =>
    scope === 'project' ? run.proj : run.home
  const shown = (scope: (typeof scopes)[number], path: string) => (scope === 'user' ? `~/${path}` : path)

  it.each(scopes.flatMap((scope) => ['.agents', '.agents/skills'].map((link) => [scope, link] as const)))(
    '%s scope, %s linked: drops Codex skills with its line and delivers the other harnesses',
    async (scope, link) => {
      const run = await setup(['codex', 'claude-code'], '.codex')
      await mkdir(join(run.home, '.codex'), {recursive: true})
      const root = rootOf(run, scope)
      const target = join(run.dir, 'linked-target')
      await mkdir(target)
      await mkdir(join(root, link, '..'), {recursive: true})
      await symlink(target, join(root, link), LINK_TYPE)
      const result = await run[scope]('sync')
      expect(result.exitCode).toBe(0)
      expect(result.output).toContain(
        `Codex: ${shown(scope, link)} is a symlink; forge does not write through it; skills are not delivered`,
      )
      expect(existsSync(join(root, '.claude', 'skills', SKILL))).toBe(true)
      expect(await readdir(target)).toEqual([])
    },
  )

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a run without Codex never inspects an unused .agents folder, even one it cannot search',
    async () => {
      const run = await setup(['claude-code'])
      await mkdir(join(run.proj, '.agents', 'skills'), {recursive: true})
      await chmod(join(run.proj, '.agents'), 0o600)
      try {
        for (const command of [['sync'], ['status'], ['health'], ['uninstall', '--yes']]) {
          const result = await run.project(command[0], ...command.slice(1))
          expect(result.exitCode).toBe(0)
          if (command[0] === 'sync') expect(existsSync(join(run.proj, '.claude', 'skills', SKILL))).toBe(true)
        }
      } finally {
        await chmod(join(run.proj, '.agents'), 0o755)
      }
    },
  )

  /** Syncs Codex and Claude Code, then moves the delivered `link` folder away and links it back. */
  async function syncThenLink(scope: (typeof scopes)[number], link = '.agents/skills') {
    const run = await setup(['codex', 'claude-code'], '.codex')
    await mkdir(join(run.home, '.codex'), {recursive: true})
    const root = rootOf(run, scope)
    expect((await run[scope]('sync')).exitCode).toBe(0)
    const target = join(run.dir, 'moved')
    await rename(join(root, link), target)
    await symlink(target, join(root, link), LINK_TYPE)
    const state = await readState(root)
    const linked = Object.fromEntries(
      Object.entries(state.files).filter(([path]) => path.startsWith('.agents/skills/')),
    )
    expect(Object.keys(linked).length).toBeGreaterThan(0)
    const skill = link === '.agents' ? join(target, 'skills', SKILL) : join(target, SKILL)
    const bytes = await readFile(skill)
    const raw = (entries: SyncState['files']) => Object.keys(linked).map((path) => JSON.stringify(entries[path]))
    return {run, root, skill, linked, bytes, raw}
  }

  it.each(scopes.flatMap((scope) => ['.agents/skills', '.agents'].map((link) => [scope, link] as const)))(
    '%s scope, %s linked after a sync: sync, status and health leave the tracked entries behind it alone',
    async (scope, link) => {
      const {run, root, skill, linked, bytes, raw} = await syncThenLink(scope, link)
      const count = Object.keys(linked).length
      const sync = await run[scope]('sync')
      expect(sync.exitCode).toBe(0)
      expect(sync.output).toContain(
        `Codex: forge keeps ${count} tracked items behind ${shown(scope, link)} as they are until it is a real folder again`,
      )
      expect(raw((await readState(root)).files)).toEqual(raw(linked))
      expect(existsSync(join(root, '.claude', 'skills', SKILL))).toBe(true)
      for (const command of ['status', 'health']) {
        const result = await run[scope](command)
        expect(result.exitCode).toBe(0)
        for (const path of Object.keys(linked))
          expect(result.output).toContain(`${shown(scope, path)}: not checked; ${shown(scope, link)} is a symlink`)
      }
      expect(await readFile(skill)).toEqual(bytes)
      await rm(join(root, link), {recursive: true})
      await mkdir(join(root, link))
      const restored = await run[scope]('sync')
      expect(restored.exitCode).toBe(0)
      expect(restored.output).not.toContain('tracked items behind')
      expect(await readFile(join(root, '.agents', 'skills', SKILL))).toEqual(bytes)
    },
  )

  it.each(scopes)(
    '%s scope: with keep_local false, entries behind the link are neither deleted nor read',
    async (scope) => {
      const {run, root, skill, linked, bytes, raw} = await syncThenLink(scope)
      const empty = join(run.dir, 'empty-source')
      await mkdir(empty)
      await writeConfig(
        root,
        buildConfigYaml({assistants: ['codex', 'claude-code'], localSource: {path: empty}, sync: {keep_local: false}}),
      )
      const result = await run[scope]('sync')
      expect(result.exitCode).toBe(0)
      expect(existsSync(join(root, '.claude', 'skills', SKILL))).toBe(false)
      expect(raw((await readState(root)).files)).toEqual(raw(linked))
      expect(await readFile(skill)).toEqual(bytes)
    },
  )

  it.each(scopes)('%s scope: uninstall leaves the linked target and names what it no longer tracks', async (scope) => {
    const {run, skill, linked, bytes} = await syncThenLink(scope)
    const result = await run[scope]('uninstall', '--yes')
    expect(result.exitCode).toBe(0)
    const paths = Object.keys(linked).sort()
    expect(result.output).toContain(
      `Codex: ${shown(scope, '.agents/skills')} is a symlink; forge leaves ${paths.length} tracked items behind it and no longer tracks them: ${paths.join(', ')}`,
    )
    expect(await readFile(skill)).toEqual(bytes)
    expect(existsSync(join(rootOf(run, scope), '.claude', 'skills', SKILL))).toBe(false)
  })
})
