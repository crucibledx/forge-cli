import {commandsRegistry} from '../registry'
import type {CommandDefinition} from '../types'
import {runPluginAdd} from './add'
import {runPlugin, runPluginValidate} from './handler'
import {runPluginList} from './list'
import {PLUGIN_MESSAGES as M} from './messages'
import {runPluginRemove} from './remove'
import {runPluginUpdate} from './update'

const changeOptions = [
  {flags: '--dry-run', description: M.dryRunOption, defaultValue: false},
  {flags: '-y, --yes', description: M.yesOption, defaultValue: false},
  {flags: '--json', description: M.jsonOption, defaultValue: false},
]

export const pluginCommand: CommandDefinition = {
  name: 'plugin',
  description: M.description,
  options: [],
  action: runPlugin,
  subcommands: [
    {
      name: 'add <name>',
      description: M.add.description,
      options: [
        {flags: '--source <source>', description: M.add.sourceOption},
        {flags: '--path <path>', description: M.add.pathOption},
        {flags: '--ref <ref>', description: M.add.refOption},
        {flags: '--scope <scope>', description: M.add.scopeOption},
        {flags: '--force', description: M.forceOption, defaultValue: false},
        ...changeOptions,
      ],
      action: runPluginAdd,
    },
    {
      name: 'list',
      description: M.list.description,
      options: [{flags: '--json', description: M.jsonOption, defaultValue: false}],
      action: runPluginList,
    },
    {
      name: 'remove <name>',
      description: M.remove.description,
      options: changeOptions,
      action: runPluginRemove,
    },
    {
      name: 'update [name]',
      description: M.update.description,
      options: [{flags: '--force', description: M.forceOption, defaultValue: false}, ...changeOptions],
      action: runPluginUpdate,
    },
    {
      name: 'validate [path]',
      description: M.validate.description,
      options: [{flags: '--json', description: M.validate.jsonOption, defaultValue: false}],
      action: runPluginValidate,
    },
  ],
}

commandsRegistry.push(pluginCommand)
