import {readFile} from 'node:fs/promises'
import {join} from 'node:path'

import {z} from 'zod'

import type {PluginLock, PluginScope} from '@domain/plugins'
import {buildPluginLock, emptyPluginLock, PLUGIN_LOCK_VERSION, PLUGIN_SCOPES} from '@domain/plugins'

import {isOptionLike} from '../source/git/schema.types'
import {PluginLockError} from './errors'
import {PLUGIN_NAME, PLUGIN_NAME_MAX, SEMVER} from './manifest'

/** Relative to the project root (project scope) or home (user scope). */
export const PLUGIN_LOCK_PATHS: Record<PluginScope, string> = {
  [PLUGIN_SCOPES.PROJECT]: join('.crucible', 'forge.lock'),
  [PLUGIN_SCOPES.USER]: join('.crucible', 'forge', 'forge.lock'),
}

const hash = z.string().regex(/^[a-f0-9]{64}$/)
// forge 0.8.0 appended Claude Code's compile tag as `c.<8 hex>`, which is not SemVer when the hex is all digits with a
// leading zero. A lock holding one stays readable, so the compiler version bump can recompile it and replace the value.
const V080_PRERELEASE_TAG = /(?<=[-.])c\.(0\d{7})(?=\+|$)/
const emittedVersion = z
  .string()
  .refine((value) => SEMVER.test(value) || SEMVER.test(value.replace(V080_PRERELEASE_TAG, 'c-$1')), 'Invalid')
// A lock is read before the config is compared with it, so its git values must be as safe to pass to git.
const gitValue = z
  .string()
  .min(1)
  .refine((value) => !isOptionLike(value), 'must not start with a dash')
const entrySchema = z
  .object({
    name: z.string().max(PLUGIN_NAME_MAX).regex(PLUGIN_NAME),
    version: z.string().regex(SEMVER),
    source: z.discriminatedUnion('type', [
      z.object({type: z.literal('local'), path: z.string()}).strict(),
      z.object({type: z.literal('git'), url: gitValue, path: z.string().optional(), ref: gitValue}).strict(),
      z.object({type: z.literal('generated')}).strict(),
    ]),
    resolved: z
      .string()
      .regex(/^[a-f0-9]{40}(?:[a-f0-9]{24})?$/)
      .optional(),
    contentHash: hash,
    outputs: z.record(z.string(), hash),
    emitted: z.record(z.string(), emittedVersion).optional(),
  })
  .strict()
const compileEntrySchema = z.union([
  z
    .object({
      enabled: z.literal(true),
      inputs: z.string().regex(/^sha256:[a-f0-9]{64}$/),
      compiler: z.number().int().min(1),
    })
    .strict(),
  z.object({enabled: z.literal(false), compiler: z.number().int().min(1)}).strict(),
])
const lockSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(PLUGIN_LOCK_VERSION)]),
    plugins: z
      .array(entrySchema)
      .refine((plugins) => new Set(plugins.map((p) => p.name)).size === plugins.length, 'duplicate plugin name'),
    variants: z.record(z.string(), z.string().regex(/^sha256:[a-f0-9]{64}$/)),
    compile: z.record(z.string(), compileEntrySchema).optional(),
  })
  .strict()

export function parsePluginLock(text: string, path: string): PluginLock {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw new PluginLockError(`${path} is not valid JSON; restore it from version control`)
  }
  const version = (raw as {version?: unknown} | null)?.version
  if (typeof version === 'number' && version > PLUGIN_LOCK_VERSION)
    throw new PluginLockError(`${path} has lock version ${version}, written by a newer forge; upgrade forge`)
  const parsed = lockSchema.safeParse(raw)
  if (!parsed.success)
    throw new PluginLockError(
      `${path} is invalid: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    )
  return {...buildPluginLock(parsed.data.plugins, parsed.data.compile), sourceVersion: parsed.data.version}
}

export function serializePluginLock(lock: PluginLock): string {
  return JSON.stringify(buildPluginLock(lock.plugins, lock.compile), null, 2) + '\n'
}

export async function readPluginLock(path: string): Promise<PluginLock> {
  try {
    return parsePluginLock(await readFile(path, 'utf8'), path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return emptyPluginLock()
    throw error
  }
}
