import {describe, expect, it} from 'bun:test'

import {behindLink, splitLinkedEntries} from './linked'
import type {SyncState} from './state'

const entry = (hash: string) => ({hash, sourceName: 'team', baseline: 'installed' as const})

describe('0009-AC-6 splitLinkedEntries', () => {
  const state: SyncState = {
    lastSync: 'then',
    files: {
      '.agents/skills/deploy/SKILL.md': entry('a'),
      '.agents/skills/deploy/run.sh': entry('b'),
      '.agents/skillset/x.md': entry('c'),
      '.claude/skills/deploy/SKILL.md': entry('d'),
      'AGENTS.md': {...entry('e'), ownedKeys: {'block.rules': 'f'}},
    },
  }

  it('takes out every entry at or under a link, per link, and keeps the rest unchanged', () => {
    const {state: kept, linked} = splitLinkedEntries(state, ['.agents/skills', 'AGENTS.md', '.codex/agents'])
    expect(Object.keys(kept.files).sort()).toEqual(['.agents/skillset/x.md', '.claude/skills/deploy/SKILL.md'])
    expect(kept.lastSync).toBe('then')
    expect(linked).toEqual([
      {
        link: '.agents/skills',
        entries: {
          '.agents/skills/deploy/SKILL.md': entry('a'),
          '.agents/skills/deploy/run.sh': entry('b'),
        },
      },
      {link: 'AGENTS.md', entries: {'AGENTS.md': state.files['AGENTS.md']}},
    ])
    expect(Object.keys(state.files)).toHaveLength(5)
  })

  it('with nothing behind a link, returns the state itself', () => {
    expect(splitLinkedEntries(state, []).state).toBe(state)
    expect(splitLinkedEntries(state, ['.codex/agents'])).toEqual({state, linked: []})
    expect(splitLinkedEntries(state, ['.codex/agents']).state).toBe(state)
  })

  it('matches whole path segments only', () => {
    expect(behindLink('.agents/skills', '.agents/skills')).toBe(true)
    expect(behindLink('.agents/skills/a', '.agents/skills')).toBe(true)
    expect(behindLink('.agents/skillset', '.agents/skills')).toBe(false)
  })
})
