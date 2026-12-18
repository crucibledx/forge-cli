import {existsSync} from 'node:fs'
import {readdir, readFile, realpath, rm, rmdir} from 'node:fs/promises'
import {homedir} from 'node:os'
import {dirname, join, resolve} from 'node:path'

import {parse as parseYaml} from 'yaml'

import {CONFIG_PATH} from '@domain/config/paths'

import {createConfinement} from '../fs/confinement'
import {ignoredConfigKeys, MisplacedConfigKeyError, misplacedPluginActivation, projectConfigSchema} from './schema'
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
  const config = projectConfigSchema.parse(parsed)
  const misplaced = misplacedPluginActivation(config.harnesses, await isHome(projectRoot))
  if (misplaced) throw new MisplacedConfigKeyError(misplaced)
  return {config, ignoredKeys: ignoredConfigKeys(parsed)}
}

/** The user config is the config under home (`forge --global`); every other root holds a project config. */
async function isHome(root: string): Promise<boolean> {
  const canonical = (path: string) => realpath(path).catch(() => resolve(path))
  return (await canonical(root)) === (await canonical(homedir()))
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
 * `~/.crucible/forge/`, and the directories it could not list, which may still hold files.
 */
export async function removeForgeFiles(
  projectRoot: string,
  paths: string[],
): Promise<{left: string[]; unreadable: string[]}> {
  const confinement = await createConfinement(projectRoot)
  // Every path is checked, each ancestor included, before anything is removed: a symlink below the root would send
  // the recursive removal into the directory it points at.
  const targets = await Promise.all(paths.map((path) => confinement.resolve(path)))
  for (const target of targets) await rm(target, {recursive: true, force: true})
  const dirs = new Set<string>()
  for (const path of paths) for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) dirs.add(dir)
  // Deepest first, so a directory is checked after its subdirectories.
  const ordered = [...dirs].sort((a, b) => b.length - a.length)
  const unreadable = new Map<string, string>()
  const list = async (dir: string): Promise<string[] | null> => {
    try {
      return await readdir(join(confinement.root, dir))
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (code !== 'ENOENT') unreadable.set(portable(dir), code ?? String(error))
      return null
    }
  }
  for (const dir of ordered) {
    const entries = await list(dir)
    if (entries?.length === 0) await rmdir(join(confinement.root, dir))
  }
  const left: string[] = []
  for (const dir of ordered) {
    const entries = (await list(dir)) ?? []
    for (const entry of entries) if (!dirs.has(join(dir, entry))) left.push(portable(join(dir, entry)))
  }
  return {left: left.sort(), unreadable: [...unreadable].map(([dir, code]) => `${dir} (${code})`).sort()}
}

const portable = (path: string) => path.replaceAll('\\', '/')
