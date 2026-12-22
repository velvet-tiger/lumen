import { describe, expect, it } from 'vitest'

import { testDatabaseUrl } from './scratchDatabase.ts'

const base = 'postgres://lumen:lumen@localhost:5432/lumen_test'

describe('testDatabaseUrl', () => {
  it('gives each Vitest worker its own database', () => {
    expect(testDatabaseUrl({ TEST_DATABASE_URL: base, VITEST_POOL_ID: '3' })).toBe(`${base}_3`)
  })

  it('uses the configured name outside a worker', () => {
    expect(testDatabaseUrl({ TEST_DATABASE_URL: base })).toBe(base)
  })
})
