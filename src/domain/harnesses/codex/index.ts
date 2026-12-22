import {harnessesRegistry} from '../registry'
import type {HarnessDefinition} from '../types'

/**
 * Spec 0008 §1: Codex installs plugins only under `$CODEX_HOME`, so forge delivers it user-scope plugins and nothing
 * else. Loose resources have no Codex mapping and are reported as not delivered.
 */
export const codex: HarnessDefinition = {
  id: 'codex',
  name: 'Codex',
  detection: {directories: ['~/.codex'], files: [], env: ['CODEX_HOME']},
  targetMappings: [],
  components: {},
  plugin: {emit: 'codex', activate: 'codex-cli', scopes: ['user']},
}

harnessesRegistry.push(codex)
