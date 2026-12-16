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
    [
      'a literal',
      `lastSync: |- # set by forge\n  ${T1}\nversion: '1'\n`,
      `lastSync: ${T2} # set by forge\nversion: '1'\n`,
    ],
    ['a folded', `lastSync: >\n  ${T1}\n\nversion: '1'\n`, `lastSync: ${T2}\n\nversion: '1'\n`],
    ['a tagged literal', `lastSync: !!str |\n  ${T1}\nversion: '1'`, `lastSync: !!str ${T2}\nversion: '1'`],
  ])('replaces %s block scalar and keeps its header comment and the line break before the next key', (_, text, out) => {
    expect(edit(text, T2).toString()).toBe(out)
  })

  it.each([
    ['a literal', `lastSync: |-\r\n  ${T1}\r\nversion: '1'\r\n`, `lastSync: ${T2}\r\nversion: '1'\r\n`],
    [
      'a commented literal',
      `lastSync: |- # at\r\n  ${T1}\r\nversion: '1'\r\n`,
      `lastSync: ${T2} # at\r\nversion: '1'\r\n`,
    ],
    ['a folded', `lastSync: >\r\n  ${T1}\r\nversion: '1'\r\n`, `lastSync: ${T2}\r\nversion: '1'\r\n`],
    [
      'a commented folded',
      `lastSync: >- # at\r\n  ${T1}\r\nversion: '1'\r\n`,
      `lastSync: ${T2} # at\r\nversion: '1'\r\n`,
    ],
  ])('keeps the CRLF line break after %s block scalar', (_, text, out) => {
    expect(edit(text, T2).toString()).toBe(out)
  })

  it.each([
    ['ends with a line break', "version: '1'\r\nharnesses: []\r\n"],
    ['does not end with a line break', "version: '1'\r\nharnesses: []"],
  ])('appends with CRLF to a CRLF file that %s', (_, text) => {
    expect(edit(text).toString()).toBe(`${text.replace(/(\r\n)?$/, '\r\n')}lastSync: ${T1}\r\n`)
  })

  it.each([
    ['an explicit first key', "? version\n: '1'\nharnesses: []\n"],
    ['an anchored first key', "&v version: '1'\nharnesses: []\n"],
    ['a tagged first key', "!!str version: '1'\nharnesses: []\n"],
    ['a tagged mapping', "--- !!map\nversion: '1'\nharnesses: []\n"],
  ])('appends at the mapping indentation after %s', (_, text) => {
    expect(edit(text).toString()).toBe(`${text}lastSync: ${T1}\n`)
  })

  it.each([
    ['appended', "%YAML 1.1\n---\nversion: '1'\n", `%YAML 1.1\n---\nversion: '1'\nlastSync: "${T1}"\n`],
    [
      'replaced',
      `%YAML 1.1\n---\nlastSync: '${T2}' # when\nversion: '1'\n`,
      `%YAML 1.1\n---\nlastSync: "${T1}" # when\nversion: '1'\n`,
    ],
  ])('quotes the timestamp it %s so a YAML 1.1 document reads it back as a string', (_, text, out) => {
    const result = edit(text).toString()
    expect(result).toBe(out)
    expect(parse(result).lastSync).toBe(T1)
  })

  it.each([
    ['a missing file', null],
    ['a flow mapping', "{version: '1', harnesses: []}\n"],
    ['a document end marker', "version: '1'\n...\n"],
    ['a commented document end marker', "version: '1'\n... # end of config\n"],
    ['a non-scalar lastSync', "version: '1'\nlastSync: {at: x}\n"],
    ['an edit that would change another value', `lastSync: &at ${T2}\nversion: '1'\nalso: *at\n`],
  ])('falls back to the full serialization for %s', (_, text) => {
    const result = edit(text).toString()
    expect(result.startsWith(CONFIG_HEADER)).toBe(true)
    expect(parse(result).lastSync).toBe(T1)
  })
})
