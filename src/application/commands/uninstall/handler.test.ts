import {beforeEach, describe, expect, it, mock} from 'bun:test'

import type {ProjectConfig} from '@domain/config/types'
import type {SyncState} from '@domain/sync/state'

// ─── Mock state ─────────────────────────────────────────────────────────────

let mockConfig: ProjectConfig | null = {
  version: '1',
  harnesses: [{id: 'cursor', enabled: true}],
  sources: [{name: 'default', type: 'local', path: '/tmp/src'}],
}

const mockSyncState: SyncState = {
  lastSync: '2026-06-18T12:00:00Z',
  files: {
    '.claude/rules/deploy.md': {hash: 'abc', sourceName: 'default'},
  },
}

let rendererCalls: Array<{method: string; args: unknown[]}> = []
let confirmResponse = true
let confirmCalls = 0
let stateError: Error | undefined
let schedulerInstalled = true
let schedulerUninstalled = false
let crucibleDirRemoved = false
let removedPaths: string[] = []
let leftEntries: string[] = []
let unreadableEntries: string[] = []
let deleteErrors = 0
let confinementError: Error | undefined
let confinedPaths: string[] = []
let deletedFiles: string[] = []
let keyRemovalPlanned: SyncState | undefined
let keyRemovalCommitted = false
let keyRemovalPlans = 0
let filesDeletedBeforeKeys = false

const track =
  (method: string) =>
  (...args: unknown[]) => {
    rendererCalls.push({method, args})
  }

// ─── Mocks ──────────────────────────────────────────────────────────────────

const cleanupQueries = {...(await import('../shared/source.cleanup'))}
mock.module('@infrastructure/cli/prompts', () => ({
  intro: track('intro'),
  outro: track('outro'),
  confirm: async () => {
    confirmCalls++
    return confirmResponse
  },
}))

mock.module('@infrastructure/cli/renderer', () => ({
  renderError: track('renderError'),
  renderWarning: track('renderWarning'),
  renderSuccess: track('renderSuccess'),
  renderDim: track('renderDim'),
  renderNewline: track('renderNewline'),
}))

mock.module('@infrastructure/config', () => ({
  loadProjectConfig: async () => mockConfig,
  loadSyncState: async () => {
    if (stateError) throw stateError
    return mockSyncState
  },
  removeForgeFiles: async (_root: string, paths: string[]) => {
    crucibleDirRemoved = true
    removedPaths = paths
    return {left: leftEntries, unreadable: unreadableEntries}
  },
}))

mock.module('@infrastructure/fs/confinement', () => ({
  createConfinement: async (root: string) => ({
    root,
    resolve: async (path: string) => {
      if (confinementError) throw confinementError
      confinedPaths.push(path.replaceAll('\\', '/'))
      return `${root}/${path}`
    },
  }),
}))

mock.module('@infrastructure/io', () => ({
  default: {resolveProjectRoot: () => '/tmp/project'},
}))

mock.module('@infrastructure/logger', () => ({
  createFileLogger: () => ({info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, flush: () => {}}),
}))

mock.module('@infrastructure/scheduler', () => ({
  getSchedulerBackend: () => ({
    isInstalled: async () => schedulerInstalled,
    uninstall: async () => {
      schedulerUninstalled = true
    },
  }),
}))

mock.module('../shared/source.cleanup', () => ({
  ...cleanupQueries,
  deleteSourceFiles: async (_root: string, files: string[]) => {
    deletedFiles = files
    return {cleaned: files.length - deleteErrors, errors: deleteErrors}
  },
}))

mock.module('../shared/keyed.cleanup', () => ({
  planOwnedKeyRemoval: async (_root: string, state: SyncState) => {
    keyRemovalPlanned = state
    keyRemovalPlans++
    return {operations: [], kept: []}
  },
  commitOwnedKeyRemoval: async () => {
    keyRemovalCommitted = true
    filesDeletedBeforeKeys = deletedFiles.length > 0
    return 0
  },
}))

// ─── Import after mocks ─────────────────────────────────────────────────────

const {runUninstall} = await import('./handler')

// ─── Tests ──────────────────────────────────────────────────────────────────

beforeEach(() => {
  rendererCalls = []
  confirmResponse = true
  confirmCalls = 0
  stateError = undefined
  schedulerInstalled = true
  schedulerUninstalled = false
  crucibleDirRemoved = false
  removedPaths = []
  leftEntries = []
  unreadableEntries = []
  deleteErrors = 0
  confinementError = undefined
  confinedPaths = []
  deletedFiles = []
  keyRemovalPlanned = undefined
  keyRemovalCommitted = false
  keyRemovalPlans = 0
  filesDeletedBeforeKeys = false
  delete mockSyncState.files['.claude/settings.local.json']
  delete mockSyncState.files['.factory/droids/mine.md']
  mockConfig = {
    version: '1',
    harnesses: [{id: 'cursor', enabled: true}],
    sources: [{name: 'default', type: 'local', path: '/tmp/src'}],
  }
})

describe('runUninstall', () => {
  it('removes scheduler, synced files, and .crucible dir when confirmed', async () => {
    await runUninstall()

    expect(schedulerUninstalled).toBe(true)
    expect(deletedFiles).toEqual(['.claude/rules/deploy.md'])
    expect(crucibleDirRemoved).toBe(true)
    const methods = rendererCalls.map((c) => c.method)
    expect(methods.filter((m) => m === 'renderSuccess').length).toBeGreaterThanOrEqual(3)
  })

  it('does nothing when user declines confirmation', async () => {
    confirmResponse = false
    await runUninstall()

    expect(schedulerUninstalled).toBe(false)
    expect(crucibleDirRemoved).toBe(false)
    expect(rendererCalls.some((c) => c.method === 'outro' && String(c.args[0]).includes('cancelled'))).toBe(true)
  })

  it('refuses invalid tracked state before prompting or removing anything', async () => {
    stateError = new Error('Ambiguous tracked backslash path on POSIX: notes/a\\b.md')

    await expect(runUninstall()).rejects.toThrow('Ambiguous tracked backslash path')

    expect(confirmCalls).toBe(0)
    expect(schedulerUninstalled).toBe(false)
    expect(deletedFiles).toEqual([])
    expect(crucibleDirRemoved).toBe(false)
  })

  it('0003-AC-13 plans keyed removal before the prompt, re-plans after it and never deletes a shared settings file', async () => {
    mockSyncState.files['.claude/settings.local.json'] = {
      hash: 'a'.repeat(64),
      sourceName: 'plugin',
      baseline: 'installed',
      ownedKeys: {'enabledPlugins["foo@crucible-forge-user"]': 'b'.repeat(64)},
    }
    confirmResponse = false
    await runUninstall()
    expect(keyRemovalPlanned).toBe(mockSyncState)
    expect(keyRemovalPlans).toBe(1)
    expect(keyRemovalCommitted).toBe(false)

    confirmResponse = true
    keyRemovalPlans = 0
    await runUninstall()
    expect(keyRemovalPlans).toBe(2)
    expect(keyRemovalCommitted).toBe(true)
    expect(filesDeletedBeforeKeys).toBe(false)
    expect(deletedFiles).toEqual(['.claude/rules/deploy.md'])
  })

  it('keeps synced files that were there before forge and names them', async () => {
    mockSyncState.files['.factory/droids/mine.md'] = {
      hash: 'c'.repeat(64),
      sourceName: 'default',
      baseline: 'installed',
      preexisting: true,
    }
    await runUninstall({yes: true})

    expect(deletedFiles).toEqual(['.claude/rules/deploy.md'])
    const dim = rendererCalls.filter((c) => c.method === 'renderDim').map((c) => String(c.args[0]))
    expect(dim).toContain(
      'Kept 1 synced file(s) that were there before forge first synced them: .factory/droids/mine.md',
    )
  })

  it("removes only forge's own paths under .crucible and names what is left", async () => {
    leftEntries = ['.crucible/forge/logs', '.crucible/forge/reports']
    await runUninstall({yes: true})

    expect(removedPaths.map((path) => path.replaceAll('\\', '/')).sort()).toEqual([
      '.crucible/compile',
      '.crucible/forge.config.yaml',
      '.crucible/forge.lock',
      '.crucible/forge/compile',
      '.crucible/forge/forge.lock',
      '.crucible/forge/marketplaces/activation.json',
      '.crucible/forge/marketplaces/codex',
      '.crucible/forge/marketplaces/codex-activation.json',
      '.crucible/forge/marketplaces/crucible-forge-user',
      '.crucible/forge/plugins',
      '.crucible/plugins',
      '.crucible/sync-state.json',
    ])
    const dim = rendererCalls.filter((c) => c.method === 'renderDim').map((c) => String(c.args[0]))
    expect(dim).toContain(
      'Kept files forge does not remove on uninstall: .crucible/forge/logs, .crucible/forge/reports',
    )
  })

  it('skips scheduler when not installed', async () => {
    schedulerInstalled = false
    await runUninstall()

    expect(schedulerUninstalled).toBe(false)
    expect(crucibleDirRemoved).toBe(true)
  })

  it('refuses a path that leads through a symlink before prompting or changing anything', async () => {
    confinementError = new Error('Unsafe path ".crucible/forge/plugins": symlink/reparse point below root')

    await expect(runUninstall()).rejects.toThrow('symlink/reparse point below root')

    expect(confirmCalls).toBe(0)
    expect(schedulerUninstalled).toBe(false)
    expect(keyRemovalCommitted).toBe(false)
    expect(deletedFiles).toEqual([])
    expect(crucibleDirRemoved).toBe(false)
  })

  it('checks every forge path and every created synced file before the prompt', async () => {
    confirmResponse = false
    await runUninstall()
    expect(confinedPaths).toContain('.crucible/forge/plugins')
    expect(confinedPaths).toContain('.claude/rules/deploy.md')
  })

  it('warns about synced files it could not remove and directories it could not list', async () => {
    deleteErrors = 1
    unreadableEntries = ['.crucible (EACCES)']
    await runUninstall({yes: true})

    const warnings = rendererCalls.filter((c) => c.method === 'renderWarning').map((c) => String(c.args[0]))
    expect(warnings).toEqual([
      'Could not remove 1 synced file(s); they are still on disk.',
      'Could not list .crucible (EACCES) to check what is left; it may still hold files forge did not remove.',
    ])
  })
})
