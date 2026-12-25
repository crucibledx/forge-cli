import '../harnesses'

import {describe, expect, it} from 'bun:test'

import {getHarness} from '../harnesses'
import {CODEX_LOOSE_MESSAGES as L, codexListedTwiceLine, codexSkillLines, codexUpgradeLine} from './codex-loose'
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
