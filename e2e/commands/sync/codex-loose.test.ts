/**
 * E2E tests for Codex loose skills (spec 0009, part A1): destinations, skill warnings, the listed-twice and upgrade
 * lines, and pre-structured Codex folders.
 */

import {existsSync, readdirSync} from 'node:fs'
import {mkdir, readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'

import type {SyncReport} from '@domain/sync/report'
import {SYNC_MESSAGES as M} from '@application/commands/sync/messages'
import {buildConfigYaml, writeConfig, writeSourceFile, writeSourceTree} from '@e2e/fixtures'
import {runCommand, useTmpDir} from '@e2e/framework'

const getDir = useTmpDir('forge-sync-codex-loose')

const FIXTURE = join(import.meta.dir, '..', '..', 'fixtures', 'loose', 'codex')
const SKILL_FILES = ['deploy/SKILL.md', 'deploy/scripts/check.sh']
const UPGRADE = 'Codex: forge now also delivers skills to Codex (v0.12.0); see docs/codex.md'
const count = (text: string, part: string) => text.split(part).length - 1

/** A project and a user config over `source`, each with its own HOME and a CODEX_HOME elsewhere in that home. */
async function setup(harnesses: string[], source = FIXTURE) {
  const dir = getDir()
  const home = join(dir, 'home')
  const proj = join(home, 'proj')
  await mkdir(proj, {recursive: true})
  const yaml = buildConfigYaml({assistants: harnesses, localSource: {path: source}})
  await writeConfig(proj, yaml)
  await writeConfig(home, yaml)
  const env = {HOME: home, CODEX_HOME: join(home, 'tools', 'codex')}
  return {
    home,
    proj,
    project: (...args: string[]) => runCommand(proj, 'sync', args, env),
    user: (...args: string[]) => runCommand(home, '--global', ['sync', ...args], env),
  }
}

describe('0009-AC-1 skills reach Codex at both scopes', () => {
  it('copies skills/ byte for byte to .agents/skills/ and ~/.agents/skills/, with CODEX_HOME elsewhere', async () => {
    const {home, proj, project, user} = await setup(['codex'])
    for (const [root, run] of [
      [proj, project],
      [home, user],
    ] as const) {
      const result = await run()
      expect(result.exitCode).toBe(0)
      expect(result.output).not.toContain(M.output.notDelivered('Codex', 'skills/**'))
      for (const file of SKILL_FILES)
        expect(await readFile(join(root, '.agents', 'skills', file))).toEqual(
          await readFile(join(FIXTURE, 'skills', file)),
        )
    }
    expect(existsSync(join(home, 'tools', 'codex'))).toBe(false)
    expect(existsSync(join(proj, '.codex'))).toBe(false)
  })
})

describe('0009-AC-2 Codex skill skip rules', () => {
  it('warns per skipped skill in the dry run and still delivers it', async () => {
    const dir = getDir()
    const source = join(dir, 'source')
    await writeSourceTree(source, {
      skills: {
        good: {'SKILL.md': '---\nname: good\ndescription: Fine\n---\n'},
        plain: {'SKILL.md': '# No frontmatter\n'},
        broken: {'SKILL.md': '---\nname: broken\ndescription: "unterminated\n---\n'},
        long: {'SKILL.md': `---\nname: ${'n'.repeat(65)}\ndescription: d\n---\n`},
        silent: {'SKILL.md': '---\nname: silent\n---\n'},
      },
    })
    const {proj, project} = await setup(['codex'], source)
    const preview = await project('--dry-run')
    expect(preview.exitCode).toBe(0)
    const warnings = preview.output.split('\n').filter((line) => line.includes('Codex skips it'))
    expect(warnings.map((line) => line.trim().replace(/^\S+\s+/, '')).sort()).toEqual([
      'skill broken: Codex skips it: frontmatter is not valid YAML; fix its SKILL.md',
      'skill long: Codex skips it: name is over 64 characters; fix its SKILL.md',
      'skill plain: Codex skips it: no frontmatter; fix its SKILL.md',
      'skill silent: Codex skips it: no description; fix its SKILL.md',
    ])
    expect(preview.output).not.toContain('skill good:')
    expect((await project()).exitCode).toBe(0)
    expect(readdirSync(join(proj, '.agents', 'skills')).sort()).toEqual(['broken', 'good', 'long', 'plain', 'silent'])
  })
})

describe('0009-AC-3 skills listed twice', () => {
  const line = (names: string, folder: string) =>
    `Codex: ${names} also read ${folder}; skills forge delivers to them are listed twice there`

  it.each([
    [['codex', 'cursor'], 'project', 'Cursor', '.agents/skills/'],
    [['codex', 'copilot'], 'project', 'GitHub Copilot', '.agents/skills/'],
    [['codex', 'cursor', 'copilot'], 'user', 'Cursor and GitHub Copilot', '~/.agents/skills/'],
    [['codex', 'copilot'], 'user', 'GitHub Copilot', '~/.agents/skills/'],
  ])('%p at %s scope prints the line once', async (harnesses, scope, names, folder) => {
    const {project, user} = await setup(harnesses)
    const result = await (scope === 'project' ? project : user)('--dry-run')
    expect(result.exitCode).toBe(0)
    expect(count(result.output, line(names, folder))).toBe(1)
  })

  it.each([[['codex']], [['codex', 'droid']]])('%p prints no line at either scope', async (harnesses) => {
    const {project, user} = await setup(harnesses)
    for (const run of [project, user]) {
      const result = await run('--dry-run')
      expect(result.exitCode).toBe(0)
      expect(result.output).not.toContain('listed twice')
    }
  })
})

describe('0009-AC-7 pre-structured Codex folders', () => {
  it('copies .agents/skills/ unchanged and never writes other .codex/ or .agents/ files', async () => {
    const dir = getDir()
    const source = join(dir, 'source')
    const skill = '---\r\nname: review\r\ndescription: Review a change\r\n---\r\nBody without a final newline'
    await writeSourceFile(source, '.agents/skills/review/SKILL.md', skill)
    await writeSourceTree(source, {
      '.agents': {plugins: {'marketplace.json': '{"plugins": []}\n'}},
      '.codex': {'config.toml': 'model = "o3"\n'},
      '.claude': {rules: {'api.md': '# API\n'}},
    })
    const {proj, project} = await setup(['codex', 'claude-code'], source)
    const result = await project()
    expect(result.exitCode).toBe(0)
    expect(await readFile(join(proj, '.agents', 'skills', 'review', 'SKILL.md'), 'utf8')).toBe(skill)
    expect(await readFile(join(proj, '.claude', 'rules', 'api.md'), 'utf8')).toBe('# API\n')
    expect(result.output).not.toContain('marketplace.json')
    expect(existsSync(join(proj, '.codex'))).toBe(false)
    expect(existsSync(join(proj, '.agents', 'plugins'))).toBe(false)
  })
})

describe('0009-AC-8 workflows stay undelivered for Codex', () => {
  it('reports workflows/ as not delivered to Codex', async () => {
    const dir = getDir()
    const source = join(dir, 'source')
    await writeSourceTree(source, {workflows: {'ship.md': '# Ship\n'}})
    const {project} = await setup(['codex'], source)
    const result = await project('--dry-run')
    expect(result.exitCode).toBe(0)
    expect(result.output).toContain(M.output.notDelivered('Codex', 'workflows/**'))
  })
})

describe('0009-AC-9 first sync after upgrading', () => {
  /** A v0.11 install: Claude Code skills tracked, then Codex enabled in the same config. */
  async function upgraded() {
    const run = await setup(['claude-code'])
    expect((await run.project()).exitCode).toBe(0)
    expect((await run.user()).exitCode).toBe(0)
    const yaml = buildConfigYaml({assistants: ['claude-code', 'codex'], localSource: {path: FIXTURE}})
    await writeConfig(run.proj, yaml)
    await writeConfig(run.home, yaml)
    return run
  }
  const reportOf = async (home: string): Promise<SyncReport> =>
    JSON.parse(await readFile(join(home, '.crucible', 'forge', 'reports', 'latest.json'), 'utf8'))
  const logOf = async (home: string) => {
    const logs = join(home, '.crucible', 'forge', 'logs')
    const files = readdirSync(logs).filter((name) => name.endsWith('.jsonl'))
    return (await Promise.all(files.map((name) => readFile(join(logs, name), 'utf8')))).join('')
  }

  it('prints the line once per scope in the dry run and the sync, records it, and not on the next sync', async () => {
    const {home, project, user} = await upgraded()
    for (const run of [project, user]) {
      const preview = await run('--dry-run')
      expect(count(preview.output, UPGRADE)).toBe(1)
      const applied = await run()
      expect(applied.exitCode).toBe(0)
      expect(count(applied.output, UPGRADE)).toBe(1)
      expect((await reportOf(home)).notices).toEqual([UPGRADE])
      const next = await run()
      expect(next.exitCode).toBe(0)
      expect(next.output).not.toContain(UPGRADE)
      expect((await reportOf(home)).notices).toBeUndefined()
    }
  })

  it('a scheduled (silent) run prints nothing and writes the line to its log and report', async () => {
    const {home, project} = await upgraded()
    const scheduled = await project('--silent')
    expect(scheduled.exitCode).toBe(0)
    expect(scheduled.output).not.toContain(UPGRADE)
    expect(count(await logOf(home), UPGRADE)).toBe(1)
    expect((await reportOf(home)).notices).toEqual([UPGRADE])
  })

  it('never prints the line when the plan writes nothing for Codex', async () => {
    const dir = getDir()
    const source = join(dir, 'source')
    await writeSourceTree(source, {rules: {'style.md': '# Style\n'}})
    const rulesOnly = await setup(['claude-code', 'codex'], source)
    expect((await rulesOnly.project()).output).not.toContain(UPGRADE)
    const {proj, project} = await setup(['codex'])
    for (const file of SKILL_FILES) {
      await mkdir(join(proj, '.agents', 'skills', file, '..'), {recursive: true})
      await writeFile(join(proj, '.agents', 'skills', file), await readFile(join(FIXTURE, 'skills', file)))
    }
    const unchanged = await project('--dry-run')
    expect(unchanged.exitCode).toBe(0)
    expect(unchanged.output).not.toContain(UPGRADE)
  })
})
