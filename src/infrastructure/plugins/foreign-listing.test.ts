import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {snapshot} from '@test-helpers/snapshot'
import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {readListingSources} from './foreign-listing'

const getDir = useTmpDir('forge-foreign-listing')

describe('readListingSources (spec 0005 §4 foreign listing)', () => {
  it('reads skill directories and markdown files read-only, skipping what is missing or not an entry', async () => {
    const dir = getDir()
    const home = join(dir, 'home')
    await mkdir(join(home, '.factory', 'skills', 'mine'), {recursive: true})
    await writeFile(join(home, '.factory', 'skills', 'mine', 'SKILL.md'), 'skill')
    await mkdir(join(home, '.factory', 'skills', 'empty'), {recursive: true})
    await mkdir(join(dir, 'proj', '.factory', 'droids'), {recursive: true})
    await writeFile(join(dir, 'proj', '.factory', 'droids', 'rev.md'), 'droid')
    await writeFile(join(dir, 'proj', '.factory', 'droids', 'notes.txt'), 'ignored')
    const before = await snapshot(dir)

    const sources = await readListingSources(
      [
        {kind: 'skill', path: '.factory/skills/'},
        {kind: 'skill', path: '~/.factory/skills/'},
        {kind: 'agent', path: '.factory/droids/'},
      ],
      {root: join(dir, 'proj'), home},
    )
    expect(sources.map(({kind, name, content}) => [kind, name, Buffer.from(content).toString()])).toEqual([
      ['skill', 'mine', 'skill'],
      ['agent', 'rev', 'droid'],
    ])
    expect(await snapshot(dir)).toEqual(before)
  })

  it('reads a directory reached from both the project and home once', async () => {
    const dir = getDir()
    await mkdir(join(dir, '.claude', 'skills', 'a'), {recursive: true})
    await writeFile(join(dir, '.claude', 'skills', 'a', 'SKILL.md'), 'a')
    const sources = await readListingSources(
      [
        {kind: 'skill', path: '.claude/skills/'},
        {kind: 'skill', path: '~/.claude/skills/'},
      ],
      {root: dir, home: dir},
    )
    expect(sources.map((source) => source.name)).toEqual(['a'])
  })
})
