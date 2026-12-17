import {existsSync} from 'node:fs'
import {readdir, readFile, rm, rmdir} from 'node:fs/promises'
import {dirname, join} from 'node:path'

import {parse as parseYaml} from 'yaml'

import {CONFIG_PATH} from '@domain/config/paths'

import {createConfinement} from '../fs/confinement'
import {ignoredConfigKeys, projectConfigSchema} from './schema'
import type {
  GetProjectConfigPathFunction,
  LoadProjectConfigFunction,
  ProjectConfigExistsFunction,
  ReadProjectConfigFunction,
} from './types'

export const readProjectConfig: ReadProjectConfigFunction = async (projectRoot) => {
  const configPath = await (await createConfinement(projectRoot)).resolve(CONFIG_PATH)

  if (!existsSync(configPath)) {
    return null
  }

  const raw = await readFile(configPath, 'utf-8')
  const parsed = parseYaml(raw)
  return {config: projectConfigSchema.parse(parsed), ignoredKeys: ignoredConfigKeys(parsed)}
}

export const loadProjectConfig: LoadProjectConfigFunction = async (projectRoot) =>
  (await readProjectConfig(projectRoot))?.config ?? null
export const getProjectConfigPath: GetProjectConfigPathFunction = (projectRoot) => {
  return join(projectRoot, CONFIG_PATH)
}

export const projectConfigExists: ProjectConfigExistsFunction = (projectRoot) => {
  return existsSync(getProjectConfigPath(projectRoot))
}

/**
 * Removes the given paths (relative to the project root, or home for the user scope), then every directory above them
 * that this leaves empty. Returns what is left in those directories, such as the machine-wide logs and reports under
 * `~/.crucible/forge/` or files another tool keeps in `.crucible/`.
 */
export async function removeForgeFiles(projectRoot: string, paths: string[]): Promise<string[]> {
  for (const path of paths) await rm(join(projectRoot, path), {recursive: true, force: true})
  const dirs = new Set<string>()
  for (const path of paths) for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) dirs.add(dir)
  // Deepest first, so a directory is checked after its subdirectories.
  const ordered = [...dirs].sort((a, b) => b.length - a.length)
  for (const dir of ordered) {
    const entries = await readdir(join(projectRoot, dir)).catch(() => null)
    if (entries?.length === 0) await rmdir(join(projectRoot, dir))
  }
  const left: string[] = []
  for (const dir of ordered) {
    const entries = (await readdir(join(projectRoot, dir)).catch(() => null)) ?? []
    for (const entry of entries) if (!dirs.has(join(dir, entry))) left.push(join(dir, entry).replaceAll('\\', '/'))
  }
  return left.sort()
}
