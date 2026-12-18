import {
  CRUCIBLE_LOOP_GIT,
  HELLO_PLUGIN_V1,
  HELLO_PLUGIN_V2,
  NATIVE_CODEX_GIT,
  VERSIONLESS_GIT_INSIDE,
  VERSIONLESS_GIT_OUTSIDE,
  VERSIONLESS_GIT_V1,
} from './plugin-packages'
import {RULE_WITH_PATHS, SKILL_DEPLOY} from './sources'

/** Frozen history generation and lookup share these exact branch/content mappings. */
export const gitFixtures: ReadonlyArray<readonly [string, Readonly<Record<string, string>>]> = [
  ['fixture-skills', {'skills/deploy.md': SKILL_DEPLOY}],
  ['fixture-rules', {'rules/api.md': RULE_WITH_PATHS}],
  ['fixture-feature', {'skills/feature.md': '# Feature branch skill'}],
  ['fixture-team', {'skills/review.md': '# Review skill'}],
  ['fixture-plugin-v1', HELLO_PLUGIN_V1],
  ['fixture-plugin-v2', HELLO_PLUGIN_V2],
  ['fixture-crucible-loop', CRUCIBLE_LOOP_GIT],
  ['fixture-versionless-v1', VERSIONLESS_GIT_V1],
  ['fixture-versionless-outside', VERSIONLESS_GIT_OUTSIDE],
  ['fixture-versionless-inside', VERSIONLESS_GIT_INSIDE],
  ['fixture-native-codex', NATIVE_CODEX_GIT],
]
