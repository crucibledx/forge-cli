import {describe, expect, it} from 'bun:test'

import {claudeCode} from '../harnesses/claude-code'
import {codex} from '../harnesses/codex'
import {droid} from '../harnesses/droid'
import {findUnmatched} from './unmatched'

const unmatched = (paths: string[], resolved: string[] = [], canonical = true) =>
  findUnmatched(paths, new Set(resolved), [droid], canonical)

describe('findUnmatched', () => {
  it('names files in folders that resolved to no target', () => {
    expect(unmatched(['droids/b.md', 'droids/a.md', 'notes/x.md'])).toEqual([
      'droids/a.md',
      'droids/b.md',
      'notes/x.md',
    ])
  })

  it('names files in an enabled harness folder that match no harness location', () => {
    expect(unmatched(['.factory/agents/a.md', '.factory/skills/s/SKILL.md'], ['.factory/skills/s/SKILL.md'])).toEqual([
      '.factory/agents/a.md',
    ])
  })

  it('leaves out resolved files, root files and folders of harnesses that are not enabled', () => {
    expect(unmatched(['skills/s/SKILL.md', 'README.md', '.claude/agents/a.md'], ['skills/s/SKILL.md'])).toEqual([])
    expect(findUnmatched(['.claude/agents/x/a.md'], new Set(), [droid, claudeCode], true)).toEqual([
      '.claude/agents/x/a.md',
    ])
  })

  it('leaves canonical folders to the not-delivered report, unless the source is read as pre-structured', () => {
    expect(unmatched(['rules/r.md'])).toEqual([])
    expect(unmatched(['rules/r.md'], [], false)).toEqual(['rules/r.md'])
  })
})

describe('0009-AC-7 Codex folders', () => {
  it('ignores other .agents/ files, lists an unresolved one in .agents/skills/, and leaves it out when Codex is off', () => {
    const paths = ['.agents/plugins/marketplace.json', '.agents/README.md', '.agents/skills/s/SKILL.md']
    expect(findUnmatched(paths, new Set(), [codex], false)).toEqual(['.agents/skills/s/SKILL.md'])
    expect(findUnmatched(paths, new Set(['.agents/skills/s/SKILL.md']), [codex], false)).toEqual([])
    expect(findUnmatched(paths, new Set(), [droid], false)).toEqual([])
  })
})
