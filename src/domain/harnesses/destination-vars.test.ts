import './index'

import {afterEach, describe, expect, it} from 'bun:test'

import {setGlobalMode} from '../scope'
import {withDestinationVars} from './destination-vars'
import {getAllHarnesses, resolveHarnessByPath, resolveHarnessBySettingsPath} from './registry'
import type {HarnessDefinition} from './types'

afterEach(() => setGlobalMode(false))

const codexLike: HarnessDefinition = {
  id: 'codex',
  name: 'Codex',
  detection: {directories: [], files: []},
  targetMappings: [
    {sourceGlob: 'skills/**', destination: {project: '.agents/skills/', global: '.agents/skills/'}},
    {sourceGlob: 'agents/**', destination: {project: '.codex/agents/', global: '$CODEX_HOME/agents/'}},
  ],
  components: {},
}

describe('0009-AC-4 withDestinationVars', () => {
  it('replaces $CODEX_HOME with its home-relative value at user scope', () => {
    setGlobalMode(true)
    const [codex] = withDestinationVars([codexLike], {CODEX_HOME: 'tools/codex'})
    expect(codex.targetMappings.map(({destination}) => destination)).toEqual([
      {project: '.agents/skills/', global: '.agents/skills/'},
      {project: '.codex/agents/', global: 'tools/codex/agents/'},
    ])
  })

  it('leaves out a user-scope mapping whose variable has no value, and keeps it at project scope', () => {
    setGlobalMode(true)
    expect(withDestinationVars([codexLike], {CODEX_HOME: null})[0].targetMappings).toHaveLength(1)
    setGlobalMode(false)
    const [project] = withDestinationVars([codexLike], {CODEX_HOME: null})
    expect(project.targetMappings.map(({destination}) => destination.project)).toEqual([
      '.agents/skills/',
      '.codex/agents/',
    ])
  })

  it('returns new definitions and leaves the registry unchanged', () => {
    setGlobalMode(true)
    const before = structuredClone(getAllHarnesses())
    const input = structuredClone(codexLike)
    const resolved = withDestinationVars([...getAllHarnesses(), input], {CODEX_HOME: '.codex'})
    expect(getAllHarnesses()).toEqual(before)
    expect(input).toEqual(codexLike)
    expect(resolved.at(-1)!.targetMappings[1].destination.global).toBe('.codex/agents/')
  })
})

describe('0009-AC-4 owner resolution over the run definitions', () => {
  it('resolves a tracked path under the resolved $CODEX_HOME only through the given definitions', () => {
    setGlobalMode(true)
    const harnesses = withDestinationVars([codexLike], {CODEX_HOME: 'tools/codex'})
    expect(resolveHarnessByPath('tools/codex/agents/reviewer.toml', harnesses)?.id).toBe('codex')
    expect(resolveHarnessByPath('tools/codex/agents/reviewer.toml')).toBeUndefined()
    expect(resolveHarnessBySettingsPath('tools/codex/settings.json', harnesses)?.id).toBe('codex')
  })
})
