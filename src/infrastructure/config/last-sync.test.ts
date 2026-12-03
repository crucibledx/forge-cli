import {describe, expect, it} from 'bun:test'
import {parse} from 'yaml'

import type {ProjectConfig} from '@domain/config/types'

import {configWithLastSync} from './last-sync'
import {CONFIG_HEADER} from './writer'

const config: ProjectConfig = {
  version: '1',
  sources: [{name: 'team', type: 'local', path: 'upstream'}],
  harnesses: [{id: 'claude-code', enabled: true}],
}
const T1 = '2026-12-03T10:00:00.000Z'
const T2 = '2026-12-04T11:30:00.000Z'
const HAND_WRITTEN = [
  '# My forge config, kept in dotfiles',
  "version: '1'",
  'sources:',
  '  - {name: team, type: local, path: upstream} # trailing comment',
  'harnesses:',
  '  - id: claude-code',
  '    enabled: true',
  '',
].join('\n')
const edit = (text: string | Uint8Array | null, lastSync = T1) =>
  configWithLastSync(typeof text === 'string' ? Buffer.from(text) : text, config, lastSync)

describe('configWithLastSync', () => {
  it('appends lastSync and keeps every other byte: comments, key order, flow style, no header', () => {
    expect(edit(HAND_WRITTEN).toString()).toBe(`${HAND_WRITTEN}lastSync: ${T1}\n`)
  })

  it('replaces only the value of an existing lastSync', () => {
    const synced = edit(HAND_WRITTEN).toString()
    const moved = synced
      .replace(`lastSync: ${T1}\n`, '')
      .replace("version: '1'\n", `version: '1'\nlastSync: ${T1} # when\n`)
    expect(edit(moved, T2).toString()).toBe(moved.replace(T1, T2))
    expect(parse(edit(moved, T2).toString()).lastSync).toBe(T2)
  })

  it('adds a line break before appending to a file without a trailing newline', () => {
    expect(edit(HAND_WRITTEN.trimEnd()).toString()).toBe(`${HAND_WRITTEN}lastSync: ${T1}\n`)
  })

  it('appends at the indentation of an indented top-level mapping', () => {
    expect(edit("  version: '1'\n  harnesses: []\n").toString()).toBe(
      `  version: '1'\n  harnesses: []\n  lastSync: ${T1}\n`,
    )
  })

  it('renames a canonical assistants key as the first forge write does', () => {
    const text = HAND_WRITTEN.replace('harnesses:', 'assistants:')
    expect(edit(text).toString()).toBe(`${HAND_WRITTEN}lastSync: ${T1}\n`)
  })

  it('keeps comment bytes that are not valid UTF-8', () => {
    const bytes = Buffer.concat([Buffer.from('# caf'), Buffer.from([0xe9]), Buffer.from(`\n${HAND_WRITTEN}`)])
    expect(edit(bytes)).toEqual(Buffer.concat([bytes, Buffer.from(`lastSync: ${T1}\n`)]))
  })

  it.each([
    ['a missing file', null],
    ['a flow mapping', "{version: '1', harnesses: []}\n"],
    ['a document end marker', "version: '1'\n...\n"],
    ['a non-scalar lastSync', "version: '1'\nlastSync: {at: x}\n"],
  ])('falls back to the full serialization for %s', (_, text) => {
    const result = edit(text).toString()
    expect(result.startsWith(CONFIG_HEADER)).toBe(true)
    expect(parse(result).lastSync).toBe(T1)
  })
})
