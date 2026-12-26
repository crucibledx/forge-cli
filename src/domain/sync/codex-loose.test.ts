import '../harnesses'

import {describe, expect, it} from 'bun:test'

import {getHarness} from '../harnesses'
import {
  CODEX_LOOSE_MESSAGES as L,
  codexLinkCandidates,
  codexListedTwiceLine,
  codexSkillLines,
  codexUpgradeLine,
  dropLinkedCodexTargets,
  linkKeptLines,
  movedCodexHome,
} from './codex-loose'
import type {SyncState} from './state'
import type {ResolvedTarget, SyncFileSummary} from './types'
import {SYNC_FILE_STATUSES as S} from './types'

const VALID = '---\nname: deploy\ndescription: Ship it\n---\n'
const target = (targetPath: string, content = VALID, harnessId = 'codex'): ResolvedTarget => ({
  sourcePath: targetPath,
  targetPath,
  content,
  harnessId,
  sourceName: 'team',
})
const state = (...paths: string[]): SyncState => ({
  lastSync: '',
  files: Object.fromEntries(paths.map((path) => [path, {hash: 'h', sourceName: 'team'}])),
})
const summary = (targetPath: string, status: SyncFileSummary['status'], harnessId = 'codex'): SyncFileSummary => ({
  targetPath,
  sourcePath: '',
  harnessId,
  status,
})
const harnesses = (...ids: string[]) => ids.map(getHarness)

describe('0009-AC-2 codexSkillLines', () => {
  it('warns once per skipped Codex skill, naming its folder under .agents/skills/, and not for valid ones', () => {
    const targets = [
      target('.agents/skills/deploy/SKILL.md'),
      target('.agents/skills/deploy/notes.md', '# not a skill file'),
      target('.agents/skills/team/review/SKILL.md', '# Review\n'),
      target('.agents/skills/bare/SKILL.md', '---\nname: bare\n---\n'),
      target('.factory/skills/other/SKILL.md', '# Droid only\n', 'droid'),
    ]
    expect(codexSkillLines(targets, false)).toEqual([
      L.skillSkipped('team/review', 'no frontmatter'),
      L.skillSkipped('bare', 'no description'),
    ])
    expect(codexSkillLines(targets, true)).toEqual(codexSkillLines(targets, false))
    expect(L.skillSkipped('bare', 'no description')).toBe(
      'skill bare: Codex skips it: no description; fix its SKILL.md',
    )
  })
})

describe('0009-AC-3 codexListedTwiceLine', () => {
  const skills = [target('.agents/skills/deploy/SKILL.md')]

  it('names Cursor and GitHub Copilot enabled with Codex, and the folder of the scope', () => {
    expect(codexListedTwiceLine(harnesses('codex', 'cursor'), skills, false)).toBe(
      'Codex: Cursor also read .agents/skills/; skills forge delivers to them are listed twice there',
    )
    expect(codexListedTwiceLine(harnesses('codex', 'copilot'), skills, true)).toBe(
      'Codex: GitHub Copilot also read ~/.agents/skills/; skills forge delivers to them are listed twice there',
    )
    expect(codexListedTwiceLine(harnesses('cursor', 'codex', 'copilot'), skills, false)).toBe(
      L.listedTwice('Cursor and GitHub Copilot', '.agents/skills/'),
    )
  })

  it('prints nothing for Codex alone, Codex with Droid, or a run with no Codex skills', () => {
    expect(codexListedTwiceLine(harnesses('codex'), skills, false)).toBeNull()
    expect(codexListedTwiceLine(harnesses('codex', 'droid'), skills, true)).toBeNull()
    expect(codexListedTwiceLine(harnesses('codex', 'cursor'), [], false)).toBeNull()
  })
})

describe('0009-AC-9 codexUpgradeLine', () => {
  const writes = [summary('.agents/skills/deploy/SKILL.md', S.NEW)]

  it('names the planned kinds while no tracked path is Codex', () => {
    expect(codexUpgradeLine(writes, state('.claude/skills/deploy/SKILL.md'), false)).toBe(
      'Codex: forge now also delivers skills to Codex (v0.12.0); see docs/codex.md',
    )
    expect(codexUpgradeLine([summary('.agents/skills/deploy/SKILL.md', S.UPDATE)], state(), true)).toBe(
      L.upgrade('skills'),
    )
  })

  it('prints nothing once a Codex path is tracked, or when the plan writes nothing for Codex', () => {
    expect(codexUpgradeLine(writes, state('.agents/skills/old/SKILL.md'), false)).toBeNull()
    expect(codexUpgradeLine([summary('.agents/skills/deploy/SKILL.md', S.NO_CHANGE)], state(), false)).toBeNull()
    expect(
      codexUpgradeLine([summary('.claude/skills/deploy/SKILL.md', S.NEW, 'claude-code')], state(), false),
    ).toBeNull()
    expect(codexUpgradeLine([], state(), false)).toBeNull()
  })
})

describe('0009-AC-6 Codex link candidates and dropped targets', () => {
  const codex = getHarness('codex')

  it('lists every folder on the way to a Codex destination, outermost first, at both scopes', () => {
    const expected = [
      {path: '.agents', kinds: ['skills']},
      {path: '.agents/skills', kinds: ['skills']},
    ]
    expect(codexLinkCandidates(codex, false)).toEqual(expected)
    expect(codexLinkCandidates(codex, true)).toEqual(expected)
  })

  it('drops only Codex targets through a link, with one line per link that dropped any', () => {
    const links = [
      {path: '.agents/skills', kinds: ['skills']},
      {path: '.codex/agents', kinds: ['agents']},
    ]
    const targets = [
      target('.agents/skills/deploy/SKILL.md'),
      target('.agents/skills/deploy/run.sh'),
      target('.claude/skills/deploy/SKILL.md', VALID, 'claude-code'),
      target('.agents/skillset/SKILL.md'),
    ]
    const project = dropLinkedCodexTargets(targets, links, false)
    expect(project.targets.map(({targetPath}) => targetPath)).toEqual([
      '.claude/skills/deploy/SKILL.md',
      '.agents/skillset/SKILL.md',
    ])
    expect(project.lines).toEqual([L.linkDropped('.agents/skills', 'skills')])
    expect(project.lines[0]).toBe(
      'Codex: .agents/skills is a symlink; forge does not write through it; skills are not delivered',
    )
    expect(dropLinkedCodexTargets(targets, links, true).lines).toEqual([L.linkDropped('~/.agents/skills', 'skills')])
    expect(dropLinkedCodexTargets(targets, [], false)).toEqual({targets, lines: []})
  })

  it('names the tracked entries a sync carries behind each link', () => {
    const linked = [{link: '.agents', entries: {'.agents/skills/a/SKILL.md': {hash: 'h', sourceName: 'team'}}}]
    expect(linkKeptLines(linked, [{path: '.agents', kinds: ['skills']}], true)).toEqual([
      'Codex: forge keeps 1 tracked items behind ~/.agents as they are until it is a real folder again',
    ])
    expect(linkKeptLines(linked, [{path: '.agents', kinds: ['rules'], file: true}], false)[0]).toEndWith(
      'until it is a real file again',
    )
  })
})

describe('0009-AC-5 movedCodexHome', () => {
  const tracked = (...paths: string[]): SyncState => ({
    lastSync: '',
    files: Object.fromEntries(
      paths.map((path) => [
        path,
        path.endsWith('AGENTS.md')
          ? {hash: 'h', sourceName: 'team', ownedKeys: {'block.rules': 'k'}}
          : {hash: 'h', sourceName: 'team'},
      ]),
    ),
  })
  const isNew = (folder: string) => folder === 'new'

  it('takes the earlier home from a block.rules entry outside the current home first', () => {
    const state = tracked('old/AGENTS.md', 'old/agents/a.toml', 'new/agents/b.toml', '.agents/skills/x/SKILL.md')
    expect(movedCodexHome(state, isNew, 'other')).toEqual({folder: 'old', count: 2})
  })

  it('else from the activation record when it is not the current home', () => {
    const state = tracked('old/agents/a.toml', 'old/agents/b.toml')
    expect(movedCodexHome(state, isNew, 'old')).toEqual({folder: 'old', count: 2})
    expect(movedCodexHome(state, isNew, 'new')).toBeNull()
    expect(movedCodexHome(tracked('new/AGENTS.md', 'old/agents/a.toml'), isNew, 'old')).toEqual({
      folder: 'old',
      count: 1,
    })
  })

  it('skips a block.rules entry in the current home for one in an earlier home', () => {
    expect(movedCodexHome(tracked('new/AGENTS.md', 'old/AGENTS.md', 'old/agents/a.toml'), isNew)).toEqual({
      folder: 'old',
      count: 2,
    })
  })

  it('names a known earlier home with nothing tracked under it, and is null without a source', () => {
    expect(movedCodexHome(tracked('.agents/skills/x/SKILL.md'), isNew, 'old')).toEqual({folder: 'old', count: 0})
    expect(movedCodexHome(tracked('old/agents/a.toml'), isNew)).toBeNull()
    expect(movedCodexHome(tracked('new/AGENTS.md', 'old/agents/a.toml'), isNew)).toBeNull()
  })

  it('words the line and the unusable-home line as spec 0009 §1 does', () => {
    expect(L.movedHome('old', 2)).toBe(
      'Codex: CODEX_HOME changed; forge keeps what it delivered under ~/old (2 tracked items); delete them by hand',
    )
    expect(L.unusableHome('~/gone', {kind: 'missing'})).toBe(
      'Codex: $CODEX_HOME (~/gone) is missing: create it or run codex once; agents and rules are not delivered',
    )
    expect(L.unusableHome('~/.factory/codex', {kind: 'inside', harness: 'Droid'})).toBe(
      "Codex: $CODEX_HOME (~/.factory/codex) is inside Droid's folder; agents and rules are not delivered",
    )
  })
})
