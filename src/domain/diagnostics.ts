/**
 * A failure that lists several diagnostics. Renderers print the headline and then each detail on its own line, so
 * only these structural breaks become newlines; a newline inside one detail is untrusted text and stays escaped.
 */
export interface Diagnostics {
  readonly headline: string
  readonly details: readonly string[]
}

/** The plain-text form for messages, logs and reports: one indented line per detail. */
export const diagnosticsMessage = ({headline, details}: Diagnostics): string =>
  [headline, ...details.map((detail) => `  ${detail}`)].join('\n')

export const hasDiagnostics = (value: unknown): value is Diagnostics =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as Diagnostics).headline === 'string' &&
  Array.isArray((value as Diagnostics).details) &&
  (value as Diagnostics).details.every((detail) => typeof detail === 'string')
