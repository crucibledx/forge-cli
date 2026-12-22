import {homedir} from 'node:os'
import {isAbsolute, relative} from 'node:path'

import {isGlobalMode} from '@domain/scope'

/** A forge command as the user should type it in the current scope, e.g. `forge sync --global --force`. */
export const forgeCommand = (command: string, flags = ''): string =>
  ['forge', command, ...(isGlobalMode() ? ['--global'] : []), ...(flags ? [flags] : [])].join(' ')

/** The config file of the current scope, as messages name it. */
export const configDisplayPath = (): string =>
  isGlobalMode() ? '~/.crucible/forge.config.yaml' : '.crucible/forge.config.yaml'

/** A path as messages name it: `~/…` under the home directory, otherwise as given. */
export function homeDisplayPath(path: string, home = homedir()): string {
  const rel = relative(home, path)
  if (rel === '') return '~'
  const outside = isAbsolute(rel) || rel === '..' || /^\.\.[\\/]/.test(rel)
  return outside ? path : `~/${rel.replaceAll('\\', '/')}`
}
