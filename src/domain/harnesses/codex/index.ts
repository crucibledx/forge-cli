import {COMPONENT_FORMATS as F} from '../formats'
import {harnessesRegistry} from '../registry'
import type {HarnessDefinition} from '../types'

/**
 * Spec 0008 §1 delivers Codex its plugins at user scope; spec 0009 adds its loose skills at both scopes, in the
 * `.agents/skills/` folders Codex reads without a trust check.
 */
export const codex: HarnessDefinition = {
  id: 'codex',
  name: 'Codex',
  detection: {directories: ['~/.codex'], markerDirectories: ['.codex'], files: [], env: ['CODEX_HOME']},
  targetMappings: [{sourceGlob: 'skills/**', destination: {project: '.agents/skills/', global: '.agents/skills/'}}],
  components: {skill: {project: '.agents/skills/', global: '~/.agents/skills/', format: F.SKILL_DIR}},
  plugin: {emit: 'codex', activate: 'codex-cli', scopes: ['user']},
}

harnessesRegistry.push(codex)
