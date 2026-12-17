import {commandsRegistry} from '../registry'
import {runInit} from './handler'
import type {InitCommandDefinition} from './types'

export * from './types'

export const initCommand: InitCommandDefinition = {
  name: 'init',
  description: 'Initialize coding harness config in this project',
  options: [
    {flags: '-v, --verbose', description: 'Show debug output', defaultValue: false},
    {flags: '-f, --force', description: 'Overwrite existing configuration', defaultValue: false},
    {
      flags: '-y, --yes',
      description:
        'Do not prompt: enable the detected harnesses unless --harness is given, no schedule, default sync settings, telemetry off, no sync now',
      defaultValue: false,
    },
    {flags: '--harness <ids>', description: 'Harnesses to enable, comma-separated (for example claude-code,droid)'},
    {flags: '--source <url-or-path>', description: 'Shared source: a git URL (tracks main) or a local directory'},
  ],
  action: runInit,
}

commandsRegistry.push(initCommand)
