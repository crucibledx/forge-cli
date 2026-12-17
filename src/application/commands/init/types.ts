import type {CommandDefinition} from '../types'

export interface InitOptions {
  verbose: boolean
  force: boolean
  /** Answer every question not given by a flag with its default, without prompting. */
  yes?: boolean
  /** Comma-separated harness ids, answering the harness question. */
  harness?: string
  /** A git URL or local directory, answering the source question. */
  source?: string
}

export type InitCommandAction = (options: InitOptions) => Promise<void>

export interface InitCommandDefinition extends CommandDefinition {
  action: InitCommandAction
}
