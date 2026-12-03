import {commandsRegistry} from '../registry'
import {runCompile} from './handler'
import {COMPILE_MESSAGES as M} from './messages'
import type {CompileCommandDefinition} from './types'

export * from './types'

export const compileCommand: CompileCommandDefinition = {
  name: 'compile',
  description: M.description,
  options: [
    {flags: '--harness <id>', description: M.options.harness},
    {flags: '--scope <scope>', description: M.options.scope},
    {flags: '--json', description: M.options.json, defaultValue: false},
    {flags: '--check', description: M.options.check, defaultValue: false},
    {flags: '--strict-cap', description: M.options.strictCap, defaultValue: false},
    {flags: '--explain <id>', description: M.options.explain},
  ],
  action: runCompile,
}

commandsRegistry.push(compileCommand)
