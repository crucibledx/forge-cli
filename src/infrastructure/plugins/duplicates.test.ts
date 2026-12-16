import {describe, expect, it} from 'bun:test'

import {findDuplicatePlugins} from './duplicates'

const bytes = (text: string) => new TextEncoder().encode(text)

describe('findDuplicatePlugins', () => {
  it('names a plugin already enabled from another marketplace', () => {
    const settings = [
      '\uFEFF{',
      '  // installed from the marketplace by hand',
      '  "enabledPlugins": {',
      '    "crucible-loop@factory-loop": true,',
      '    "other@factory-loop": true,',
      '    "hello@factory-loop": false,',
      '    "crucible-loop@crucible-forge-user": true,',
      '  },',
      '}',
    ].join('\n')
    expect(findDuplicatePlugins(bytes(settings), ['crucible-loop', 'hello'], 'crucible-forge-user')).toEqual([
      {plugin: 'crucible-loop', enabledKey: 'crucible-loop@factory-loop'},
    ])
  })

  it.each([
    ['a missing file', null],
    ['an unparsable file', '{"enabledPlugins": {'],
    ['no enabledPlugins', '{"model": "x"}'],
    ['a key without a marketplace', '{"enabledPlugins": {"crucible-loop": true}}'],
  ])('finds nothing in %s', (_, text) => {
    expect(findDuplicatePlugins(text === null ? null : bytes(text), ['crucible-loop'], 'crucible-forge-user')).toEqual(
      [],
    )
  })
})
