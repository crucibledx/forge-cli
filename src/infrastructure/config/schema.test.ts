import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {describe, expect, it} from 'bun:test'
import {parse as parseYaml} from 'yaml'

import {LOCAL_CONFLICT_STRATEGIES, SOURCE_CONFLICT_STRATEGIES} from '@domain/config/types'

import {
  globalConfigSchema,
  ignoredConfigKeys,
  misplacedPluginActivation,
  PLUGIN_ACTIVATION_MESSAGES,
  projectConfigSchema,
} from './schema'

describe('projectConfigSchema', () => {
  it('parses a minimal valid config', () => {
    const result = projectConfigSchema.parse({version: '1', harnesses: []})
    expect(result.version).toBe('1')
    expect(result.harnesses).toEqual([])
    expect(result.sources).toEqual([])
  })

  it('parses a full config with git sources', () => {
    const raw = {
      version: '1',
      project: {name: 'my-project'},
      harnesses: [{id: 'cursor', enabled: true}],
      sources: [{name: 'team', type: 'git', url: 'git@github.com:org/repo.git', branch: 'main'}],
      lastSync: '2024-01-01T00:00:00.000Z',
    }
    const result = projectConfigSchema.parse(raw)
    expect(result.sources[0].type).toBe('git')
    expect(result.harnesses[0].id).toBe('cursor')
  })

  it('parses a local source in sources array', () => {
    const raw = {
      version: '1',
      harnesses: [],
      sources: [{name: 'local', type: 'local', path: '/tmp/skills'}],
    }
    const result = projectConfigSchema.parse(raw)
    expect(result.sources[0].type).toBe('local')
  })

  it('defaults branch to main when missing from git source', () => {
    const raw = {
      version: '1',
      harnesses: [],
      sources: [{name: 'team', type: 'git', url: 'git@github.com:org/repo.git'}],
    }
    const result = projectConfigSchema.parse(raw)
    expect((result.sources[0] as unknown as {branch: string}).branch).toBe('main')
  })

  it('migrates v0.1 singular source field into sources array', () => {
    const raw = {
      version: '1',
      harnesses: [],
      source: {name: 'team', type: 'git', url: 'git@github.com:org/repo.git', branch: 'main'},
    }
    const result = projectConfigSchema.parse(raw)
    expect(result.sources).toHaveLength(1)
    expect(result.sources[0].type).toBe('git')
    expect((result as Record<string, unknown>).source).toBeUndefined()
  })

  it('prefers sources over legacy source when both present', () => {
    const raw = {
      version: '1',
      harnesses: [],
      source: {name: 'old', type: 'local', path: '/old'},
      sources: [{name: 'new', type: 'local', path: '/new'}],
    }
    const result = projectConfigSchema.parse(raw)
    expect(result.sources).toHaveLength(1)
    expect(result.sources[0].name).toBe('new')
  })

  it('rejects invalid harness id', () => {
    expect(() =>
      projectConfigSchema.parse({
        version: '1',
        harnesses: [{id: 'not-a-real-tool', enabled: true}],
      }),
    ).toThrow()
  })

  it('rejects unknown source type in sources array', () => {
    expect(() =>
      projectConfigSchema.parse({
        version: '1',
        harnesses: [],
        sources: [{name: 'x', type: 'ftp', path: '/foo'}],
      }),
    ).toThrow()
  })
})

describe('projectConfigSchema — sync block', () => {
  it('parses config without sync block (optional)', () => {
    const result = projectConfigSchema.parse({version: '1', harnesses: []})
    expect(result.sync).toBeUndefined()
  })

  it('parses a full sync block', () => {
    const raw = {
      version: '1',
      harnesses: [],
      sync: {
        source_conflict_strategy: SOURCE_CONFLICT_STRATEGIES.FIRST_WINS,
        local_conflict_strategy: LOCAL_CONFLICT_STRATEGIES.LOCAL_WINS,
        backup: false,
        keep_local: false,
      },
    }
    const result = projectConfigSchema.parse(raw)
    expect(result.sync?.source_conflict_strategy).toBe(SOURCE_CONFLICT_STRATEGIES.FIRST_WINS)
    expect(result.sync?.local_conflict_strategy).toBe(LOCAL_CONFLICT_STRATEGIES.LOCAL_WINS)
    expect(result.sync?.backup).toBe(false)
    expect(result.sync?.keep_local).toBe(false)
  })

  it('parses partial sync block', () => {
    const raw = {
      version: '1',
      harnesses: [],
      sync: {backup: true},
    }
    const result = projectConfigSchema.parse(raw)
    expect(result.sync?.backup).toBe(true)
    expect(result.sync?.source_conflict_strategy).toBeUndefined()
  })

  it('rejects invalid source_conflict_strategy', () => {
    expect(() =>
      projectConfigSchema.parse({
        version: '1',
        harnesses: [],
        sync: {source_conflict_strategy: 'invalid'},
      }),
    ).toThrow()
  })

  it('rejects invalid local_conflict_strategy', () => {
    expect(() =>
      projectConfigSchema.parse({
        version: '1',
        harnesses: [],
        sync: {local_conflict_strategy: 'invalid'},
      }),
    ).toThrow()
  })

  it('accepts valid cron schedule', () => {
    const result = projectConfigSchema.parse({
      version: '1',
      harnesses: [],
      sync: {schedule: '0 9 * * 1'},
    })
    expect(result.sync?.schedule).toBe('0 9 * * 1')
  })

  it('accepts interval cron schedule', () => {
    const result = projectConfigSchema.parse({
      version: '1',
      harnesses: [],
      sync: {schedule: '*/5 * * * *'},
    })
    expect(result.sync?.schedule).toBe('*/5 * * * *')
  })

  it('rejects invalid cron schedule', () => {
    expect(() =>
      projectConfigSchema.parse({
        version: '1',
        harnesses: [],
        sync: {schedule: 'every monday'},
      }),
    ).toThrow('Invalid cron expression')
  })

  it('rejects malformed cron schedule', () => {
    expect(() =>
      projectConfigSchema.parse({
        version: '1',
        harnesses: [],
        sync: {schedule: '* * *'},
      }),
    ).toThrow('Invalid cron expression')
  })
})

describe('telemetry config', () => {
  it('accepts telemetry.enabled', () => {
    const result = projectConfigSchema.parse({
      version: '1',
      harnesses: [],
      telemetry: {enabled: true},
    })
    expect(result.telemetry?.enabled).toBe(true)
  })

  it('accepts config without telemetry', () => {
    const result = projectConfigSchema.parse({
      version: '1',
      harnesses: [],
    })
    expect(result.telemetry).toBeUndefined()
  })

  it('accepts empty telemetry object', () => {
    const result = projectConfigSchema.parse({
      version: '1',
      harnesses: [],
      telemetry: {},
    })
    expect(result.telemetry).toBeDefined()
  })
})

describe('globalConfigSchema', () => {
  it('uses the same schema as projectConfigSchema', () => {
    const result = globalConfigSchema.parse({
      version: '1',
      harnesses: [{id: 'windsurf', enabled: true}],
      sources: [{name: 'global', type: 'git', url: 'git@github.com:org/g.git', branch: 'main'}],
    })
    expect(result.harnesses[0].id).toBe('windsurf')
    expect(result.sources[0].name).toBe('global')
  })
})

describe('ignoredConfigKeys', () => {
  it('names unknown top-level keys and unknown keys inside project, sync and telemetry', () => {
    const raw = {
      version: '1',
      harnesses: [],
      targets: [{harness: 'droid', source_glob: 'droids/**', destination: '.factory/droids/'}],
      extensions: [],
      constructor: 1,
      project: {name: 'p', owner: 'me'},
      sync: {keep_local: true, conflict_strategy: 'last-wins', source_priority: []},
      telemetry: {enabled: false, endpoint: 'x'},
    }
    expect(ignoredConfigKeys(raw)).toEqual([
      'targets',
      'extensions',
      'constructor',
      'project.owner',
      'sync.conflict_strategy',
      'sync.source_priority',
      'telemetry.endpoint',
    ])
  })

  it('reports nothing for keys the schema reads, including the assistants alias and a single source', () => {
    const raw = {
      version: '1',
      project: {name: 'p', description: 'd'},
      assistants: [],
      source: {name: 'team', type: 'local', path: '/tmp'},
      plugins: [],
      compile: {enabled: true},
      sync: {source_conflict_strategy: 'error', local_conflict_strategy: 'error', backup: true, schedule: '0 9 * * 1'},
      telemetry: {enabled: true, backend: 'local'},
      lastSync: '2026-01-01T00:00:00.000Z',
    }
    expect(ignoredConfigKeys(raw)).toEqual([])
    for (const value of [null, 'text', [], {sync: 'manual'}]) expect(ignoredConfigKeys(value)).toEqual([])
  })

  it('names unread keys of harnesses[] and sources[] entries, the harness config map included', () => {
    const raw = {
      version: '1',
      harnesses: [
        {id: 'cursor', enabled: true},
        {id: 'droid', enabled: true, config: {skills_dir: '.factory/skills'}, enable: false},
      ],
      sources: [
        {name: 'team', type: 'git', url: 'git@github.com:org/repo.git', branche: 'dev'},
        {name: 'mine', type: 'local', path: '/tmp', includes: ['skills/**']},
        {name: 'cdn', type: 'cdn', url: 'https://x'},
        'not an entry',
      ],
    }
    expect(ignoredConfigKeys(raw)).toEqual([
      'harnesses[1].config',
      'harnesses[1].enable',
      'sources[0].branche',
      'sources[1].includes',
    ])
    const alias = {version: '1', assistants: [{id: 'cursor', enabled: true, config: {}}]}
    expect(ignoredConfigKeys(alias)).toEqual(['assistants[0].config'])
    const single = {version: '1', harnesses: [], source: {name: 't', type: 'local', path: '/tmp', branch: 'x'}}
    expect(ignoredConfigKeys(single)).toEqual(['source.branch'])
  })

  it('reports nothing for every key the git and local source schemas read', () => {
    const filters = {layout: 'auto', include: ['skills/**'], exclude: ['**/draft-*'], map: 'skills'}
    const raw = {
      version: '1',
      harnesses: [{id: 'cursor', enabled: false}],
      sources: [
        {name: 'team', type: 'git', url: 'git@github.com:org/repo.git', branch: 'main', path: 'ai', ...filters},
        {name: 'mine', type: 'local', path: '/tmp', ...filters},
      ],
    }
    expect(() => projectConfigSchema.parse(raw)).not.toThrow()
    expect(ignoredConfigKeys(raw)).toEqual([])
  })

  it('the reference config in docs/forge.config.yaml is valid and uses only keys forge reads', async () => {
    const reference = parseYaml(await readFile(join(import.meta.dir, '../../../docs/forge.config.yaml'), 'utf8'))
    expect(() => projectConfigSchema.parse(reference)).not.toThrow()
    expect(ignoredConfigKeys(reference)).toEqual([])
  })
})

describe('0003 AC-26 plugin_activation schema', () => {
  const raw = (value: unknown) => ({version: '1', harnesses: [{id: 'droid', enabled: true, plugin_activation: value}]})

  it('accepts settings and cli, rejects anything else, and never reports the key as unread', () => {
    for (const value of ['settings', 'cli'] as const) {
      expect(projectConfigSchema.parse(raw(value)).harnesses[0].plugin_activation).toBe(value)
      expect(ignoredConfigKeys(raw(value))).toEqual([])
    }
    expect(() => projectConfigSchema.parse(raw('auto'))).toThrow()
  })

  it('names where the key is valid for another harness and for a project config', () => {
    const droid = {id: 'droid', enabled: true, plugin_activation: 'cli' as const}
    const cursor = {id: 'cursor', enabled: true, plugin_activation: 'settings' as const}
    expect(misplacedPluginActivation([droid], true)).toBeNull()
    expect(misplacedPluginActivation([{id: 'droid', enabled: true}], false)).toBeNull()
    expect(misplacedPluginActivation([droid, cursor], true)).toBe(PLUGIN_ACTIVATION_MESSAGES.otherHarness('cursor'))
    expect(misplacedPluginActivation([droid], false)).toBe(PLUGIN_ACTIVATION_MESSAGES.projectConfig)
    expect(PLUGIN_ACTIVATION_MESSAGES.projectConfig).toContain(
      'droid entry of the user config (~/.crucible/forge.config.yaml)',
    )
  })
})
