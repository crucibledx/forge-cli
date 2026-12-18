import {realpath, stat} from 'node:fs/promises'
import {resolve} from 'node:path'

import type {PluginConfig, PluginFile} from '@domain/plugins'
import {installedCopyRoots, installedCopyWarning, lockedSource} from '@domain/plugins'
import {redact} from '@domain/redact'

import {PluginSourceError} from './errors'
import {readPluginFiles, readRootDirs} from './files'
import {readGitPlugin, resolveGitCommit} from './git'

export interface PluginSourceContext {
  /** Base for relative `local` paths: the project root, or home for user scope. */
  root: string
  home: string
}

export interface AcquiredPlugin {
  files: PluginFile[]
  /** The package root's directories, empty ones included; absent for git, which keeps no empty directory. */
  dirs?: string[]
  resolved?: string
  warnings?: string[]
}

/**
 * Spec 0006 §7's installed-copy warning, comparing real paths so a symlinked home, cache directory or working
 * directory still matches. A root that does not exist is taken under the real home.
 */
export async function installedCopyCheck(shown: string, dir: string, home: string): Promise<string | undefined> {
  const real = (path: string) => realpath(path).catch(() => undefined)
  const underRealHome = installedCopyRoots((await real(home)) ?? home)
  const roots = await Promise.all(
    installedCopyRoots(home).map(async (root, index) => (await real(root)) ?? underRealHome[index]),
  )
  return installedCopyWarning(shown, (await real(dir)) ?? dir, roots)
}

/** Fetch a plugin's package files; git sources resolve `ref`, or fetch the `locked` commit when given. */
export async function acquirePluginSource(
  plugin: PluginConfig,
  context: PluginSourceContext,
  locked?: string,
): Promise<AcquiredPlugin> {
  try {
    const source = lockedSource(plugin.source)
    if (source.type === 'local') {
      const dir = resolve(context.root, source.path.replace(/^~(?=$|[/\\])/, context.home))
      if (!(await stat(dir).catch(() => null))?.isDirectory())
        throw new PluginSourceError(plugin.name, `local path does not exist or is not a directory: ${source.path}`)
      const warning = await installedCopyCheck(source.path, dir, context.home)
      return {
        files: await readPluginFiles(dir),
        dirs: await readRootDirs(dir),
        ...(warning && {warnings: [warning]}),
      }
    }
    if (source.type === 'generated')
      throw new PluginSourceError(plugin.name, 'generated plugins cannot be installed from config')
    const {bare, sha} = await resolveGitCommit(source.url, source.ref, locked)
    return {files: await readGitPlugin(bare, sha, source.path), resolved: sha}
  } catch (error) {
    if (error instanceof PluginSourceError) throw error
    throw new PluginSourceError(plugin.name, redact(error instanceof Error ? error.message : String(error)))
  }
}
