import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {describe, expect, it} from 'bun:test'

import {getAllHarnesses} from '@domain/harnesses'

import {CommandError} from '../types'
import {parseHarnessFlag, parseSourceFlag} from './flags'

const getDir = useTmpDir('init_flags')

describe('parseHarnessFlag', () => {
  it('enables each listed harness once, in the order given', () => {
    expect(parseHarnessFlag(' droid, claude-code ,droid', getAllHarnesses())).toEqual([
      {id: 'droid', enabled: true},
      {id: 'claude-code', enabled: true},
    ])
  })

  it.each(['nope', 'droid,nope', ' , '])('rejects %p, naming the available harnesses', (value) => {
    const run = () => parseHarnessFlag(value, getAllHarnesses())
    expect(run).toThrow(CommandError)
    try {
      run()
    } catch (error) {
      expect((error as CommandError).suggestion).toContain('claude-code')
    }
  })
})

describe('parseSourceFlag', () => {
  it('reads an existing directory as a local source, kept as written', async () => {
    const dir = join(getDir(), 'skills')
    await mkdir(dir, {recursive: true})
    expect(parseSourceFlag(dir)).toEqual({name: 'default', type: 'local', path: dir})
  })

  it.each([
    'https://github.com/org/ai-configs.git',
    'http://git.internal/org/ai-configs.git',
    'git://github.com/org/ai-configs.git',
    'ssh://git@github.com/org/ai-configs.git',
    'file:///srv/git/ai-configs.git',
    'git@github.com:org/ai-configs.git',
  ])('reads %s as a git source on main', (url) => {
    expect(parseSourceFlag(url)).toEqual({name: 'default', type: 'git', url, branch: 'main'})
  })

  it.each([
    '',
    './does-not-exist',
    'org/ai-configs',
    '--upload-pack=x',
    '-c x@y:z',
    'nonsense://host/repo',
    'ext::sh -c touch% /tmp/x',
    'ftp://host/repo.git',
  ])('rejects %p as neither a directory nor a git URL', (value) => {
    expect(() => parseSourceFlag(value)).toThrow(CommandError)
  })
})
