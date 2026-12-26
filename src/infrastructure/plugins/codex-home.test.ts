import {chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

import {afterEach, beforeEach, describe, expect, it} from 'bun:test'

import {getAllHarnesses} from '@domain/harnesses'

import {codexHomeDestination, homeRelative, withoutLongPathPrefix} from './codex-state'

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

  it.skipIf(process.platform === 'win32')('reports a symlink loop as missing', async () => {
    await symlink(join(home, 'loop'), join(home, 'loop'))
    expect((await destination(join(home, 'loop'))).problem).toEqual({kind: 'missing'})
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'reports a home under an unreadable folder as missing',
    async () => {
      await mkdir(join(home, 'locked', 'codex'), {recursive: true})
      await chmod(join(home, 'locked'), 0o000)
      try {
        expect((await destination(join(home, 'locked', 'codex'))).problem).toEqual({kind: 'missing'})
      } finally {
        await chmod(join(home, 'locked'), 0o755)
      }
    },
  )
})

describe('0009-AC-5 homeRelative', () => {
  it('gives a portable path inside the home, an empty one for the home and null outside', async () => {
    expect(await homeRelative(join(home, 'tools', 'codex'), home)).toBe('tools/codex')
    expect(await homeRelative(home, home)).toBe('')
    expect(await homeRelative(join(dir, 'outside'), home)).toBeNull()
    expect(await homeRelative(join(home, '..home'), home)).toBe('..home')
  })

  it('matches a path under the real home when the home is given through a link', async () => {
    await symlink(home, join(dir, 'home-link'), linkType)
    expect(await homeRelative(join(home, '.codex'), join(dir, 'home-link'))).toBe('.codex')
  })

  it('follows a recorded home that is a link only when asked', async () => {
    await mkdir(join(home, 'tools', 'codex'), {recursive: true})
    await symlink(join(home, 'tools', 'codex'), join(home, 'codex-link'), linkType)
    expect(await homeRelative(join(home, 'codex-link'), home)).toBe('codex-link')
    expect(await homeRelative(join(home, 'codex-link'), home, true)).toBe('tools/codex')
  })
})

describe('withoutLongPathPrefix', () => {
  it.each([
    ['\\\\?\\C:\\Users\\me\\.codex', 'C:\\Users\\me\\.codex'],
    ['\\\\?\\UNC\\server\\share\\me', '\\\\server\\share\\me'],
    ['C:\\Users\\me', 'C:\\Users\\me'],
    ['/home/me/.codex', '/home/me/.codex'],
  ])('%s -> %s', (path, expected) => {
    expect(withoutLongPathPrefix(path)).toBe(expected)
  })
})
