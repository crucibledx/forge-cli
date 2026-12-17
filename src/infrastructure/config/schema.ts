import {z} from 'zod'

import type {LocalConflictStrategy, SourceConflictStrategy} from '@domain/config/types'
import {LOCAL_CONFLICT_STRATEGIES, SOURCE_CONFLICT_STRATEGIES} from '@domain/config/types'
import {getHarnessIds} from '@domain/harnesses'
import {isValidCron} from '@domain/scheduler'
import {sourceConfigSchema} from '@infrastructure/source'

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
  config: z.record(z.string(), z.unknown()).optional(),
})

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

/**
 * Keys the config schema drops without an error, as dotted paths: unknown top-level keys and unknown keys inside
 * `project`, `sync` and `telemetry`. Forge never reads them, so a user relying on one needs to be told.
 */
export function ignoredConfigKeys(raw: unknown): string[] {
  if (!isRecord(raw)) return []
  const ignored = Object.keys(raw).filter((key) => !Object.hasOwn(projectConfigObject.shape, key))
  for (const [section, schema] of Object.entries(NESTED_SECTIONS)) {
    const value = raw[section]
    if (isRecord(value))
      ignored.push(
        ...Object.keys(value)
          .filter((key) => !Object.hasOwn(schema.shape, key))
          .map((key) => `${section}.${key}`),
      )
  }
  return ignored
}
