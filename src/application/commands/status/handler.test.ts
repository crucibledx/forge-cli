import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {afterEach, beforeEach, describe, expect, it, mock} from 'bun:test'

import {emptyPluginLock, hashDelivered} from '@domain/plugins'
import type {DriftSummary} from '@domain/sync/drift'
import {DRIFT_STATUSES} from '@domain/sync/drift'
import {emptySyncState} from '@domain/sync/state'
import {hashContent} from '@domain/sync/state'
import {PLUGIN_LOCK_PATHS, serializePluginLock} from '@infrastructure/plugins'

import {CommandError} from '../types'
import {STATUS_MESSAGES as M} from './messages'

// ─── Shared mock state ────────────────────────────────────────────────────────

let rendererCalls: Array<{method: string; args: unknown[]}> = []
let mockSyncState = emptySyncState()
let mockDiskContents: Record<string, string | null> = {}
let mockHasConfig = true
let mockSources: Array<{name: string; type: 'local'; path: string}> = []
let mockSourceFiles: Array<{relativePath: string; content: string}> = []

const getDir = useTmpDir('forge-status-handler')
let mockRoot = ''
const writeLock = async (text: string) => {
  const path = join(mockRoot, PLUGIN_LOCK_PATHS.project)
  await mkdir(dirname(path), {recursive: true})
  await writeFile(path, text)
}
const helloLock = serializePluginLock({
  ...emptyPluginLock(),
  plugins: [
    {
      name: 'hello',
      version: '1.0.0',
      source: {type: 'local', path: '/plugins/hello'},
      contentHash: '0'.repeat(64),
      outputs: {droid: '0'.repeat(64)},
    },
  ],
})
const track =
  (method: string) =>
  (...args: unknown[]) => {
    rendererCalls.push({method, args})
  }

// ─── Mocks ────────────────────────────────────────────────────────────────────

mock.module('@infrastructure/cli/renderer', () => ({
  render: track('render'),
  renderNewline: track('renderNewline'),
  renderInfo: track('renderInfo'),
  renderWarning: track('renderWarning'),
  renderError: track('renderError'),
  renderSuccess: track('renderSuccess'),
  renderDim: track('renderDim'),
  renderSyncFile: track('renderSyncFile'),
  renderDriftFile: track('renderDriftFile'),
  renderHeader: track('renderHeader'),
  renderDetectionResults: track('renderDetectionResults'),
  renderOutputEntries: track('renderOutputEntries'),
}))

mock.module('@infrastructure/fs', () => ({
  collectFiles: async () => [],
  readDiskContents: async () => mockDiskContents,
}))

mock.module('@infrastructure/config', () => ({
  loadSyncState: async () => mockSyncState,
  writeProjectConfig: async () => {},
  writeSyncState: async () => {},
}))

mock.module('@infrastructure/scheduler', () => ({
  getSchedulerBackend: () => ({
    isInstalled: async () => false,
    install: async () => {},
    uninstall: async () => {},
    getJobTitle: () => 'forge-sync-fake',
  }),
}))

mock.module('@infrastructure/source', () => ({
  loadSourceFiles: async () => mockSourceFiles,
  getSourceLoader: () => ({
    load: async () => {
      throw new Error('mock: source not available')
    },
  }),
}))

mock.module('@infrastructure/io', () => ({
  default: {
    resolveProjectRoot: () => mockRoot,
    buildContext: async () => ({
      projectRoot: mockRoot,
      projectConfig: mockHasConfig ? {harnesses: [{id: 'claude-code', enabled: true}], sources: mockSources} : null,
      hasProjectConfig: mockHasConfig,
    }),
  },
}))

// ─── Import after mocks ──────────────────────────────────────────────────────

const {runStatus} = await import('./handler')
const {displayDrift, formatTimeAgo} = await import('./display')

// ─── Tests ───────────────────────────────────────────────────────────────────

beforeEach(() => {
  rendererCalls = []
  mockSyncState = emptySyncState()
  mockDiskContents = {}
  mockHasConfig = true
  mockSources = []
  mockSourceFiles = []
  mockRoot = getDir()
})

afterEach(() => {
  mock.restore()
})

describe('formatTimeAgo', () => {
  it('returns "just now" for recent timestamps', () => {
    const now = new Date().toISOString()
    expect(formatTimeAgo(now)).toBe('just now')
  })

  it('returns minutes for timestamps < 1 hour ago', () => {
    const fiveMinAgo = new Date(Date.now() - 5 * 60 * 1000).toISOString()
    expect(formatTimeAgo(fiveMinAgo)).toBe('5 minute(s) ago')
  })

  it('returns hours for timestamps < 1 day ago', () => {
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString()
    expect(formatTimeAgo(threeHoursAgo)).toBe('3 hour(s) ago')
  })

  it('returns days for timestamps >= 1 day ago', () => {
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString()
    expect(formatTimeAgo(twoDaysAgo)).toBe('2 day(s) ago')
  })
})

describe('displayDrift', () => {
  it('renders "all in sync" when no files have drift', () => {
    const summary: DriftSummary = {lastSync: new Date().toISOString(), files: []}

    displayDrift(summary)

    const successCalls = rendererCalls.filter((c) => c.method === 'renderSuccess')
    expect(successCalls).toHaveLength(1)
    expect(successCalls[0].args[0]).toBe(M.output.allInSync)
  })

  it('renders drift files grouped by harness', () => {
    const summary: DriftSummary = {
      lastSync: new Date().toISOString(),
      files: [
        {targetPath: '.claude/skills/a.md', sourceName: 'team', status: DRIFT_STATUSES.MODIFIED},
        {targetPath: '.claude/skills/b.md', sourceName: 'team', status: DRIFT_STATUSES.IN_SYNC},
      ],
    }

    displayDrift(summary)

    const driftCalls = rendererCalls.filter((c) => c.method === 'renderDriftFile')
    expect(driftCalls).toHaveLength(2)
    expect(driftCalls[0].args).toEqual(['.claude/skills/a.md', DRIFT_STATUSES.MODIFIED])
    expect(driftCalls[1].args).toEqual(['.claude/skills/b.md', DRIFT_STATUSES.IN_SYNC])
  })

  it('renders modified count warning', () => {
    const summary: DriftSummary = {
      lastSync: new Date().toISOString(),
      files: [{targetPath: '.claude/skills/a.md', sourceName: 'team', status: DRIFT_STATUSES.MODIFIED}],
    }

    displayDrift(summary)

    const warnings = rendererCalls.filter((c) => c.method === 'renderWarning')
    expect(warnings.some((w) => (w.args[0] as string).includes('1 file(s) modified'))).toBe(true)
  })

  it('renders deleted count warning', () => {
    const summary: DriftSummary = {
      lastSync: new Date().toISOString(),
      files: [{targetPath: '.claude/skills/a.md', sourceName: 'team', status: DRIFT_STATUSES.DELETED}],
    }

    displayDrift(summary)

    const warnings = rendererCalls.filter((c) => c.method === 'renderWarning')
    expect(warnings.some((w) => (w.args[0] as string).includes('1 file(s) deleted'))).toBe(true)
  })

  it('renders hint when drift exists', () => {
    const summary: DriftSummary = {
      lastSync: new Date().toISOString(),
      files: [{targetPath: '.claude/skills/a.md', sourceName: 'team', status: DRIFT_STATUSES.MODIFIED}],
    }

    displayDrift(summary)

    const dimCalls = rendererCalls.filter((c) => c.method === 'renderDim')
    expect(dimCalls.some((c) => (c.args[0] as string).includes('forge sync'))).toBe(true)
  })
})

describe('runStatus', () => {
  it('throws CommandError when no config found', async () => {
    mockHasConfig = false
    await expect(runStatus({} as never)).rejects.toThrow(CommandError)
  })

  it('warns when never synced', async () => {
    mockSyncState = emptySyncState()

    await runStatus({} as never)

    const warnings = rendererCalls.filter((c) => c.method === 'renderWarning')
    expect(warnings).toHaveLength(1)
    expect(warnings[0].args[0]).toBe(M.errors.neverSynced)
  })

  it('detects drift and renders display', async () => {
    mockSyncState = {
      lastSync: new Date().toISOString(),
      files: {
        '.claude/skills/a.md': {hash: hashContent('original'), sourceName: 'team', baseline: 'installed'},
      },
    }
    mockDiskContents = {'.claude/skills/a.md': 'modified'}
    mockSources = [{name: 'team', type: 'local', path: '/team'}]
    mockSourceFiles = [{relativePath: 'skills/a.md', content: 'original'}]

    await runStatus({} as never)

    const driftCalls = rendererCalls.filter((c) => c.method === 'renderDriftFile')
    expect(driftCalls).toHaveLength(1)
    expect(driftCalls[0].args[1]).toBe(DRIFT_STATUSES.MODIFIED)
  })

  it('shows in_sync status when nothing changed', async () => {
    mockSyncState = {
      lastSync: new Date().toISOString(),
      files: {
        '.claude/skills/a.md': {hash: hashContent('same'), sourceName: 'team', baseline: 'installed'},
      },
    }
    mockDiskContents = {'.claude/skills/a.md': 'same'}
    mockSources = [{name: 'team', type: 'local', path: '/team'}]
    mockSourceFiles = [{relativePath: 'skills/a.md', content: 'same'}]

    await runStatus({} as never)

    const driftCalls = rendererCalls.filter((c) => c.method === 'renderDriftFile')
    expect(driftCalls).toHaveLength(1)
    expect(driftCalls[0].args[1]).toBe(DRIFT_STATUSES.IN_SYNC)
    // No warnings rendered when everything is in sync
    const warnings = rendererCalls.filter((c) => c.method === 'renderWarning')
    expect(warnings).toHaveLength(0)
  })

  describe('tracked files against sources and the plugin lock (#198)', () => {
    const rule = '.claude/rules/hello--style.md'
    const ruleLock = serializePluginLock({
      ...emptyPluginLock(),
      plugins: [
        {
          name: 'hello',
          version: '1.0.0',
          source: {type: 'local', path: '/plugins/hello'},
          contentHash: '0'.repeat(64),
          outputs: {
            'claude-code': hashDelivered({
              plugin: [],
              claudeRules: [{path: 'hello--style.md', content: Buffer.from('Be brief.\n')}],
            }),
          },
        },
      ],
    })
    const cacheRule = async (text: string | null) => {
      const base = join(mockRoot, '.crucible/plugins/hello/1.0.0')
      await mkdir(join(base, 'claude-code'), {recursive: true})
      if (text === null) return
      await mkdir(join(base, 'claude-code.rules'), {recursive: true})
      await writeFile(join(base, 'claude-code.rules/hello--style.md'), text)
    }
    const tracked = (files: Record<string, {text: string; sourceName: string}>) => {
      mockSyncState = {
        lastSync: new Date().toISOString(),
        files: Object.fromEntries(
          Object.entries(files).map(([path, {text, sourceName}]) => [
            path,
            {hash: hashContent(text), sourceName, baseline: 'installed' as const},
          ]),
        ),
      }
      mockDiskContents = Object.fromEntries(Object.entries(files).map(([path, {text}]) => [path, text]))
    }
    const drift = async () => {
      await runStatus({} as never)
      return rendererCalls.filter((c) => c.method === 'renderDriftFile').map((c) => c.args)
    }

    it('reports a tracked file as removed from source when no source is configured', async () => {
      tracked({'.claude/skills/a.md': {text: 'same', sourceName: 'team'}})
      expect(await drift()).toEqual([['.claude/skills/a.md', DRIFT_STATUSES.REMOVED_FROM_SOURCE]])
    })

    it('compares an ordinary source named "plugins" like any other source', async () => {
      tracked({'.claude/skills/a.md': {text: 'same', sourceName: 'plugins'}})
      mockSources = [{name: 'plugins', type: 'local', path: '/plugins'}]
      mockSourceFiles = [{relativePath: 'skills/a.md', content: 'same'}]
      expect(await drift()).toEqual([['.claude/skills/a.md', DRIFT_STATUSES.IN_SYNC]])
      rendererCalls = []
      mockSourceFiles = []
      expect(await drift()).toEqual([['.claude/skills/a.md', DRIFT_STATUSES.REMOVED_FROM_SOURCE]])
    })

    it('compares a rule the lock still delivers with its cached install, with or without a source', async () => {
      await writeLock(ruleLock)
      await cacheRule('Be brief.\n')
      tracked({[rule]: {text: 'Be brief.\n', sourceName: 'plugins'}})
      expect(await drift()).toEqual([[rule, DRIFT_STATUSES.IN_SYNC]])
      rendererCalls = []
      mockSources = [{name: 'team', type: 'local', path: '/team'}]
      expect(await drift()).toEqual([[rule, DRIFT_STATUSES.IN_SYNC]])
      rendererCalls = []
      tracked({[rule]: {text: 'Be verbose.\n', sourceName: 'plugins'}})
      expect(await drift()).toEqual([[rule, DRIFT_STATUSES.REMOTE_UPDATED]])
    })

    it('checks a locked rule only for local drift while its cached rules do not match the lock', async () => {
      await writeLock(ruleLock)
      await cacheRule(null)
      tracked({[rule]: {text: 'Be brief.\n', sourceName: 'plugins'}})
      mockSources = [{name: 'team', type: 'local', path: '/team'}]
      expect(await drift()).toEqual([[rule, DRIFT_STATUSES.IN_SYNC]])
      rendererCalls = []
      await cacheRule('Be briefer.\n')
      expect(await drift()).toEqual([[rule, DRIFT_STATUSES.IN_SYNC]])
    })

    it('checks plugin rules only for local drift when the lock cannot be read', async () => {
      await writeLock('{not json')
      tracked({[rule]: {text: 'Be brief.\n', sourceName: 'plugins'}})
      mockSources = [{name: 'team', type: 'local', path: '/team'}]
      expect(await drift()).toEqual([[rule, DRIFT_STATUSES.IN_SYNC]])
    })

    it('still compares an ordinary source named "plugins" when the lock cannot be read', async () => {
      await writeLock('{not json')
      const ruleFile = '.claude/rules/team--style.md'
      tracked({
        '.claude/skills/a.md': {text: 'same', sourceName: 'plugins'},
        [ruleFile]: {text: 'Be brief.\n', sourceName: 'plugins'},
      })
      mockSources = [{name: 'plugins', type: 'local', path: '/plugins'}]
      mockSourceFiles = [
        {relativePath: 'skills/a.md', content: 'same'},
        {relativePath: 'rules/team--style.md', content: 'Be brief.\n'},
      ]
      expect(await drift()).toEqual([
        ['.claude/skills/a.md', DRIFT_STATUSES.IN_SYNC],
        [ruleFile, DRIFT_STATUSES.IN_SYNC],
      ])
      rendererCalls = []
      mockSourceFiles = []
      expect(await drift()).toEqual([
        ['.claude/skills/a.md', DRIFT_STATUSES.REMOVED_FROM_SOURCE],
        [ruleFile, DRIFT_STATUSES.IN_SYNC],
      ])
    })

    it('reports a retained rule of a plugin no longer in the lock as removed from source', async () => {
      tracked({[rule]: {text: 'Be brief.\n', sourceName: 'plugins'}})
      mockSources = [{name: 'team', type: 'local', path: '/team'}]
      expect(await drift()).toEqual([[rule, DRIFT_STATUSES.REMOVED_FROM_SOURCE]])
    })

    it('checks a locked rule only for local drift while its cached tree is missing', async () => {
      await writeLock(ruleLock)
      tracked({[rule]: {text: 'Be brief.\n', sourceName: 'plugins'}})
      expect(await drift()).toEqual([[rule, DRIFT_STATUSES.IN_SYNC]])
    })
  })
  it('shows plugins and their drift from the real lock and cache, also before the first sync (0003 AC-20)', async () => {
    await writeLock(helloLock)

    await runStatus({} as never)

    const lines = rendererCalls.map((c) => `${c.method} ${String(c.args[0])}`)
    expect(lines.some((line) => /^render Plugins \(project scope, marketplace crucible-forge-\w+\):$/.test(line))).toBe(
      true,
    )
    expect(lines).toContain('render   hello 1.0.0 from local /plugins/hello')
    expect(lines.some((line) => /^render {5}Droid: hello@crucible-forge-\w+ 1\.0\.0$/.test(line))).toBe(true)
    expect(lines).toContain('renderWarning Droid has not installed it yet; start Droid and check again')
    expect(lines).toContain('renderWarning .crucible/plugins/hello/1.0.0/droid is missing from the cache')
    expect(lines.some((line) => line.startsWith('renderDim 4 plugin drift item(s). Run `forge sync`'))).toBe(true)
  })

  it('warns instead of failing when the plugin lock cannot be read', async () => {
    mockSyncState = {lastSync: new Date().toISOString(), files: {}}
    await writeLock('{not json')

    await runStatus({} as never)

    const warnings = rendererCalls.filter((c) => c.method === 'renderWarning').map((c) => String(c.args[0]))
    expect(warnings).toHaveLength(1)
    expect(warnings[0]).toStartWith('Plugin state could not be read: ')
  })
})
