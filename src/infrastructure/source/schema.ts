import {z} from 'zod'

import type {Source} from '@domain/config/types'

import {loadersRegistry} from './registry'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const schemas = loadersRegistry.map((l) => l.configSchema) as [z.ZodObject<any>, ...z.ZodObject<any>[]]

export const sourceConfigSchema = z.discriminatedUnion('type', schemas) as unknown as z.ZodType<Source>

/** The keys the schema of source `type` reads, or undefined for a type no loader handles. */
export function sourceSchemaKeys(type: unknown): string[] | undefined {
  const loader = loadersRegistry.find((entry) => entry.alias === type)
  return loader ? Object.keys((loader.configSchema as z.ZodObject).shape) : undefined
}
