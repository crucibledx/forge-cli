import {existsSync, mkdtempSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'

import {beforeEach, describe, expect, it, mock} from 'bun:test'

import type {SyncState} from '@domain/sync/state'

// ─── Mock state ─────────────────────────────────────────────────────────────

let rendererCalls: Array<{method: string; args: unknown[]}> = []
let stateError: Error | undefined
let mockConfig: unknown = {
  version: '1',
  harnesses: [{id: 'claude-code', enabled: true}],
  sources: [
    {name: 'team-rules', type: 'local', path: '/tmp/source'},
    {name: 'org-standards', type: 'git', url: 'https://github.com/org/standards'},
  ],
}

const defaultSyncState: SyncState = {
  lastSync: '2026-06-10T08:00:00.000Z',
  files: {
    '.claude/rules/deploy.md': {hash: 'abc', sourceName: 'team-rules'},
    '.claude/rules/test.md': {hash: 'def', sourceName: 'team-rules'},
    '.claude/rules/lint.md': {hash: 'ghi', sourceName: 'org-standards'},
  },
}
let mockSyncState = defaultSyncState
// File cleanup resolves paths inside a real project root.
const projectRoot = mkdtempSync(join(tmpdir(), 'source-handler-'))

const track =
  (method: string) =>
  (...args: unknown[]) => {
    rendererCalls.push({method, args})
  }

const selectMock = mock(() => Promise.resolve('team-rules'))
const confirmMock = mock(() => Promise.resolve(true))
const writeProjectConfigMock = mock(() => Promise.resolve('/tmp/config'))
const writeSyncStateMock = mock(() => Promise.resolve())

// ─── Mocks ──────────────────────────────────────────────────────────────────

mock.module('@infrastructure/cli/renderer', () => ({
  renderHeader: track('renderHeader'),
  renderInfo: track('renderInfo'),
  renderDim: track('renderDim'),
  renderError: track('renderError'),
  renderWarning: track('renderWarning'),
  renderSuccess: track('renderSuccess'),
  renderNewline: track('renderNewline'),
}))

mock.module('@infrastructure/cli/prompts', () => ({
  select: selectMock,
  confirm: confirmMock,
  text: mock(() => Promise.resolve('new-source')),
}))

mock.module('@infrastructure/config', () => ({
  loadProjectConfig: async () => mockConfig,
  loadSyncState: async () => {
    if (stateError) throw stateError
    return mockSyncState
  },
  writeProjectConfig: writeProjectConfigMock,
  writeSyncState: writeSyncStateMock,
}))

mock.module('@infrastructure/io', () => ({
  default: {
    resolveProjectRoot: () => projectRoot,
    buildContext: async () => ({projectRoot, projectConfig: mockConfig, globalConfig: null}),
  },
}))

mock.module('@infrastructure/logger', () => ({
  createFileLogger: () => ({info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, flush: () => {}}),
}))

mock.module('@infrastructure/source', () => ({
  getSourceLoaderOptions: () => [{value: 'local', label: 'Local directory'}],
  getSourceLoader: () => ({
    alias: 'local',
    label: 'Local',
    configure: async () => ({name: 'new-source', type: 'local', path: '/tmp/new'}),
    load: async () => ({localPath: '/tmp/new', fresh: true}),
  }),
}))

// source.cleanup is NOT mocked — pure functions, tested independently

// ─── Import after mocks ─────────────────────────────────────────────────────

const {runSourceList, runSourceAdd, runSourceEdit, runSourceRemove} = await import('./handler')

// ─── Tests ──────────────────────────────────────────────────────────────────

beforeEach(() => {
  rendererCalls = []
  stateError = undefined
  mockSyncState = defaultSyncState
  selectMock.mockClear()
  confirmMock.mockClear()
  writeProjectConfigMock.mockClear()
  writeSyncStateMock.mockClear()
  mockConfig = {
    version: '1',
    harnesses: [{id: 'claude-code', enabled: true}],
    sources: [
      {name: 'team-rules', type: 'local', path: '/tmp/source'},
      {name: 'org-standards', type: 'git', url: 'https://github.com/org/standards'},
    ],
  }
})

describe('runSourceList', () => {
  it('renders source entries with file counts', async () => {
    await runSourceList()

    const methods = rendererCalls.map((c) => c.method)
    expect(methods).toContain('renderHeader')
    expect(methods).toContain('renderInfo')
    expect(methods).toContain('renderDim')
  })
})

describe('runSourceAdd', () => {
  it('writes updated config with new source', async () => {
    await runSourceAdd()

    expect(writeProjectConfigMock).toHaveBeenCalled()
    expect(rendererCalls.some((c) => c.method === 'renderSuccess')).toBe(true)
  })
})

describe('runSourceEdit', () => {
  it('writes updated config after editing source', async () => {
    selectMock.mockResolvedValueOnce('team-rules')
    await runSourceEdit()

    expect(selectMock).toHaveBeenCalled()
    expect(writeProjectConfigMock).toHaveBeenCalled()
    expect(rendererCalls.some((c) => c.method === 'renderSuccess')).toBe(true)
  })

  it('shows no-sources warning when sources are empty', async () => {
    mockConfig = {version: '1', harnesses: [], sources: []}
    await runSourceEdit()

    expect(writeProjectConfigMock).not.toHaveBeenCalled()
    expect(rendererCalls.some((c) => c.method === 'renderWarning')).toBe(true)
  })
})

describe('runSourceRemove', () => {
  it('refuses invalid tracked state before deleting files or writing state and config', async () => {
    stateError = new Error('Ambiguous tracked backslash path on POSIX: notes/a\\b.md')

    await expect(runSourceRemove()).rejects.toThrow('Ambiguous tracked backslash path')

    expect(writeSyncStateMock).not.toHaveBeenCalled()
    expect(writeProjectConfigMock).not.toHaveBeenCalled()
  })

  it('removes source and cleans files when confirmed', async () => {
    await runSourceRemove()

    expect(selectMock).toHaveBeenCalled()
    expect(confirmMock).toHaveBeenCalledTimes(2) // confirm remove + confirm clean
    expect(writeProjectConfigMock).toHaveBeenCalled()
    expect(writeSyncStateMock).toHaveBeenCalled()
    expect(rendererCalls.some((c) => c.method === 'renderSuccess')).toBe(true)
  })

  it('stops tracking adopted files of a source that has nothing to delete', async () => {
    mockSyncState = {
      lastSync: '2026-06-10T08:00:00.000Z',
      files: {
        '.factory/droids/mine.md': {hash: 'jkl', sourceName: 'team-rules', preexisting: true},
        '.claude/rules/lint.md': {hash: 'ghi', sourceName: 'org-standards'},
      },
    }
    await runSourceRemove()

    expect(confirmMock).toHaveBeenCalledTimes(1)
    expect(writeSyncStateMock).toHaveBeenCalledWith(projectRoot, {
      lastSync: '2026-06-10T08:00:00.000Z',
      files: {'.claude/rules/lint.md': {hash: 'ghi', sourceName: 'org-standards'}},
    })
    expect(writeProjectConfigMock).toHaveBeenCalled()
  })

  it('stops tracking adopted files but keeps created ones tracked and on disk when cleanup is declined', async () => {
    mockSyncState = {
      lastSync: '',
      files: {
        '.claude/rules/deploy.md': {hash: 'abc', sourceName: 'team-rules'},
        '.factory/droids/mine.md': {hash: 'jkl', sourceName: 'team-rules', preexisting: true},
      },
    }
    await mkdir(join(projectRoot, '.claude', 'rules'), {recursive: true})
    await writeFile(join(projectRoot, '.claude', 'rules', 'deploy.md'), '# Deploy')
    confirmMock.mockResolvedValueOnce(true).mockResolvedValueOnce(false)

    await runSourceRemove()

    expect(writeSyncStateMock).toHaveBeenCalledWith(projectRoot, {
      lastSync: '',
      files: {'.claude/rules/deploy.md': {hash: 'abc', sourceName: 'team-rules'}},
    })
    expect(existsSync(join(projectRoot, '.claude', 'rules', 'deploy.md'))).toBe(true)
  })
})
