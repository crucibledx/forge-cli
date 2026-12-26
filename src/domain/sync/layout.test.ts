import '../harnesses/claude-code'
import '../harnesses/cursor'
import '../harnesses/windsurf'
import '../harnesses/copilot'
import '../harnesses/cline'
import '../harnesses/codex'

import {describe, expect, it} from 'bun:test'

import {detectSourceLayout, getHarnessDirMap, partitionByLayout, SOURCE_LAYOUTS} from './layout'
import type {SourceFile} from './types'

function files(...paths: string[]): SourceFile[] {
  return paths.map((p) => ({relativePath: p, content: `content of ${p}`}))
}

describe('detectSourceLayout', () => {
  it('returns canonical for standard layout', () => {
    expect(detectSourceLayout(files('rules/api.md', 'skills/deploy.md'))).toBe(SOURCE_LAYOUTS.CANONICAL)
  })

  it('returns pre-structured when .claude/ found', () => {
    expect(detectSourceLayout(files('.claude/rules/api.md'))).toBe(SOURCE_LAYOUTS.PRE_STRUCTURED)
  })

  it('returns pre-structured when .cursor/ found', () => {
    expect(detectSourceLayout(files('.cursor/rules/api.mdc'))).toBe(SOURCE_LAYOUTS.PRE_STRUCTURED)
  })

  it('returns pre-structured when .windsurf/ found', () => {
    expect(detectSourceLayout(files('.windsurf/rules/api.md'))).toBe(SOURCE_LAYOUTS.PRE_STRUCTURED)
  })

  it('returns pre-structured when .github/ found', () => {
    expect(detectSourceLayout(files('.github/instructions/api.instructions.md'))).toBe(SOURCE_LAYOUTS.PRE_STRUCTURED)
  })

  it('returns pre-structured when .cline/ found', () => {
    expect(detectSourceLayout(files('.clinerules/api.md'))).toBe(SOURCE_LAYOUTS.PRE_STRUCTURED)
  })

  it('returns canonical for empty file list', () => {
    expect(detectSourceLayout([])).toBe(SOURCE_LAYOUTS.CANONICAL)
  })

  it('returns hybrid when both harness dirs and canonical files present', () => {
    expect(detectSourceLayout(files('rules/api.md', '.claude/rules/api.md'))).toBe(SOURCE_LAYOUTS.HYBRID)
  })

  it('returns pre-structured when only harness dirs present', () => {
    expect(detectSourceLayout(files('.claude/rules/api.md', '.cursor/rules/api.mdc'))).toBe(
      SOURCE_LAYOUTS.PRE_STRUCTURED,
    )
  })
})

describe('partitionByLayout', () => {
  it('separates pre-structured and canonical files', () => {
    const result = partitionByLayout(files('rules/api.md', '.claude/rules/api.md', 'skills/deploy.md'))
    expect(result.preStructured).toHaveLength(1)
    expect(result.preStructured[0].relativePath).toBe('.claude/rules/api.md')
    expect(result.canonical).toHaveLength(2)
  })

  it('returns all canonical when no harness dirs', () => {
    const result = partitionByLayout(files('rules/api.md', 'skills/deploy.md'))
    expect(result.preStructured).toHaveLength(0)
    expect(result.canonical).toHaveLength(2)
  })

  it('returns all pre-structured when only harness dirs', () => {
    const result = partitionByLayout(files('.claude/rules/api.md', '.cursor/rules/api.mdc'))
    expect(result.preStructured).toHaveLength(2)
    expect(result.canonical).toHaveLength(0)
  })
})

describe('0009-AC-7 shared roots', () => {
  it('reads .agents/skills/ as Codex pre-structured, and other .agents/ files as no layout', () => {
    expect(getHarnessDirMap()['.agents/skills']).toBe('codex')
    expect(getHarnessDirMap()['.agents']).toBeUndefined()
    expect(detectSourceLayout(files('.agents/skills/deploy/SKILL.md'))).toBe(SOURCE_LAYOUTS.PRE_STRUCTURED)
    expect(detectSourceLayout(files('.agents/plugins/marketplace.json', 'skills/deploy/SKILL.md'))).toBe(
      SOURCE_LAYOUTS.CANONICAL,
    )
    expect(detectSourceLayout(files('.agents/plugins/marketplace.json', '.claude/rules/api.md'))).toBe(
      SOURCE_LAYOUTS.PRE_STRUCTURED,
    )
  })

  it('matches a harness folder as a path prefix, not a name prefix', () => {
    expect(detectSourceLayout(files('.agents/skills-old/x.md', 'rules/api.md'))).toBe(SOURCE_LAYOUTS.CANONICAL)
    expect(detectSourceLayout(files('.claudex/rules/api.md'))).toBe(SOURCE_LAYOUTS.CANONICAL)
    const result = partitionByLayout(files('.agents/skills/deploy/SKILL.md', '.agents/plugins/marketplace.json'))
    expect(result.preStructured.map((file) => file.relativePath)).toEqual(['.agents/skills/deploy/SKILL.md'])
  })
})
