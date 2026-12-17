import {describe, expect, it} from 'bun:test'

import {findDuplicatePlugins} from './duplicates'

const bytes = (text: string) => new TextEncoder().encode(text)
const layer = (file: string, text: string | null) => ({file, content: text === null ? null : bytes(text)})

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
    const layers = [layer('~/.factory/settings.json', settings)]
    expect(
      findDuplicatePlugins(layers, ['crucible-loop', 'hello'], 'crucible-forge-user', '~/.factory/settings.json'),
    ).toEqual([
      {
        plugin: 'crucible-loop',
        enabledKey: 'crucible-loop@factory-loop',
        file: '~/.factory/settings.json',
        forgeEnabled: true,
      },
    ])
  })

  it('merges layers so a later file overrides an earlier one, naming the file whose value wins', () => {
    const layers = [
      layer('~/.claude/settings.json', '{"enabledPlugins": {"a@m": true, "b@m": true, "c@m": false}}'),
      layer('.claude/settings.json', '{"enabledPlugins": {"b@m": false, "c@m": true, "d@m": "yes"}}'),
      layer('.claude/settings.local.json', '{"enabledPlugins": {"a@m": true, "d@m": true}}'),
    ]
    expect(
      findDuplicatePlugins(layers, ['a', 'b', 'c', 'd'], 'crucible-forge-0123456789ab', '.claude/settings.local.json'),
    ).toEqual([
      {plugin: 'a', enabledKey: 'a@m', file: '.claude/settings.local.json', forgeEnabled: false},
      {plugin: 'c', enabledKey: 'c@m', file: '.claude/settings.json', forgeEnabled: false},
      {plugin: 'd', enabledKey: 'd@m', file: '.claude/settings.local.json', forgeEnabled: false},
    ])
  })

  it('skips a missing or unparsable layer without losing the others', () => {
    const layers = [
      layer('~/.claude/settings.json', '{"enabledPlugins": {"a@m": true}}'),
      layer('.claude/settings.json', '{"enabledPlugins": {"a@m": false'),
      layer('.claude/settings.local.json', null),
    ]
    expect(findDuplicatePlugins(layers, ['a'], 'crucible-forge-user', '~/.claude/settings.json')).toEqual([
      {plugin: 'a', enabledKey: 'a@m', file: '~/.claude/settings.json', forgeEnabled: false},
    ])
  })

  it("reports whether the merged layers already enable forge's own key", () => {
    const layers = [
      layer('~/.factory/settings.json', '{"enabledPlugins": {"a@m": true, "b@m": true, "a@f": true, "b@f": true}}'),
      layer('.factory/settings.local.json', '{"enabledPlugins": {"b@f": false}}'),
    ]
    expect(findDuplicatePlugins(layers, ['a', 'b'], 'f', '.factory/settings.local.json')).toEqual([
      {plugin: 'a', enabledKey: 'a@m', file: '~/.factory/settings.json', forgeEnabled: true},
      {plugin: 'b', enabledKey: 'b@m', file: '~/.factory/settings.json', forgeEnabled: false},
    ])
  })

  it("skips a plugin whose forge key a layer above forge's own file keeps off, as no second copy loads", () => {
    const layers = [
      layer('~/.factory/settings.json', '{"enabledPlugins": {"a@m": true, "b@m": true, "c@m": true, "a@f": true}}'),
      layer('~/.factory/settings.local.json', '{"enabledPlugins": {"a@f": false, "b@f": false, "c@f": true}}'),
    ]
    expect(findDuplicatePlugins(layers, ['a', 'b', 'c'], 'f', '~/.factory/settings.json')).toEqual([
      {plugin: 'c', enabledKey: 'c@m', file: '~/.factory/settings.json', forgeEnabled: true},
    ])
    // Written into the top layer, forge's key wins over every false below it.
    expect(findDuplicatePlugins(layers, ['a', 'b'], 'f', '~/.factory/settings.local.json')).toEqual([
      {plugin: 'a', enabledKey: 'a@m', file: '~/.factory/settings.json', forgeEnabled: false},
      {plugin: 'b', enabledKey: 'b@m', file: '~/.factory/settings.json', forgeEnabled: false},
    ])
  })

  it.each([
    ['a missing file', null],
    ['an unparsable file', '{"enabledPlugins": {'],
    ['no enabledPlugins', '{"model": "x"}'],
    ['a key without a marketplace', '{"enabledPlugins": {"crucible-loop": true}}'],
  ])('finds nothing in %s', (_, text) => {
    expect(
      findDuplicatePlugins([layer('settings.json', text)], ['crucible-loop'], 'crucible-forge-user', 'settings.json'),
    ).toEqual([])
  })
})
