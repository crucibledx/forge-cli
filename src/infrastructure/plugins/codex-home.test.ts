import {mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

import {afterEach, beforeEach, describe, expect, it} from 'bun:test'

import {getAllHarnesses} from '@domain/harnesses'

import {findLinkedPaths} from '../fs/linked'
import {codexHomeDestination} from './codex-state'

const others = getAllHarnesses().filter(({id}) => id !== 'codex')
const linkType = process.platform === 'win32' ? 'junction' : 'dir'
let dir: string
let home: string

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'forge-codex-home-')))
  home = join(dir, 'home')
  await mkdir(join(home, '.codex'), {recursive: true})
})
afterEach(() => rm(dir, {recursive: true, force: true}))

const destination = (CODEX_HOME?: string, cwd = home) => codexHomeDestination({CODEX_HOME}, home, cwd, others)

describe('0009-AC-4 codexHomeDestination', () => {
  it('uses ~/.codex when CODEX_HOME is unset', async () => {
    expect(await destination()).toEqual({path: join(home, '.codex'), relative: '.codex', problem: null})
  })

  it('resolves a relative CODEX_HOME against the working directory', async () => {
    await mkdir(join(home, 'proj', 'codex'), {recursive: true})
    expect((await destination('codex', join(home, 'proj'))).relative).toBe('proj/codex')
  })

  it('follows a symlink to its real folder inside the home and tracks that home-relative', async () => {
    await mkdir(join(home, 'tools', 'codex'), {recursive: true})
    await symlink(join(home, 'tools', 'codex'), join(home, 'codex-link'), linkType)
    expect(await destination(join(home, 'codex-link'))).toEqual({
      path: join(home, 'codex-link'),
      relative: 'tools/codex',
      problem: null,
    })
  })

  it('rejects a link that leads outside the home', async () => {
    await mkdir(join(dir, 'outside'))
    await symlink(join(dir, 'outside'), join(home, 'codex-link'), linkType)
    expect((await destination(join(home, 'codex-link'))).problem).toEqual({kind: 'outside'})
  })

  it.each([
    ['missing', 'gone', {kind: 'missing'}],
    ['the home itself', '.', {kind: 'home'}],
    ['inside ~/.factory', '.factory/codex', {kind: 'inside', harness: 'Droid'}],
  ])('reports a home that is %s', async (_, relative, problem) => {
    await mkdir(join(home, '.factory', 'codex'), {recursive: true})
    expect(await destination(join(home, relative))).toMatchObject({relative: null, problem})
  })

  it('reports a file as missing', async () => {
    await writeFile(join(home, 'codex-file'), '')
    expect((await destination(join(home, 'codex-file'))).problem).toEqual({kind: 'missing'})
  })
})

describe('0009-AC-6 findLinkedPaths', () => {
  const candidates = [{path: '.agents'}, {path: '.agents/skills'}]

  it('finds a linked inner folder and skips paths that do not exist', async () => {
    await mkdir(join(home, '.agents'))
    await mkdir(join(dir, 'elsewhere'))
    await symlink(join(dir, 'elsewhere'), join(home, '.agents', 'skills'), linkType)
    expect(await findLinkedPaths(home, candidates)).toEqual([{path: '.agents/skills'}])
    expect(await findLinkedPaths(join(home, 'nothing'), candidates)).toEqual([])
  })

  it('reports only the outermost link', async () => {
    await mkdir(join(dir, 'elsewhere', 'skills'), {recursive: true})
    await symlink(join(dir, 'elsewhere'), join(home, '.agents'), linkType)
    expect(await findLinkedPaths(home, candidates)).toEqual([{path: '.agents'}])
  })
})
