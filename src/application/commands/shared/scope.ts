import {isGlobalMode} from '@domain/scope'

/** A forge command as the user should type it in the current scope, e.g. `forge sync --global --force`. */
export const forgeCommand = (command: string, flags = ''): string =>
  ['forge', command, ...(isGlobalMode() ? ['--global'] : []), ...(flags ? [flags] : [])].join(' ')

/** The config file of the current scope, as messages name it. */
export const configDisplayPath = (): string =>
  isGlobalMode() ? '~/.crucible/forge.config.yaml' : '.crucible/forge.config.yaml'
