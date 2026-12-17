import {describe, expect, it} from 'bun:test'

import {diagnosticsMessage, hasDiagnostics} from './diagnostics'

describe('diagnostics', () => {
  it('formats the headline and one indented line per detail', () => {
    expect(diagnosticsMessage({headline: 'Planning failed:', details: ['a.md: denied', 'b.md: busy']})).toBe(
      'Planning failed:\n  a.md: denied\n  b.md: busy',
    )
    expect(diagnosticsMessage({headline: 'Nothing listed', details: []})).toBe('Nothing listed')
  })

  it('recognizes only a string headline with string details', () => {
    expect(hasDiagnostics(Object.assign(new Error('x'), {headline: 'x', details: ['y']}))).toBe(true)
    for (const value of [new Error('x'), null, 'x', {headline: 'x'}, {headline: 'x', details: [1]}])
      expect(hasDiagnostics(value)).toBe(false)
  })
})
