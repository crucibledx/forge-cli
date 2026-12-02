import {readdir, readFile} from 'node:fs/promises'
import {join} from 'node:path'

import type {CompileManifest} from '@domain/compile'
import {COMPILE_INPUT_PARTS} from '@domain/compile'
import type {PluginFile, PluginScope} from '@domain/plugins'
import {PLUGIN_SCOPES} from '@domain/plugins'

/** Manifest directories relative to the project root (project scope) or home (user scope) (spec 0005 §5). */
export const COMPILE_MANIFEST_DIRS: Record<PluginScope, string> = {
  [PLUGIN_SCOPES.PROJECT]: join('.crucible', 'compile'),
  [PLUGIN_SCOPES.USER]: join('.crucible', 'forge', 'compile'),
}
export const COMPILE_MANIFEST_GITIGNORE: PluginFile = {path: '.gitignore', content: Buffer.from('*\n')}

/**
 * Manifest file names currently on disk, so a harness no longer compiled gets its manifest pruned. A missing
 * directory is empty; any other read failure aborts, so a half-readable manifest directory can never look
 * fully stale and be pruned wholesale.
 */
/**
 * The manifest a previous sync wrote for one harness, or null when it is missing, unreadable or not a manifest this
 * forge understands. Callers only trust it when its `inputs` match the lock's.
 */
export async function readCompileManifest(dir: string, harness: string): Promise<CompileManifest | null> {
  const parsed: unknown = await readFile(join(dir, `${harness}.json`), 'utf8')
    .then((text) => JSON.parse(text))
    .catch(() => null)
  if (typeof parsed !== 'object' || parsed === null) return null
  const manifest = parsed as Partial<CompileManifest>
  const parts = manifest.inputParts as Record<string, unknown> | undefined
  const valid =
    manifest.schema === 1 &&
    manifest.harness === harness &&
    typeof manifest.inputs === 'string' &&
    Array.isArray(manifest.components) &&
    typeof parts === 'object' &&
    parts !== null &&
    Object.values(COMPILE_INPUT_PARTS).every((part) => typeof parts[part] === 'string')
  return valid ? (manifest as CompileManifest) : null
}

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
