/**
 * E2E tests for Codex as a plugin delivery target in `forge sync` and `forge status` (spec 0008, part A1).
 *
 * Covers the CLI halves of AC-2 (scope gate), AC-8 (outputs.codex and the cache hit), AC-9 (no Codex, no change) and
 * AC-28 (interim activation line).
 */

import {existsSync} from 'node:fs'
import {mkdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import {describe, expect, it} from 'bun:test'

import {hashDelivered} from '@domain/plugins'
import {buildConfigYaml, writeConfig} from '@e2e/fixtures'
import {CODEX_TARGET_DIR, fixtureFiles} from '@e2e/fixtures/plugin-packages'
import {runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-sync-codex')

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const readJson = async (path: string): Promise<any> => JSON.parse(await readFile(path, 'utf8'))
const count = (text: string, part: string) => text.split(part).length - 1

const PER_PLUGIN =
  '    Codex: plugins are delivered at user scope only; move codex-target to ~/.crucible/forge.config.yaml'
const DEFAULTED = 'Codex: project plugins are not delivered (user scope only)'
const INTERIM = 'Codex activation arrives in a later release'

const plugin = (extra = '') =>
  `plugins:\n  - name: codex-target\n    source: {type: local, path: ${JSON.stringify(CODEX_TARGET_DIR)}}\n${extra}`

/** A project or user config for `harnesses` with codex-target, and a HOME of its own. */
async function setup(harnesses: string[], extra = '') {
  const dir = getDir()
  const home = join(dir, 'home')
  const proj = join(dir, 'proj')
  await mkdir(home, {recursive: true})
  const yaml = buildConfigYaml({assistants: harnesses}) + plugin(extra)
  await writeConfig(proj, yaml)
  await writeConfig(home, yaml)
  return {
    home,
    proj,
    project: (command: string, ...args: string[]) => runCommand(proj, command, args, {HOME: home}),
    user: (command: string, ...args: string[]) => runCommand(home, '--global', [command, ...args], {HOME: home}),
  }
}

describe('0008-AC-2 scope gate', () => {
  it('a project plugin listing codex gets the per-plugin line, no Codex tree and no Codex lock output', async () => {
    const {proj, project} = await setup(['droid', 'codex'], '    harnesses: [droid, codex]\n')
    for (const args of [['--dry-run'], []]) {
      const result = await project('sync', ...args)
      expect(result.exitCode).toBe(0)
      expect(count(result.output, PER_PLUGIN)).toBe(1)
      expect(result.output).not.toContain(DEFAULTED)
      expect(result.output).not.toContain(INTERIM)
    }
    const lockText = await readFile(join(proj, '.crucible/forge.lock'), 'utf8')
    expect(Object.keys(JSON.parse(lockText).plugins[0].outputs)).toEqual(['droid'])
    expect(lockText).not.toContain('user-scope-only')
    expect(existsSync(join(proj, '.crucible/plugins/codex-target/1.0.0/codex'))).toBe(false)
  })

  it('a defaulted project plugin prints the default-target line once in the plan and status, never in the report', async () => {
    const {proj, project} = await setup(['droid', 'codex'])
    const plan = await project('sync', '--dry-run')
    expect(plan.exitCode).toBe(0)
    expect(count(plan.output, DEFAULTED)).toBe(1)
    expect(plan.output).not.toContain(PER_PLUGIN)
    const report = await project('sync')
    expect(report.exitCode).toBe(0)
    expect(report.output).not.toContain(DEFAULTED)
    expect(report.output).not.toContain(PER_PLUGIN)
    expect(await readFile(join(proj, '.crucible/forge.lock'), 'utf8')).not.toContain('codex/')
    const status = await project('status')
    expect(status.exitCode).toBe(0)
    expect(count(status.output, DEFAULTED)).toBe(1)
  })
})

describe('0008-AC-8, AC-28 user-scope delivery to Codex', () => {
  it('locks outputs.codex as the hash of the cached Codex tree, reproduces it on a cache hit, and prints the interim line once', async () => {
    const {home, user} = await setup(['droid', 'codex'])
    const first = await user('sync')
    expect(first.exitCode).toBe(0)
    expect(count(first.output, INTERIM)).toBe(1)
    expect(first.output).toContain('compile is not supported for codex yet')
    const lockPath = join(home, '.crucible/forge/forge.lock')
    const lockText = await readFile(lockPath, 'utf8')
    const [entry] = JSON.parse(lockText).plugins
    const tree = join(home, '.crucible/forge/plugins/codex-target/1.0.0/codex')
    const files = fixtureFiles(tree)
    expect(files.map((file) => file.path)).toContain('.codex-plugin/plugin.json')
    expect(entry.outputs.codex).toBe(hashDelivered({plugin: files}))
    expect(entry.emitted?.codex).toBeUndefined()

    const cached = await snapshot(join(home, '.crucible/forge/plugins'))
    const second = await user('sync')
    expect(second.exitCode).toBe(0)
    expect(second.output).not.toContain('resolved and locked')
    expect(count(second.output, INTERIM)).toBe(1)
    expect(await readFile(lockPath, 'utf8')).toBe(lockText)
    expect(await snapshot(join(home, '.crucible/forge/plugins'))).toEqual(cached)
  })

  it('0008-AC-9 a user config without codex prints only the com.openai/ line and writes no Codex tree', async () => {
    const {home, user} = await setup(['droid'])
    const result = await user('sync')
    expect(result.exitCode).toBe(0)
    expect(result.output.split('\n').filter((line) => line.includes('Codex'))).toEqual([
      '        dropped file com.openai/: Codex extension folder, delivered to Codex only',
    ])
    expect(existsSync(join(home, '.crucible/forge/plugins/codex-target/1.0.0/codex'))).toBe(false)
    expect(Object.keys((await readJson(join(home, '.crucible/forge/forge.lock'))).plugins[0].outputs)).toEqual([
      'droid',
    ])
  })
})
