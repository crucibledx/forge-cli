import '../harnesses/claude-code'
import '../harnesses/cursor'
import '../harnesses/windsurf'
import '../harnesses/copilot'
import '../harnesses/cline'
import '../transforms/frontmatter-rename'
import '../transforms/rename'

import {afterEach, describe, expect, it} from 'bun:test'

import {claudeCode} from '../harnesses/claude-code'
import {droid} from '../harnesses/droid'
import type {HarnessDefinition} from '../harnesses/types'
import {setGlobalMode} from '../scope'
import {SOURCE_LAYOUT_OPTIONS} from './layout'
import {resolveTargets} from './resolver'
import type {SourceFile} from './types'

afterEach(() => setGlobalMode(false))

const cursorDef: HarnessDefinition = {
  id: 'cursor',
  name: 'Cursor',
  detection: {directories: ['.cursor'], files: []},
  components: {},
  targetMappings: [
    {sourceGlob: 'skills/**', destination: {project: '.cursor/skills/'}},
    {
      sourceGlob: 'rules/**',
      destination: {project: '.cursor/rules/'},
      transforms: [
        {transformer: 'rename', params: {from: '.md', to: '.mdc'}},
        {transformer: 'frontmatter-rename', params: {from: 'paths', to: 'globs'}},
      ],
    },
    {sourceGlob: 'workflows/**', destination: {project: '.cursor/commands/'}},
  ],
}

const claudeDef: HarnessDefinition = {
  id: 'claude-code',
  name: 'Claude Code',
  detection: {directories: ['.claude'], files: []},
  components: {},
  targetMappings: [
    {sourceGlob: 'skills/**', destination: {project: '.claude/skills/'}},
    {sourceGlob: 'rules/**', destination: {project: '.claude/rules/'}},
  ],
}

const windsurfDef: HarnessDefinition = {
  id: 'windsurf',
  name: 'Windsurf',
  detection: {directories: ['.windsurf'], files: []},
  components: {},
  targetMappings: [
    {sourceGlob: 'skills/**', destination: {project: '.windsurf/skills/'}},
    {sourceGlob: 'rules/**', destination: {project: '.windsurf/rules/'}},
  ],
}

const sourceFiles: SourceFile[] = [
  {relativePath: 'skills/typescript.md', content: '# TS skill'},
  {relativePath: 'rules/no-any.md', content: '# No any'},
  {relativePath: 'workflows/deploy.md', content: '# Deploy'},
  {relativePath: 'unrelated/file.txt', content: 'ignored'},
]

describe('resolveTargets', () => {
  it.each(['skills/a\\b.md', '.claude/skills/a\\b.md'])(
    'AC-9,14 refuses ambiguous POSIX filename separators before an initial apply: %s',
    (relativePath) => {
      const resolve = () => resolveTargets([{relativePath, content: 'bytes'}], [claudeDef])
      if (process.platform === 'win32') expect(resolve()[0].targetPath).toBe('.claude/skills/a/b.md')
      else expect(resolve).toThrow('Backslash')
    },
  )
  it('returns empty array when no source files', () => {
    const result = resolveTargets([], [cursorDef])
    expect(result).toHaveLength(0)
  })

  it('returns empty array when no harnesses', () => {
    const result = resolveTargets(sourceFiles, [])
    expect(result).toHaveLength(0)
  })

  it('resolves skills for cursor without transform', () => {
    const result = resolveTargets(sourceFiles, [cursorDef])
    const skill = result.find((r) => r.sourcePath === 'skills/typescript.md')
    expect(skill).toBeDefined()
    expect(skill!.targetPath).toBe('.cursor/skills/typescript.md')
    expect(skill!.harnessId).toBe('cursor')
  })

  it('applies rename transform for cursor rules (.md → .mdc)', () => {
    const result = resolveTargets(sourceFiles, [cursorDef])
    const rule = result.find((r) => r.sourcePath === 'rules/no-any.md')
    expect(rule).toBeDefined()
    expect(rule!.targetPath).toBe('.cursor/rules/no-any.mdc')
  })

  it('resolves workflows for cursor without transform', () => {
    const result = resolveTargets(sourceFiles, [cursorDef])
    const wf = result.find((r) => r.sourcePath === 'workflows/deploy.md')
    expect(wf!.targetPath).toBe('.cursor/commands/deploy.md')
  })

  it('does not match unrelated files', () => {
    const result = resolveTargets(sourceFiles, [cursorDef])
    const unrelated = result.find((r) => r.sourcePath === 'unrelated/file.txt')
    expect(unrelated).toBeUndefined()
  })

  it('resolves files for multiple harnesses', () => {
    const result = resolveTargets(sourceFiles, [cursorDef, claudeDef])
    const cursorSkills = result.filter((r) => r.harnessId === 'cursor' && r.sourcePath === 'skills/typescript.md')
    const claudeSkills = result.filter((r) => r.harnessId === 'claude-code' && r.sourcePath === 'skills/typescript.md')
    expect(cursorSkills).toHaveLength(1)
    expect(claudeSkills).toHaveLength(1)
  })

  it('carries source file content to resolved target', () => {
    const result = resolveTargets(sourceFiles, [claudeDef])
    const rule = result.find((r) => r.sourcePath === 'rules/no-any.md')
    expect(rule!.content).toBe('# No any')
  })

  it('carries sourceName through to resolved targets', () => {
    const result = resolveTargets(sourceFiles, [claudeDef], 'team-rules')
    expect(result.every((r) => r.sourceName === 'team-rules')).toBe(true)
  })

  it('defaults sourceName to empty string when omitted', () => {
    const result = resolveTargets(sourceFiles, [claudeDef])
    expect(result.every((r) => r.sourceName === '')).toBe(true)
  })

  it('ignores unknown transformer id gracefully (returns filename unchanged)', () => {
    const defWithBadTransform: HarnessDefinition = {
      ...cursorDef,
      components: {},
      targetMappings: [
        {
          sourceGlob: 'skills/**',
          destination: {project: '.cursor/skills/'},
          transforms: [{transformer: 'unknown', params: {from: 'foo', to: 'bar'}}],
        },
      ],
    }
    const result = resolveTargets(sourceFiles, [defWithBadTransform])
    const skill = result.find((r) => r.sourcePath === 'skills/typescript.md')
    expect(skill!.targetPath).toBe('.cursor/skills/typescript.md')
  })

  // ── Content transforms (frontmatter) ─────────────────────────────────

  it('renames paths to globs in frontmatter for cursor rules', () => {
    const ruleWithFrontmatter: SourceFile[] = [
      {
        relativePath: 'rules/api.md',
        content: '---\npaths:\n  - "src/api/**/*.ts"\n---\nAll endpoints must validate input.',
      },
    ]
    const result = resolveTargets(ruleWithFrontmatter, [cursorDef])
    const rule = result.find((r) => r.sourcePath === 'rules/api.md')!
    expect(rule.content).toContain('globs:')
    expect(rule.content).not.toContain('paths:')
    expect(rule.content).toContain('All endpoints must validate input.')
  })

  it('renames paths to applyTo in frontmatter for copilot rules', () => {
    const copilotDef: HarnessDefinition = {
      id: 'copilot',
      name: 'GitHub Copilot',
      detection: {directories: [], files: []},
      components: {},
      targetMappings: [
        {
          sourceGlob: 'rules/**',
          destination: {project: '.github/instructions/'},
          transforms: [
            {transformer: 'rename', params: {from: '.md', to: '.instructions.md'}},
            {transformer: 'frontmatter-rename', params: {from: 'paths', to: 'applyTo'}},
          ],
        },
      ],
    }
    const ruleWithFrontmatter: SourceFile[] = [
      {
        relativePath: 'rules/api.md',
        content: '---\npaths:\n  - "src/**"\n---\nUse strict types.',
      },
    ]
    const result = resolveTargets(ruleWithFrontmatter, [copilotDef])
    const rule = result.find((r) => r.sourcePath === 'rules/api.md')!
    expect(rule.content).toContain('applyTo:')
    expect(rule.content).not.toContain('paths:')
    expect(rule.targetPath).toBe('.github/instructions/api.instructions.md')
  })

  it('leaves content unchanged when no transforms', () => {
    const ruleWithFrontmatter: SourceFile[] = [
      {
        relativePath: 'rules/api.md',
        content: '---\npaths:\n  - "src/**"\n---\nKeep paths key.',
      },
    ]
    const result = resolveTargets(ruleWithFrontmatter, [claudeDef])
    const rule = result.find((r) => r.sourcePath === 'rules/api.md')!
    expect(rule.content).toContain('paths:')
  })

  it('leaves content unchanged when file has no frontmatter', () => {
    const result = resolveTargets(sourceFiles, [cursorDef])
    const rule = result.find((r) => r.sourcePath === 'rules/no-any.md')!
    expect(rule.content).toBe('# No any')
  })

  it('ignores unknown content transformer gracefully', () => {
    const defWithBadContent: HarnessDefinition = {
      ...cursorDef,
      components: {},
      targetMappings: [
        {
          sourceGlob: 'rules/**',
          destination: {project: '.cursor/rules/'},
          transforms: [{transformer: 'nonexistent', params: {from: 'foo', to: 'bar'}}],
        },
      ],
    }
    const ruleWithFrontmatter: SourceFile[] = [
      {
        relativePath: 'rules/api.md',
        content: '---\npaths:\n  - "src/**"\n---\nBody.',
      },
    ]
    const result = resolveTargets(ruleWithFrontmatter, [defWithBadContent])
    expect(result[0].content).toContain('paths:')
  })
})

// ── Pre-structured resolver (auto-detected via resolveTargets) ──────────

const claudeOnlyDefs: readonly HarnessDefinition[] = [claudeDef]
const multiDefs: readonly HarnessDefinition[] = [claudeDef, cursorDef, windsurfDef]

function preFiles(...paths: string[]): SourceFile[] {
  return paths.map((p) => ({relativePath: p, content: `content of ${p}`}))
}

describe('resolveTargets — pre-structured layout', () => {
  it('maps files to their original paths', () => {
    const result = resolveTargets(preFiles('.claude/rules/api.md', '.claude/skills/deploy.md'), claudeOnlyDefs, 'src')

    expect(result).toHaveLength(2)
    expect(result[0].targetPath).toBe('.claude/rules/api.md')
    expect(result[0].sourcePath).toBe('.claude/rules/api.md')
    expect(result[0].harnessId).toBe('claude-code')
    expect(result[0].sourceName).toBe('src')
  })

  it('filters out files for disabled harnesses', () => {
    const result = resolveTargets(preFiles('.claude/rules/api.md', '.cursor/rules/api.mdc'), claudeOnlyDefs)

    expect(result).toHaveLength(1)
    expect(result[0].harnessId).toBe('claude-code')
  })

  it('includes files for multiple enabled harnesses', () => {
    const result = resolveTargets(
      preFiles('.claude/rules/api.md', '.cursor/rules/api.mdc', '.windsurf/rules/api.md'),
      multiDefs,
    )

    expect(result).toHaveLength(3)
  })

  it('returns empty for files with no matching harness', () => {
    const result = resolveTargets(preFiles('random/file.md'), claudeOnlyDefs)

    expect(result).toHaveLength(0)
  })

  it('preserves content', () => {
    const result = resolveTargets(preFiles('.claude/rules/api.md'), claudeOnlyDefs)

    expect(result[0].content).toBe('content of .claude/rules/api.md')
  })
})

// ── Hybrid resolver (auto-detected via resolveTargets) ──────────────────

describe('resolveTargets — hybrid layout', () => {
  it('resolves both pre-structured and canonical files', () => {
    const hybridFiles: SourceFile[] = [
      {relativePath: '.claude/rules/special.md', content: '# Claude special'},
      {relativePath: 'rules/shared.md', content: '# Shared rule'},
    ]
    const result = resolveTargets(hybridFiles, claudeOnlyDefs, 'hybrid-src')

    const preStructured = result.find((r) => r.targetPath === '.claude/rules/special.md')
    expect(preStructured).toBeDefined()
    expect(preStructured!.content).toBe('# Claude special')
    expect(preStructured!.harnessId).toBe('claude-code')

    const canonical = result.find((r) => r.sourcePath === 'rules/shared.md')
    expect(canonical).toBeDefined()
    expect(canonical!.targetPath).toBe('.claude/rules/shared.md')
    expect(canonical!.harnessId).toBe('claude-code')
  })

  it('applies transforms to canonical portion only', () => {
    const hybridFiles: SourceFile[] = [
      {relativePath: '.cursor/rules/cursor-only.mdc', content: '# Cursor only'},
      {relativePath: 'rules/shared.md', content: '---\npaths:\n  - "src/**"\n---\n# Shared'},
    ]
    const result = resolveTargets(hybridFiles, [cursorDef])

    const preStructured = result.find((r) => r.targetPath === '.cursor/rules/cursor-only.mdc')
    expect(preStructured).toBeDefined()
    expect(preStructured!.content).toBe('# Cursor only')

    const canonical = result.find((r) => r.sourcePath === 'rules/shared.md')
    expect(canonical).toBeDefined()
    expect(canonical!.targetPath).toBe('.cursor/rules/shared.mdc')
    expect(canonical!.content).toContain('globs:')
    expect(canonical!.content).not.toContain('paths:')
  })

  it('distributes canonical files to all enabled harnesses', () => {
    const hybridFiles: SourceFile[] = [
      {relativePath: '.claude/rules/claude-only.md', content: '# Claude only'},
      {relativePath: 'rules/shared.md', content: '# Shared'},
    ]
    const result = resolveTargets(hybridFiles, multiDefs, 'src')

    const claudePreStructured = result.filter((r) => r.targetPath === '.claude/rules/claude-only.md')
    expect(claudePreStructured).toHaveLength(1)

    const sharedTargets = result.filter((r) => r.sourcePath === 'rules/shared.md')
    expect(sharedTargets.length).toBeGreaterThanOrEqual(3)
    const harnessIds = new Set(sharedTargets.map((r) => r.harnessId))
    expect(harnessIds.has('claude-code')).toBe(true)
    expect(harnessIds.has('cursor')).toBe(true)
    expect(harnessIds.has('windsurf')).toBe(true)
  })

  it('pre-structured wins over canonical for same targetPath', () => {
    const hybridFiles: SourceFile[] = [
      {relativePath: '.claude/rules/api.md', content: '# Pre-structured version'},
      {relativePath: 'rules/api.md', content: '# Canonical version'},
    ]
    const result = resolveTargets(hybridFiles, claudeOnlyDefs)

    const targets = result.filter((r) => r.targetPath === '.claude/rules/api.md')
    expect(targets).toHaveLength(1)
    expect(targets[0].content).toBe('# Pre-structured version')
    expect(targets[0].sourcePath).toBe('.claude/rules/api.md')
  })
})

// ── Global mode ─────────────────────────────────────────────────────────

const windsurfGlobalDef: HarnessDefinition = {
  id: 'windsurf',
  name: 'Windsurf',
  detection: {directories: ['.windsurf'], files: []},
  components: {},
  targetMappings: [
    {sourceGlob: 'skills/**', destination: {project: '.windsurf/skills/', global: '.codeium/windsurf/skills/'}},
    {sourceGlob: 'rules/**', destination: {project: '.windsurf/rules/'}},
  ],
}

describe('resolveTargets — global mode (canonical)', () => {
  it('uses global destination when defined', () => {
    setGlobalMode(true)
    const result = resolveTargets(sourceFiles, [windsurfGlobalDef])
    const skill = result.find((r) => r.sourcePath === 'skills/typescript.md')
    expect(skill!.targetPath).toBe('.codeium/windsurf/skills/typescript.md')
  })

  it('falls back to project destination when global is undefined', () => {
    setGlobalMode(true)
    const result = resolveTargets(sourceFiles, [windsurfGlobalDef])
    const rule = result.find((r) => r.sourcePath === 'rules/no-any.md')
    expect(rule!.targetPath).toBe('.windsurf/rules/no-any.md')
  })

  it('uses project destination when not in global mode', () => {
    const result = resolveTargets(sourceFiles, [windsurfGlobalDef])
    const skill = result.find((r) => r.sourcePath === 'skills/typescript.md')
    expect(skill!.targetPath).toBe('.windsurf/skills/typescript.md')
  })
})

describe('resolveTargets — global mode (pre-structured)', () => {
  it('remaps project prefix to global destination', () => {
    setGlobalMode(true)
    const result = resolveTargets(preFiles('.windsurf/skills/deploy.md'), [windsurfGlobalDef])
    expect(result).toHaveLength(1)
    expect(result[0].targetPath).toBe('.codeium/windsurf/skills/deploy.md')
    expect(result[0].sourcePath).toBe('.windsurf/skills/deploy.md')
  })

  it('falls back to project prefix when no global defined', () => {
    setGlobalMode(true)
    const result = resolveTargets(preFiles('.windsurf/rules/api.md'), [windsurfGlobalDef])
    expect(result[0].targetPath).toBe('.windsurf/rules/api.md')
  })

  it('keeps original paths in project mode', () => {
    const result = resolveTargets(preFiles('.windsurf/skills/deploy.md'), [windsurfGlobalDef])
    expect(result[0].targetPath).toBe('.windsurf/skills/deploy.md')
  })
})

describe('resolveTargets — global mode (hybrid)', () => {
  it('remaps pre-structured and canonical portions', () => {
    setGlobalMode(true)
    const hybridFiles: SourceFile[] = [
      {relativePath: '.windsurf/skills/existing.md', content: '# Existing'},
      {relativePath: 'skills/new.md', content: '# New'},
    ]
    const result = resolveTargets(hybridFiles, [windsurfGlobalDef])

    const pre = result.find((r) => r.sourcePath === '.windsurf/skills/existing.md')
    expect(pre!.targetPath).toBe('.codeium/windsurf/skills/existing.md')

    const canonical = result.find((r) => r.sourcePath === 'skills/new.md')
    expect(canonical!.targetPath).toBe('.codeium/windsurf/skills/new.md')
  })
})

// ── Layout override ──────────────────────────────────────────────────────

describe('resolveTargets — layout override', () => {
  it('forces canonical layout even when files have harness dirs', () => {
    const files: SourceFile[] = [{relativePath: '.claude/rules/api.md', content: '# API'}]
    const result = resolveTargets(files, claudeOnlyDefs, '', SOURCE_LAYOUT_OPTIONS.CANONICAL)
    expect(result).toHaveLength(0)
  })

  it('forces pre-structured layout even when files look canonical', () => {
    const files: SourceFile[] = [{relativePath: 'rules/api.md', content: '# API'}]
    const result = resolveTargets(files, claudeOnlyDefs, '', SOURCE_LAYOUT_OPTIONS.PRE_STRUCTURED)
    expect(result).toHaveLength(0)
  })

  it('auto-detects when layoutOverride is "auto"', () => {
    const result = resolveTargets(sourceFiles, [cursorDef], '', SOURCE_LAYOUT_OPTIONS.AUTO)
    expect(result.length).toBeGreaterThan(0)
    expect(result[0].harnessId).toBe('cursor')
  })

  it('auto-detects when layoutOverride is undefined', () => {
    const result = resolveTargets(sourceFiles, [cursorDef], '', undefined)
    expect(result.length).toBeGreaterThan(0)
  })

  it('canonical override resolves canonical files normally', () => {
    const result = resolveTargets(sourceFiles, [claudeDef], 'src', SOURCE_LAYOUT_OPTIONS.CANONICAL)
    const skill = result.find((r) => r.sourcePath === 'skills/typescript.md')
    expect(skill).toBeDefined()
    expect(skill!.targetPath).toBe('.claude/skills/typescript.md')
  })

  it('pre-structured override resolves pre-structured files normally', () => {
    const files: SourceFile[] = [{relativePath: '.claude/rules/api.md', content: '# API'}]
    const result = resolveTargets(files, claudeOnlyDefs, 'src', SOURCE_LAYOUT_OPTIONS.PRE_STRUCTURED)
    expect(result).toHaveLength(1)
    expect(result[0].targetPath).toBe('.claude/rules/api.md')
  })
})

describe('agents (subagents)', () => {
  const agent = (relativePath: string): SourceFile => ({relativePath, content: '# Reviewer'})
  const targets = (files: SourceFile[]) =>
    resolveTargets(files, [claudeCode, droid]).map(({harnessId, sourcePath, targetPath}) => ({
      harnessId,
      sourcePath,
      targetPath,
    }))

  it('delivers canonical agents/ to .claude/agents/ and to .factory/droids/', () => {
    expect(targets([agent('agents/reviewer.md')])).toEqual([
      {harnessId: 'claude-code', sourcePath: 'agents/reviewer.md', targetPath: '.claude/agents/reviewer.md'},
      {harnessId: 'droid', sourcePath: 'agents/reviewer.md', targetPath: '.factory/droids/reviewer.md'},
    ])
  })

  it('keeps the same home-relative folders with --global', () => {
    setGlobalMode(true)
    expect(targets([agent('agents/reviewer.md')]).map((target) => target.targetPath)).toEqual([
      '.claude/agents/reviewer.md',
      '.factory/droids/reviewer.md',
    ])
  })

  it('accepts pre-structured .factory/droids/', () => {
    expect(targets([agent('.factory/droids/reviewer.md')])).toEqual([
      {harnessId: 'droid', sourcePath: '.factory/droids/reviewer.md', targetPath: '.factory/droids/reviewer.md'},
    ])
  })
})
