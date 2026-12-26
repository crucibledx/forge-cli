import {mkdir, mkdtemp, realpath, rm, symlink} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

import {afterEach, beforeEach, describe, expect, it} from 'bun:test'

import {findLinkedPaths} from './linked'

const linkType = process.platform === 'win32' ? 'junction' : 'dir'
let dir: string
let home: string

beforeEach(async () => {
  dir = await realpath(await mkdtemp(join(tmpdir(), 'forge-linked-')))
  home = join(dir, 'home')
  await mkdir(home)
})
afterEach(() => rm(dir, {recursive: true, force: true}))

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
