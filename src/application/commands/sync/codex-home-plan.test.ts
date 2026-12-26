import {mkdir, writeFile} from 'node:fs/promises'
import {join} from 'node:path'

import {useTmpDir} from '@test-helpers/tmp'
import {afterEach, expect, it} from 'bun:test'

import {SYNC_CONFIG_DEFAULTS} from '@domain/config/types'
import type {HarnessDefinition} from '@domain/harnesses'
import {withDestinationVars} from '@domain/harnesses'
import {setGlobalMode} from '@domain/scope'
import type {SyncState} from '@domain/sync/state'
import {hashContent} from '@domain/sync/state'
import type {ResolvedTarget} from '@domain/sync/types'
import {MUTATION_TYPES as MT, SYNC_FILE_STATUSES as S} from '@domain/sync/types'

import {buildPlan} from './handler'

const dir = useTmpDir('codex-home-plan')
afterEach(() => setGlobalMode(false))

const codexLike: HarnessDefinition = {
  id: 'codex',
  name: 'Codex',
  detection: {directories: [], files: []},
  targetMappings: [{sourceGlob: 'agents/**', destination: {project: '.codex/agents/', global: '$CODEX_HOME/agents/'}}],
  components: {},
}

const installed = (content: string) => ({
  hash: hashContent(content),
  sourceName: 'local',
  baseline: 'installed' as const,
})

it('0009-AC-4/AC-5 plans under the resolved $CODEX_HOME, deletes what is stale there and retains the old home', async () => {
  setGlobalMode(true)
  const root = dir()
  for (const [path, content] of [
    ['new/agents/stale.toml', 'stale'],
    ['old/agents/reviewer.toml', 'old'],
  ]) {
    await mkdir(join(root, path, '..'), {recursive: true})
    await writeFile(join(root, path), content)
  }
  const state: SyncState = {
    version: 2,
    lastSync: '2026-12-01T00:00:00.000Z',
    files: {'new/agents/stale.toml': installed('stale'), 'old/agents/reviewer.toml': installed('old')},
  }
  const target: ResolvedTarget = {
    sourcePath: 'agents/reviewer.toml',
    targetPath: 'new/agents/reviewer.toml',
    content: 'new',
    harnessId: 'codex',
    sourceName: 'local',
  }
  const config = {...SYNC_CONFIG_DEFAULTS, keep_local: false}
  const harnesses = withDestinationVars([codexLike], {CODEX_HOME: 'new'}, true)
  const plan = await buildPlan(root, [target], state, config, new Set(['codex']), {harnesses})
  expect(plan.summaries.map(({targetPath, status}) => [targetPath, status])).toEqual([
    ['new/agents/reviewer.toml', S.NEW],
    ['new/agents/stale.toml', S.DELETED],
  ])
  expect(plan.mutations.map(({type, path}) => [type, path])).toEqual([
    [MT.FILE_WRITE, 'new/agents/reviewer.toml'],
    [MT.FILE_DELETE, 'new/agents/stale.toml'],
  ])
  expect(plan.warnings).toEqual([
    'Retaining tracked path with disabled, unknown or ambiguous ownership: old/agents/reviewer.toml',
  ])
})
