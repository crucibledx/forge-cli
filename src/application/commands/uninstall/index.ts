import {commandsRegistry} from '../registry'
import type {CommandDefinition} from '../types'
import {runUninstall} from './handler'

export const uninstallCommand: CommandDefinition = {
  name: 'uninstall',
  description:
    'Remove forge configuration, synced files, and scheduler from this project (with -g, from your user scope)',
  options: [
    {flags: '-y, --yes', description: 'Do not ask for confirmation before removing everything', defaultValue: false},
  ],
  action: runUninstall,
}

commandsRegistry.push(uninstallCommand)
