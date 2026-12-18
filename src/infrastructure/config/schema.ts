import {z} from 'zod'

import type {LocalConflictStrategy, SourceConflictStrategy} from '@domain/config/types'
import {LOCAL_CONFLICT_STRATEGIES, SOURCE_CONFLICT_STRATEGIES} from '@domain/config/types'
import type {HarnessConfig} from '@domain/harnesses'
import {getHarnessIds} from '@domain/harnesses'
import type {PluginActivation} from '@domain/plugins'
import {PLUGIN_ACTIVATIONS, PLUGIN_HARNESSES} from '@domain/plugins'
import {isValidCron} from '@domain/scheduler'
import {sourceConfigSchema, sourceSchemaKeys} from '@infrastructure/source'

import {pluginsConfigSchema} from '../plugins/config-schema'
import {compileConfigSchema} from './compile-schema'

const sourceConflictValues = Object.values(SOURCE_CONFLICT_STRATEGIES) as [
  SourceConflictStrategy,
  ...SourceConflictStrategy[],
]
const localConflictValues = Object.values(LOCAL_CONFLICT_STRATEGIES) as [
  LocalConflictStrategy,
  ...LocalConflictStrategy[],
]

export const HARNESS_KEY_MESSAGES = {
  both: 'Config has both `harnesses:` and `assistants:`. Keep one: `assistants:` is the old name of `harnesses:`.',
  missing: 'Config needs a `harnesses:` list.',
}

const harnessIdSchema = z.enum(getHarnessIds() as [string, ...string[]])

const harnessConfigSchema = z.object({
  id: harnessIdSchema,
  enabled: z.boolean(),
  plugin_activation: z.enum(Object.values(PLUGIN_ACTIVATIONS) as [PluginActivation, ...PluginActivation[]]).optional(),
  config: z.record(z.string(), z.unknown()).optional(),
})

const WHERE_VALID = 'it is valid only on the droid entry of the user config (~/.crucible/forge.config.yaml)'
export const PLUGIN_ACTIVATION_MESSAGES = {
  otherHarness: (id: string) => `\`plugin_activation\` is set on the ${id} harness entry, but ${WHERE_VALID}.`,
  projectConfig: `\`plugin_activation\` is set in a project config, but ${WHERE_VALID}: project plugins are always activated through settings.`,
}

/** A config key the schema accepts but this config file may not use. */
export class MisplacedConfigKeyError extends Error {
  override name = 'MisplacedConfigKeyError'
}

/**
 * Spec 0003 §5: `plugin_activation` covers user-scope plugins only, since Droid's CLI writes a project install into
 * the shared `.factory/settings.json`. Returns the error message, or null when the key is where it may be.
 */
export function misplacedPluginActivation(harnesses: readonly HarnessConfig[], userConfig: boolean): string | null {
  const entry = harnesses.find(
    (harness) => harness.plugin_activation !== undefined && (!userConfig || harness.id !== PLUGIN_HARNESSES.DROID),
  )
  if (!entry) return null
  return userConfig ? PLUGIN_ACTIVATION_MESSAGES.otherHarness(entry.id) : PLUGIN_ACTIVATION_MESSAGES.projectConfig
}

const syncConfigObject = z.object({
  source_conflict_strategy: z.enum(sourceConflictValues).optional(),
  local_conflict_strategy: z.enum(localConflictValues).optional(),
  backup: z.boolean().optional(),
  keep_local: z.boolean().optional(),
  schedule: z
    .string()
    .refine((v) => isValidCron(v), {message: 'Invalid cron expression'})
    .optional(),
})

const telemetryConfigObject = z.object({
  enabled: z.boolean().optional(),
  backend: z.string().optional(),
})

const projectMetadataObject = z.object({
  name: z.string(),
  description: z.string().optional(),
})

const projectConfigObject = z.object({
  version: z.string(),
  project: projectMetadataObject.optional(),
  harnesses: z.array(harnessConfigSchema).optional(),
  // Read alias for configs written before the harness rename; removed at v1.0.
  assistants: z.array(harnessConfigSchema).optional(),
  source: sourceConfigSchema.optional(),
  sources: z.array(sourceConfigSchema).optional(),
  plugins: pluginsConfigSchema.optional(),
  compile: compileConfigSchema.optional(),
  sync: syncConfigObject.optional(),
  telemetry: telemetryConfigObject.optional(),
  lastSync: z.string().optional(),
})

export const projectConfigSchema = projectConfigObject
  .superRefine((config, ctx) => {
    if (config.harnesses && config.assistants)
      ctx.addIssue({code: 'custom', path: ['assistants'], message: HARNESS_KEY_MESSAGES.both})
    else if (!config.harnesses && !config.assistants)
      ctx.addIssue({code: 'custom', path: ['harnesses'], message: HARNESS_KEY_MESSAGES.missing})
  })
  .transform(({source, sources, assistants, harnesses, ...rest}) => ({
    ...rest,
    harnesses: harnesses ?? assistants ?? [],
    sources: sources ?? (source ? [source] : []),
  }))

export const globalConfigSchema = projectConfigSchema

const NESTED_SECTIONS = {project: projectMetadataObject, sync: syncConfigObject, telemetry: telemetryConfigObject}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A harness entry's `config:` map is accepted, so configs copied from the old reference still load, but never read. */
const HARNESS_KEYS_READ = ['id', 'enabled', 'plugin_activation']

/**
 * Keys the config schema drops without an error, as dotted paths: unknown top-level keys, unknown keys inside
 * `project`, `sync` and `telemetry`, and unread keys of each `harnesses[i]` and `sources[i]` entry. Forge never reads
 * them, so a user relying on one needs to be told. An entry the schema rejects (no record, unknown source type) is
 * left to the parse error.
 */
export function ignoredConfigKeys(raw: unknown): string[] {
  if (!isRecord(raw)) return []
  const ignored = Object.keys(raw).filter((key) => !Object.hasOwn(projectConfigObject.shape, key))
  const unread = (path: string, value: unknown, read: (key: string) => boolean) => {
    if (isRecord(value))
      ignored.push(
        ...Object.keys(value)
          .filter((key) => !read(key))
          .map((key) => `${path}.${key}`),
      )
  }
  for (const [section, schema] of Object.entries(NESTED_SECTIONS))
    unread(section, raw[section], (key) => Object.hasOwn(schema.shape, key))
  for (const list of ['harnesses', 'assistants'])
    entries(raw[list]).forEach((entry, i) => unread(`${list}[${i}]`, entry, (key) => HARNESS_KEYS_READ.includes(key)))
  const unreadSource = (path: string, entry: unknown) => {
    const keys = isRecord(entry) ? sourceSchemaKeys(entry.type) : undefined
    if (keys) unread(path, entry, (key) => keys.includes(key))
  }
  entries(raw.sources).forEach((entry, i) => unreadSource(`sources[${i}]`, entry))
  unreadSource('source', raw.source)
  return ignored
}

const entries = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])
