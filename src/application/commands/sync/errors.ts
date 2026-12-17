import type {Diagnostics} from '@domain/diagnostics'
import {diagnosticsMessage} from '@domain/diagnostics'
import {redact} from '@domain/redact'

import {CommandError} from '../types'

export class SafetyError extends CommandError implements Diagnostics {
  readonly headline: string
  readonly details: string[]
  readonly errorCount: number

  constructor(headline: string, details: readonly string[]) {
    const diagnostics = {headline: redact(headline), details: details.map((detail) => redact(detail))}
    super(
      diagnosticsMessage(diagnostics),
      'Correct the source/path or conflict policy, then run forge sync --dry-run before applying.',
    )
    this.headline = diagnostics.headline
    this.details = diagnostics.details
    this.errorCount = details.length
  }
}
