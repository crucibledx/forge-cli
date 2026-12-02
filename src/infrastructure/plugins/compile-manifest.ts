import {readdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'

import Ajv2020, {type ValidateFunction} from 'ajv/dist/2020'

import type {CompileManifest} from '@domain/compile'
import type {PluginFile, PluginScope} from '@domain/plugins'
import {PLUGIN_SCOPES} from '@domain/plugins'

import manifestSchema from '../../../docs/schemas/compile-manifest.v1.json'

/** Manifest directories relative to the project root (project scope) or home (user scope) (spec 0005 §5). */
export const COMPILE_MANIFEST_DIRS: Record<PluginScope, string> = {
  [PLUGIN_SCOPES.PROJECT]: join('.crucible', 'compile'),
  [PLUGIN_SCOPES.USER]: join('.crucible', 'forge', 'compile'),
}
export const COMPILE_MANIFEST_GITIGNORE: PluginFile = {path: '.gitignore', content: Buffer.from('*\n')}

/** Compiled on first use: only a sync that finds a previous manifest validates one. */
let validator: ValidateFunction | undefined
const validateManifest = (value: unknown): value is CompileManifest =>
  (validator ??= new Ajv2020({allErrors: true, strict: false}).compile(manifestSchema))(value)

/**
 * The manifest a previous sync wrote for one harness, or null when it is missing, unreadable, not valid against
 * docs/schemas/compile-manifest.v1.json, or written for another harness. Null is a cache miss: sync compiles and
 * writes a fresh manifest. Callers only trust a manifest whose `inputs` match the lock's.
 */
export async function readCompileManifest(dir: string, harness: string): Promise<CompileManifest | null> {
  const parsed: unknown = await readFile(join(dir, `${harness}.json`), 'utf8')
    .then((text) => JSON.parse(text))
    .catch(() => null)
  return validateManifest(parsed) && parsed.harness === harness ? parsed : null
}

/**
 * Manifest file names currently on disk, so a harness no longer compiled gets its manifest pruned. A missing
 * directory is empty; any other read failure aborts, so a half-readable manifest directory can never look
 * fully stale and be pruned wholesale.
 */

export async function listCompileManifests(dir: string): Promise<string[]> {
  const entries = await readdir(dir, {withFileTypes: true}).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return [] as const
    throw error
  })
  return entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort()
}
