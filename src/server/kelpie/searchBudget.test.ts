import { describe, expect, it } from 'vitest'

import { createSearchBudget, KELPIE_SEARCHES_PER_CALLER_PER_MINUTE, KELPIE_SEARCHES_PER_MINUTE } from './searchBudget.ts'

describe('the Kelpie search budget (VEL-558)', () => {
  it('allows 120 searches a minute per workspace, and 40 per caller, in production', () => {
    expect(KELPIE_SEARCHES_PER_MINUTE).toBe(120)
    expect(KELPIE_SEARCHES_PER_CALLER_PER_MINUTE).toBe(40)
  })

  it('counts each workspace on its own, and refuses past the budget until the window rolls over', () => {
    let now = 60_000
    const budget = createSearchBudget({ perWindow: 2, perCallerPerWindow: 2, now: () => now })

    expect([budget.take('a', 'p'), budget.take('a', 'q'), budget.take('a', 'r')]).toEqual([true, true, false])
    expect(budget.take('b', 'p')).toBe(true)

    now = 119_999
    expect(budget.take('a', 'p')).toBe(false)

    now = 120_000
    expect(budget.take('a', 'p')).toBe(true)
  })

  it('gives each caller a share, so one caller cannot use the whole workspace budget', () => {
    let now = 0
    const budget = createSearchBudget({ perWindow: 3, perCallerPerWindow: 2, now: () => now })

    expect([budget.take('a', 'busy'), budget.take('a', 'busy'), budget.take('a', 'busy')]).toEqual([true, true, false])
    // The refused search spent nothing of the workspace's budget, so another caller still gets the last one.
    expect(budget.take('a', 'other')).toBe(true)
    expect(budget.take('a', 'third')).toBe(false)
    // A share is per workspace.
    expect(budget.take('b', 'busy')).toBe(true)

    now = 60_000
    expect(budget.take('a', 'busy')).toBe(true)
  })

  it('does not count a refused search, so a busy workspace starts afresh in the next window', () => {
    let now = 0
    const budget = createSearchBudget({ perWindow: 1, perCallerPerWindow: 1, now: () => now })

    expect(budget.take('a', 'p')).toBe(true)
    for (let attempt = 0; attempt < 5; attempt += 1) {
      expect(budget.take('a', 'p')).toBe(false)
    }

    now = 60_000
    expect(budget.take('a', 'p')).toBe(true)
    expect(budget.take('a', 'p')).toBe(false)
  })

  it('does not reset when the clock steps back', () => {
    let now = 120_000
    const budget = createSearchBudget({ perWindow: 1, perCallerPerWindow: 1, now: () => now })

    expect(budget.take('a', 'p')).toBe(true)
    now = 30_000
    expect(budget.take('a', 'p')).toBe(false)
  })

  it('keeps callers apart whatever their keys hold', () => {
    const budget = createSearchBudget({ perWindow: 10, perCallerPerWindow: 1, now: () => 0 })

    expect(budget.take('a","b', 'c')).toBe(true)
    expect(budget.take('a', 'b","c')).toBe(true)
  })

  it('refuses a window, budget or share that is not a positive whole number, or a share above the budget', () => {
    expect(() => createSearchBudget({ perWindow: 0, perCallerPerWindow: 1, now: () => 0 })).toThrow(/search budget/u)
    expect(() => createSearchBudget({ perWindow: 1, perCallerPerWindow: 0, now: () => 0 })).toThrow(/share/u)
    expect(() => createSearchBudget({ perWindow: 1, perCallerPerWindow: 2, now: () => 0 })).toThrow(/share/u)
    expect(() => createSearchBudget({ perWindow: 1, perCallerPerWindow: 1, now: () => 0, windowMs: 0 })).toThrow(/window/u)
  })
})
