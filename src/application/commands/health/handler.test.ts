import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {afterEach, beforeEach, describe, expect, it, mock} from 'bun:test'

import {emptyPluginLock} from '@domain/plugins'
import {emptySyncState} from '@domain/sync/state'
import {PLUGIN_LOCK_PATHS, serializePluginLock} from '@infrastructure/plugins'

import {CommandError} from '../types'
import {HEALTH_MESSAGES as M} from './messages'

// ─── Shared mock state ────────────────────────────────────────────────────────

let rendererCalls: Array<{method: string; args: unknown[]}> = []
let mockHasConfig = true
let mockLatestReport: unknown = null
let mockIgnoredKeys: string[] = []

const getDir = useTmpDir('forge-health-handler')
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
  renderHeader: track('renderHeader'),
  renderSyncFile: track('renderSyncFile'),
  renderDriftFile: track('renderDriftFile'),
  renderDetectionResults: track('renderDetectionResults'),
  renderOutputEntries: track('renderOutputEntries'),
}))

mock.module('@infrastructure/config', () => ({
  loadSyncState: async () => emptySyncState(),
  writeProjectConfig: async () => {},
  writeSyncState: async () => {},
}))

mock.module('@infrastructure/fs', () => ({
  readDiskContents: async () => ({}),
  resolveExecutable: () => '/usr/local/bin/forge',
}))

mock.module('@infrastructure/io', () => ({
  default: {
    resolveProjectRoot: () => mockRoot,
    buildContext: async () => ({
      projectRoot: mockRoot,
      projectConfig: mockHasConfig
        ? {harnesses: [{id: 'claude-code', enabled: true}], sources: [], sync: {schedule: '0 9 * * 1'}}
        : null,
      hasProjectConfig: mockHasConfig,
      ignoredConfigKeys: mockIgnoredKeys,
    }),
  },
}))

mock.module('@infrastructure/logger', () => ({
  getLogDir: () => '/fake/.crucible/forge/logs',
  createFileLogger: () => ({
    info: () => {},
    warn: () => {},
    error: () => {},
    debug: () => {},
    trace: () => {},
    flush: () => {},
    rotate: async () => {},
    readRecent: async () => [],
    getLogDir: () => '/fake/.crucible/forge/logs',
  }),
}))

mock.module('@infrastructure/report', () => ({
  createReportService: () => ({
    readLatest: async () => mockLatestReport,
    readHistory: async () => (mockLatestReport ? [mockLatestReport] : []),
    writeReport: async () => {},
    rotate: async () => {},
    getReportDir: () => '/fake/.crucible/forge/reports',
  }),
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
  getSourceLoader: () => ({
    load: async () => {
      throw new Error('not reachable')
    },
  }),
}))

// ─── Import after mocks ──────────────────────────────────────────────────────

const {runHealth} = await import('./handler')

// ─── Tests ───────────────────────────────────────────────────────────────────

beforeEach(() => {
  rendererCalls = []
  mockHasConfig = true
  mockLatestReport = null
  mockIgnoredKeys = []
  mockRoot = getDir()
})

afterEach(() => {
  mock.restore()
})

describe('runHealth', () => {
  it('throws CommandError when no config found', async () => {
    mockHasConfig = false
    await expect(runHealth({} as never)).rejects.toThrow(CommandError)
  })

  it('shows "never" when no report exists', async () => {
    await runHealth({} as never)

    const dimCalls = rendererCalls.filter((c) => c.method === 'renderDim')
    expect(dimCalls.some((c) => (c.args[0] as string).includes('never'))).toBe(true)
    const infoCalls = rendererCalls.filter((c) => c.method === 'renderInfo').map((c) => c.args[0])
    expect(infoCalls).toContain('No sync reports found. Run `forge sync` first.')
  })

  it('shows last sync time when report exists', async () => {
    mockLatestReport = {
      timestamp: new Date().toISOString(),
      success: true,
      files: {synced: 5},
      drift: {detected: false},
    }

    await runHealth({} as never)

    const dimCalls = rendererCalls.filter((c) => c.method === 'renderDim')
    expect(dimCalls.some((c) => (c.args[0] as string).includes('just now'))).toBe(true)
    expect(rendererCalls.filter((c) => c.method === 'renderInfo')).toEqual([])
  })

  it('renders header', async () => {
    await runHealth({} as never)

    const headerCalls = rendererCalls.filter((c) => c.method === 'renderHeader')
    expect(headerCalls).toHaveLength(1)
    expect(headerCalls[0].args[0]).toBe(M.header)
  })

  it('shows sources and harnesses', async () => {
    await runHealth({} as never)

    const dimCalls = rendererCalls.filter((c) => c.method === 'renderDim')
    expect(dimCalls.some((c) => (c.args[0] as string).includes('0 configured'))).toBe(true)
    expect(dimCalls.some((c) => (c.args[0] as string).includes('claude-code'))).toBe(true)
  })

  it('warns about config keys forge does not read, only when there are some', async () => {
    await runHealth({} as never)
    expect(rendererCalls.filter((c) => c.method === 'renderWarning')).toEqual([])

    mockIgnoredKeys = ['targets', 'sync.conflict_strategy']
    await runHealth({} as never)
    expect(rendererCalls.filter((c) => c.method === 'renderWarning').map((c) => c.args[0])).toEqual([
      'forge.config.yaml has keys forge does not read; they have no effect: targets, sync.conflict_strategy',
    ])
  })
  it('counts locked plugins and lists their drift from the real lock and cache (0003 AC-20)', async () => {
    await runHealth({} as never)
    expect(rendererCalls.map((c) => c.args[0])).toContain(M.plugins(0, 0))

    rendererCalls = []
    await writeLock(helloLock)
    await runHealth({} as never)
    const lines = rendererCalls.map((c) => `${c.method} ${String(c.args[0])}`)
    expect(lines).toContain('renderDim Plugins:          1 locked, 4 drift item(s)')
    expect(lines).toContain('renderWarning hello: .crucible/plugins/hello/1.0.0/droid is missing from the cache')
  })

  it('says plugins were not checked, and why, when the lock cannot be read', async () => {
    await writeLock('{not json')
    await runHealth({} as never)
    const dims = rendererCalls.filter((c) => c.method === 'renderDim').map((c) => String(c.args[0]))
    expect(dims.some((line) => line.startsWith('Plugins:          not checked ('))).toBe(true)
  })
})
