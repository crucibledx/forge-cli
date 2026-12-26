import './cline'
import './codex'
import './copilot'
import './windsurf'

import {describe, expect, it} from 'bun:test'

import {PLUGIN_HARNESS_IDS} from '../plugins/types'
import {claudeCode} from './claude-code'
import {codex} from './codex'
import {SOURCE_GLOB_KINDS} from './coverage'
import {cursor} from './cursor'
import {droid} from './droid'
import {COMPONENT_FORMATS} from './formats'
import {
  getAllHarnesses,
  getHarness,
  getHarnessIds,
  resolveHarnessByPath,
  resolveHarnessBySettingsPath,
} from './registry'
import type {HarnessDefinition, HarnessPluginCapability} from './types'
import {COMPONENT_KINDS} from './types'

it.each([
  ['.claude/settings.local.json', claudeCode.id],
  ['.claude/settings.json', claudeCode.id],
  ['settings.json', undefined],
])('BR-11 settings file %s is owned by the harness whose targets share its folder', (path, id) => {
  expect(resolveHarnessBySettingsPath(path)?.id).toBe(id)
})

it.each(['.CLAUDE\\SKILLS\\a.md', '.claude//skills///a.md'])(
  'AC-4,9 ownership uses the same portable folding as collision checks: %s',
  (path) => {
    expect(resolveHarnessByPath(path)?.id).toBe(claudeCode.id)
  },
)

describe('getAllHarnesses', () => {
  it('returns all 7 harnesses', () => {
    const all = getAllHarnesses()
    expect(all).toHaveLength(7)
  })

  it('covers every registered id', () => {
    const ids = getAllHarnesses().map((a) => a.id)
    for (const id of getHarnessIds()) {
      expect(ids).toContain(id)
    }
  })

  it('each harness has a non-empty name, and targetMappings unless it receives plugins only', () => {
    for (const a of getAllHarnesses()) {
      expect(a.name.length).toBeGreaterThan(0)
      if (a.id !== codex.id) expect(a.targetMappings.length).toBeGreaterThan(0)
    }
  })
})

describe('getHarness', () => {
  it('returns correct harness by id', () => {
    const a = getHarness(cursor.id)
    expect(a.id).toBe(cursor.id)
    expect(a.name).toBe(cursor.name)
  })

  it('throws for unknown id', () => {
    expect(() => getHarness('unknown-tool')).toThrow('Unknown harness: unknown-tool')
  })

  it('returns claude-code with expected mappings', () => {
    const a = getHarness(claudeCode.id)
    const globs = a.targetMappings.map((m) => m.sourceGlob)
    expect(globs).toContain('skills/**')
    expect(globs).toContain('rules/**')
  })
})

describe('AC-4 targetMappings match components', () => {
  it.each(getAllHarnesses().map((harness) => [harness.id, harness] as const))('%s', (_, harness) => {
    for (const mapping of harness.targetMappings) {
      const kind = SOURCE_GLOB_KINDS[mapping.sourceGlob]
      expect(kind).toBeDefined()
      const component = harness.components[kind]
      expect(component).toBeDefined()
      expect(component!.project).toBe(mapping.destination.project)
      expect(component!.global).toBe(`~/${mapping.destination.global ?? mapping.destination.project}`)
      expect(component!.transforms ?? []).toEqual(mapping.transforms ?? [])
    }
    for (const [glob, kind] of Object.entries(SOURCE_GLOB_KINDS)) {
      if (harness.components[kind]) expect(harness.targetMappings.map((m) => m.sourceGlob)).toContain(glob)
    }
  })

  it('every component uses a registered format and a known kind', () => {
    const formats: string[] = Object.values(COMPONENT_FORMATS)
    const kinds: string[] = Object.values(COMPONENT_KINDS)
    for (const harness of getAllHarnesses()) {
      for (const [kind, component] of Object.entries(harness.components)) {
        expect(kinds).toContain(kind)
        expect(formats).toContain(component.format)
        expect(component.project ?? component.global).toBeDefined()
        if (component.global) expect(component.global.startsWith('~/')).toBe(true)
      }
    }
  })
})

describe('AC-11 plugin capability', () => {
  it('is declared only by harnesses forge delivers plugins to (spec 0003 AC-18)', () => {
    for (const harness of getAllHarnesses())
      if (harness.plugin) expect<readonly string[]>(PLUGIN_HARNESS_IDS).toContain(harness.id)
  })

  // Spec 0008 §1: without `register` a harness gets no keyed settings, so only its CLI activation installs plugins.
  const installable = (capability: HarnessPluginCapability) =>
    capability.register !== undefined || capability.activate !== undefined

  it('0008-AC-1 every capability sets register or activate', () => {
    for (const harness of getAllHarnesses()) if (harness.plugin) expect(installable(harness.plugin)).toBe(true)
    expect(installable({emit: 'codex', scopes: ['user']})).toBe(false)
  })

  it('0008-AC-1 Claude Code and Droid keep their capabilities', () => {
    expect(claudeCode.plugin).toEqual({
      emit: 'claude',
      register: 'claude-settings',
      installNote: 'installs on next start, once you trust the folder',
    })
    expect(droid.plugin).toEqual({
      emit: 'factory',
      register: 'droid-settings',
      installNote: 'reads it from settings; sync checks whether Droid installed it',
      activate: 'droid-cli',
    })
  })

  it('is an optional field of the definition type', () => {
    const plugin: HarnessPluginCapability = {emit: 'factory', register: 'droid-settings'}
    const withPlugin: HarnessDefinition = {...droid, plugin}
    expect(withPlugin.plugin).toEqual(plugin)
  })
})

describe('codex (spec 0008 §1)', () => {
  it('0008-AC-1 is detected from ~/.codex, $CODEX_HOME or a project .codex/ and delivers user plugins by CLI', () => {
    expect(getHarness('codex')).toBe(codex)
    expect(codex.name).toBe('Codex')
    expect(codex.detection).toEqual({
      directories: ['~/.codex'],
      markerDirectories: ['.codex'],
      files: [],
      env: ['CODEX_HOME'],
    })
    expect(codex.plugin).toEqual({emit: 'codex', activate: 'codex-cli', scopes: ['user']})
    expect(codex.plugin?.register).toBeUndefined()
  })
})

describe('codex loose resources (spec 0009 §1)', () => {
  it('0009-AC-1 delivers skills to the .agents/skills/ folders at both scopes and owns them', () => {
    expect(codex.targetMappings).toEqual([
      {sourceGlob: 'skills/**', destination: {project: '.agents/skills/', global: '.agents/skills/'}},
    ])
    expect(codex.components).toEqual({
      skill: {project: '.agents/skills/', global: '~/.agents/skills/', format: COMPONENT_FORMATS.SKILL_DIR},
    })
    expect(resolveHarnessByPath('.agents/skills/a/SKILL.md')?.id).toBe('codex')
    expect(resolveHarnessByPath('.agents/plugins/marketplace.json')).toBeUndefined()
  })
})

describe('droid', () => {
  it('syncs skills, workflows and agents to .factory and has no rules mapping', () => {
    expect(getHarness('droid').targetMappings).toEqual([
      {sourceGlob: 'skills/**', destination: {project: '.factory/skills/'}},
      {sourceGlob: 'workflows/**', destination: {project: '.factory/commands/'}},
      {sourceGlob: 'agents/**', destination: {project: '.factory/droids/'}},
    ])
    expect(droid.components.rule).toBeUndefined()
    expect(droid.detection.directories).toEqual(['.factory', '~/.factory'])
  })

  it('owns synced .factory paths', () => {
    expect(resolveHarnessByPath('.factory/skills/a/SKILL.md')?.id).toBe('droid')
    expect(resolveHarnessByPath('.factory/commands/review.md')?.id).toBe('droid')
    expect(resolveHarnessByPath('.factory/droids/reviewer.md')?.id).toBe('droid')
  })
})
