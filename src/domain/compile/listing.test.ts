import {describe, expect, it} from 'bun:test'

import {getHarness} from '../harnesses'
import {foreignListingDirs, listingEntry, listingUsage, pluginListingEntries} from './listing'

const md = (text: string) => new TextEncoder().encode(text)
const file = (path: string, text: string) => ({path, content: md(text)})

describe('listing entry cost (spec 0005 §4)', () => {
  it('costs a Droid skill as name + 3 + description', () => {
    const entry = listingEntry('droid', {
      kind: 'skill',
      name: 'dir',
      content: md('---\nname: lint\ndescription: Run the linter.\n---\nbody'),
    })
    expect(entry).toEqual({listing: 'skills', name: 'lint', cost: 4 + 3 + 15})
  })

  it('costs a Droid droid as name + 25 + description', () => {
    const entry = listingEntry('droid', {kind: 'agent', name: 'rev', content: md('---\ndescription: Reviews.\n---\n')})
    expect(entry).toEqual({listing: 'agents', name: 'rev', cost: 3 + 25 + 8})
  })

  it('costs a Claude Code plugin skill as plugin:name + 4 + description + when_to_use, loose ones unqualified', () => {
    const content = md('---\nname: lint\ndescription: Lints.\nwhen_to_use: Before a commit.\n---\n')
    expect(listingEntry('claude-code', {kind: 'skill', name: 'lint', content}, 'tools')?.cost).toBe(10 + 4 + 6 + 16)
    expect(listingEntry('claude-code', {kind: 'skill', name: 'lint', content})?.cost).toBe(4 + 4 + 6 + 16)
  })

  it('charges Claude Code the first non-empty body line when a skill or command has no description', () => {
    expect(
      listingEntry('claude-code', {kind: 'command', name: 'go', content: md('\n  Review the changes.\nMore.')}),
    ).toEqual({
      listing: 'skills',
      name: 'go',
      cost: 2 + 4 + 19,
    })
    const loose = md('---\nname: lint\n---\n\nLint the code.\n')
    expect(listingEntry('claude-code', {kind: 'skill', name: 'lint', content: loose})?.cost).toBe(4 + 4 + 14)
    // Droid has no such fallback; compile's normalize pass fills the description of forge's own skills.
    expect(listingEntry('droid', {kind: 'skill', name: 'lint', content: loose})?.cost).toBe(4 + 3)
  })

  it('counts characters, not bytes, and falls back to the directory name', () => {
    expect(
      listingEntry('droid', {kind: 'skill', name: 'été', content: md('---\ndescription: café\n---\n')})?.cost,
    ).toBe(3 + 3 + 4)
  })

  it('skips entries the harness does not list', () => {
    const hidden = md('---\nname: x\ndescription: d\ndisable-model-invocation: true\n---\n')
    expect(listingEntry('droid', {kind: 'skill', name: 'x', content: hidden})).toBeNull()
    expect(listingEntry('droid', {kind: 'command', name: 'x', content: md('')})).toBeNull()
    expect(listingEntry('claude-code', {kind: 'rule', name: 'x', content: md('')})).toBeNull()
  })

  it('applies the hide flag and the name override only to the kinds that honor them', () => {
    const hidden = md('---\nname: x\ndescription: d\ndisable-model-invocation: true\n---\n')
    expect(listingEntry('claude-code', {kind: 'command', name: 'x', content: hidden})).toBeNull()
    // Agents have no hide flag, so the harness still lists them.
    expect(listingEntry('claude-code', {kind: 'agent', name: 'x', content: hidden})?.cost).toBe(1 + 4 + 1)
    expect(listingEntry('droid', {kind: 'agent', name: 'x', content: hidden})?.cost).toBe(1 + 25 + 1)
    // Claude Code commands are named by their file; `name` is ignored.
    const named = md('---\nname: a-much-longer-name\ndescription: d\n---\n')
    expect(listingEntry('claude-code', {kind: 'command', name: 'go', content: named})).toMatchObject({name: 'go'})
    expect(listingEntry('claude-code', {kind: 'skill', name: 'go', content: named})).toMatchObject({
      name: 'a-much-longer-name',
    })
  })
})

describe('pluginListingEntries', () => {
  it('reads skills, commands and agents from the canonical plugin tree only', () => {
    const files = [
      file('skills/a/SKILL.md', '---\ndescription: A.\n---\n'),
      file('skills/a/notes.md', 'not an entry'),
      file('commands/c.md', '---\ndescription: C.\n---\n'),
      file('agents/r.md', '---\ndescription: R.\n---\n'),
      file('.claude-plugin/plugin.json', '{}'),
    ]
    expect(pluginListingEntries('droid', 'p', files)).toEqual([
      {listing: 'skills', name: 'a', cost: 1 + 3 + 2},
      {listing: 'agents', name: 'r', cost: 1 + 25 + 2},
    ])
    expect(pluginListingEntries('claude-code', 'p', files).map((entry) => [entry.listing, entry.cost])).toEqual([
      ['skills', 3 + 4 + 2],
      ['skills', 3 + 4 + 2],
      ['agents', 3 + 4 + 2],
    ])
  })
})

describe('listingUsage', () => {
  it('adds the foreign estimate to forge share against the measured cap', () => {
    const forge = [{listing: 'skills' as const, name: 'a', cost: 9_000}]
    const foreign = [{listing: 'skills' as const, name: 'b', cost: 6_001}]
    const [skills, droids] = listingUsage('droid', forge, foreign)
    expect(skills).toEqual({
      listing: 'skills',
      label: 'skills',
      forge: {chars: 9_000, entries: 1},
      foreign: {chars: 6_001, entries: 1},
      measuredCap: 15_000,
      overCap: true,
    })
    expect(droids.overCap).toBe(false)
    expect(listingUsage('droid', forge)[0]).toMatchObject({foreign: null, overCap: false})
    expect(listingUsage('claude-code', [...forge, ...forge], foreign).every((usage) => !usage.overCap)).toBe(true)
  })
})

describe('foreignListingDirs', () => {
  it('reads project and user directories in project scope, user ones in user scope', () => {
    expect(foreignListingDirs(getHarness('droid'), 'project')).toEqual([
      {kind: 'skill', path: '.factory/skills/', nested: false},
      {kind: 'skill', path: '~/.factory/skills/', nested: false},
      {kind: 'agent', path: '.factory/droids/', nested: false},
      {kind: 'agent', path: '~/.factory/droids/', nested: false},
    ])
    // Claude Code scans its command and agent directories recursively; skills stay one level deep.
    expect(foreignListingDirs(getHarness('claude-code'), 'user').map((dir) => [dir.path, dir.nested])).toEqual([
      ['~/.claude/skills/', false],
      ['~/.claude/commands/', true],
      ['~/.claude/agents/', true],
    ])
    expect(foreignListingDirs(getHarness('cursor'), 'project')).toEqual([])
  })
})
