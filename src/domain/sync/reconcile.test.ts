import {expect, it} from 'bun:test'

import {reconcileState} from './reconcile'
import {hashContent} from './state'
import type {SyncFileSummary} from './types'

it('AC-6 reconciles installed, retained unknown, skipped new and deleted entries without mutating the baseline', () => {
  const target = {
    targetPath: '.claude/rules/current.md',
    sourcePath: 'rules/current.md',
    harnessId: 'claude-code',
    sourceName: 'team',
    content: 'actually installed',
  }
  const previous = {
    lastSync: 'old',
    files: {
      'disabled.md': {hash: hashContent('disabled'), sourceName: 'removed'},
      'stale.md': {hash: hashContent('stale'), sourceName: 'removed'},
    },
  }
  const before = structuredClone(previous)
  const summary = (path: string, status: SyncFileSummary['status']): SyncFileSummary => ({
    targetPath: path,
    sourcePath: '',
    harnessId: target.harnessId,
    status,
  })
  for (const status of ['new', 'update', 'no_change'] as const) {
    const state = reconcileState(
      previous,
      [target],
      [summary(target.targetPath, status), summary('never-installed.md', 'skipped'), summary('stale.md', 'deleted')],
      'new timestamp',
    )
    expect(state).toEqual({
      version: 3,
      lastSync: 'new timestamp',
      files: {
        'disabled.md': {...previous.files['disabled.md'], baseline: 'legacy-unknown'},
        [target.targetPath]: {
          hash: hashContent(target.content),
          sourceName: 'team',
          baseline: 'installed',
          ...(status === 'new' ? {} : {preexisting: true}),
        },
      },
    })
  }
  expect(previous).toEqual(before)
  expect(() => reconcileState(previous, [], [summary(target.targetPath, 'update')], 'now')).toThrow(
    'Missing reconciled target',
  )
})

it('marks a file already on disk when first tracked as preexisting, keeps either mark and drops a released entry', () => {
  const target = (path: string) => ({
    targetPath: path,
    sourcePath: path,
    harnessId: 'droid',
    sourceName: 'team',
    content: 'next',
  })
  const summary = (path: string, status: SyncFileSummary['status']): SyncFileSummary => ({
    targetPath: path,
    sourcePath: '',
    harnessId: 'droid',
    status,
  })
  const tracked = (preexisting: boolean) => ({
    hash: hashContent('before'),
    sourceName: 'team',
    baseline: 'installed' as const,
    ...(preexisting ? {preexisting: true as const} : {}),
  })
  const previous = {
    lastSync: 'old',
    files: {adopted: tracked(true), created: tracked(false), released: tracked(true)},
  }
  const state = reconcileState(
    previous,
    [target('adopted'), target('created'), target('found')],
    [
      summary('adopted', 'update'),
      summary('created', 'no_change'),
      summary('found', 'no_change'),
      summary('released', 'released'),
    ],
    'now',
  )
  const installed = {hash: hashContent('next'), sourceName: 'team', baseline: 'installed' as const}
  expect(state.files).toEqual({
    adopted: {...installed, preexisting: true},
    created: installed,
    found: {...installed, preexisting: true},
  })
})
