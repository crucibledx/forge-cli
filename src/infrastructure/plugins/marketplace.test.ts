import {describe, expect, it} from 'bun:test'

import type {PluginLockEntry} from '@domain/plugins'

import {CODEX_CATALOG, codexRoot, marketplaceCatalog, marketplaceName} from './marketplace'

const entry = (name: string, version: string): PluginLockEntry => ({
  name,
  version,
  source: {type: 'local', path: '/x'},
  contentHash: 'a'.repeat(64),
  outputs: {droid: 'b'.repeat(64)},
})

describe('marketplaceName', () => {
  it('names the user cache root crucible-forge-user and each project by its canonical root', () => {
    expect(marketplaceName('user', '/any/root')).toBe('crucible-forge-user')
    const a = marketplaceName('project', '/home/forge/project-a')
    const b = marketplaceName('project', '/home/forge/project-b')
    expect(a).toMatch(/^crucible-forge-[a-f0-9]{12}$/)
    expect(b).toMatch(/^crucible-forge-[a-f0-9]{12}$/)
    expect(a).not.toBe(b)
    expect(marketplaceName('project', '/home/forge/project-a')).toBe(a)
  })
})

describe('marketplaceCatalog', () => {
  it('lists one relative-path entry per plugin delivered to the harness', () => {
    const catalog = JSON.parse(marketplaceCatalog('crucible-forge-user', 'droid', [entry('hello', '1.0.0')]))
    expect(catalog).toEqual({
      name: 'crucible-forge-user',
      owner: {name: 'Crucible Forge'},
      plugins: [{name: 'hello', version: '1.0.0', source: './hello/1.0.0/droid'}],
    })
  })

  it('writes an empty catalog when nothing is delivered to the harness', () => {
    expect(JSON.parse(marketplaceCatalog('m', 'claude-code', [])).plugins).toEqual([])
  })
})

describe('0008-AC-7 codexRoot (spec 0008 §5)', () => {
  const text = (content: Uint8Array) => new TextDecoder().decode(content)
  const tree = (label: string) => [
    {path: '.codex-plugin/plugin.json', content: new TextEncoder().encode(`{"name": "${label}"}\n`)},
    {path: 'hooks/check.sh', content: new TextEncoder().encode('#!/bin/sh\n'), executable: true},
  ]

  it('writes the catalog in the spec shape and a byte copy of each tree at <name>/<version>/', () => {
    const files = codexRoot([
      {entry: entry('hello', '1.0.0'), tree: tree('hello')},
      {entry: entry('zeta', '0.0.0+content-0123456789ab'), tree: tree('zeta')},
    ])
    expect(files.map((file) => file.path)).toEqual([
      CODEX_CATALOG,
      'hello/1.0.0/.codex-plugin/plugin.json',
      'hello/1.0.0/hooks/check.sh',
      'zeta/0.0.0+content-0123456789ab/.codex-plugin/plugin.json',
      'zeta/0.0.0+content-0123456789ab/hooks/check.sh',
    ])
    expect(text(files[0].content)).toBe(
      JSON.stringify(
        {
          name: 'crucible-forge-user',
          interface: {displayName: 'Crucible Forge'},
          plugins: [
            {name: 'hello', source: {source: 'local', path: './hello/1.0.0'}},
            {name: 'zeta', source: {source: 'local', path: './zeta/0.0.0+content-0123456789ab'}},
          ],
        },
        null,
        2,
      ) + '\n',
    )
    expect(files[2]).toEqual({...tree('hello')[1], path: 'hello/1.0.0/hooks/check.sh'})
  })

  it('lists no plugin when none is delivered', () => {
    const files = codexRoot([])
    expect(files.map((file) => file.path)).toEqual([CODEX_CATALOG])
    expect(JSON.parse(text(files[0].content)).plugins).toEqual([])
  })
})
