import { describe, expect, it } from 'vitest'

import { createSearchBudget, KELPIE_SEARCHES_PER_MINUTE } from './searchBudget.ts'

describe('the Kelpie search budget (VEL-558)', () => {
  it('allows 120 searches a minute in production', () => {
    expect(KELPIE_SEARCHES_PER_MINUTE).toBe(120)
  })

  it('counts each workspace on its own, and refuses past the budget until the window rolls over', () => {
    let now = 60_000
    const budget = createSearchBudget({ perWindow: 2, now: () => now })

    expect([budget.take('a'), budget.take('a'), budget.take('a')]).toEqual([true, true, false])
    expect(budget.take('b')).toBe(true)

    now = 119_999
    expect(budget.take('a')).toBe(false)

    now = 120_000
    expect(budget.take('a')).toBe(true)
  })

  it('does not count a refused search, so a busy workspace starts afresh in the next window', () => {
    let now = 0
    const budget = createSearchBudget({ perWindow: 1, now: () => now })

    expect(budget.take('a')).toBe(true)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(budget.take('a')).toBe(false)
    }

    now = 60_000
    expect(budget.take('a')).toBe(true)
    expect(budget.take('a')).toBe(false)
  })

  it('does not reset when the clock steps back', () => {
    let now = 120_000
    const budget = createSearchBudget({ perWindow: 1, now: () => now })

    expect(budget.take('a')).toBe(true)
    now = 30_000
    expect(budget.take('a')).toBe(false)
  })

  it('refuses a window or budget that is not a positive whole number', () => {
    expect(() => createSearchBudget({ perWindow: 0, now: () => 0 })).toThrow(/search budget/u)
    expect(() => createSearchBudget({ perWindow: 1, now: () => 0, windowMs: 0 })).toThrow(/window/u)
  })
})
