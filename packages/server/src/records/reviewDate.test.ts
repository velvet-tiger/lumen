import { describe, expect, it } from 'vitest'

import { addDays, calendarDate } from './reviewDate.ts'

describe('addDays', () => {
  it('moves a calendar date by whole days, across month and year ends', () => {
    expect(addDays('2026-12-06', 1)).toBe('2026-12-07')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('works from the UTC date at the day boundary', () => {
    // 10:30 on 7 December in Sydney is 23:30 on 6 December in UTC.
    expect(addDays(calendarDate(new Date('2026-12-06T23:30:00Z')), 1)).toBe('2026-12-07')
  })

  it('refuses a part day and a malformed date', () => {
    expect(() => addDays('2026-12-06', 0.5)).toThrow(/whole number/u)
    expect(() => addDays('6 December', 1)).toThrow(/YYYY-MM-DD/u)
  })
})
