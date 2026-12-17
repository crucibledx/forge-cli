import {afterEach, describe, expect, it} from 'bun:test'

import {localTimestamp, SYNC_MESSAGES as M} from './messages'

const ISO = '2026-12-17T18:27:41.512Z'

describe('localTimestamp', () => {
  it.each([
    [0, '2026-12-17 18:27 (UTC+00:00)'],
    [60, '2026-12-17 19:27 (UTC+01:00)'],
    [330, '2026-12-17 23:57 (UTC+05:30)'],
    [345, '2026-12-18 00:12 (UTC+05:45)'],
    [-300, '2026-12-17 13:27 (UTC-05:00)'],
    [-570, '2026-12-17 08:57 (UTC-09:30)'],
  ])('shows local time and the offset for a UTC offset of %d minutes', (offset, expected) => {
    expect(localTimestamp(ISO, offset)).toBe(expected)
  })

  it('returns an unparseable value unchanged', () => {
    expect(localTimestamp('never')).toBe('never')
  })
})

describe('lastSync', () => {
  const zone = process.env.TZ
  afterEach(() => {
    if (zone === undefined) delete process.env.TZ
    else process.env.TZ = zone
  })

  it("prints the sync time in the machine's zone, labelled with its offset (#165)", () => {
    process.env.TZ = 'Europe/Berlin'
    expect(M.output.lastSync(ISO)).toBe('Last sync: 2026-12-17 19:27 (UTC+01:00)')
    process.env.TZ = 'America/New_York'
    expect(M.output.lastSync('2026-07-01T12:00:00.000Z')).toBe('Last sync: 2026-07-01 08:00 (UTC-04:00)')
  })
})
