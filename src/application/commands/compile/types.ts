import type {CommandDefinition} from '../types'

export interface CompileOptions {
  harness?: string
  scope?: string
  json?: boolean
  check?: boolean
  strictCap?: boolean
  explain?: string
}

export type CompileCommandAction = (options: CompileOptions) => Promise<void>

export interface CompileCommandDefinition extends CommandDefinition {
  action: CompileCommandAction
}
