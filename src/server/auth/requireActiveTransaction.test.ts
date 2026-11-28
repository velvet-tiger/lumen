import { describe, expect, it } from 'vitest'

import { requireActiveTransaction } from './createAuth.ts'

describe('requireActiveTransaction', () => {
  it('passes inside an active Better Auth transaction', () => {
    expect(() => requireActiveTransaction({ isTransactionActive: true }, 'workspace.member_added')).not.toThrow()
  })

  it('throws, naming the entry, when there is no transaction or it is not active', () => {
    expect(() => requireActiveTransaction(undefined, 'workspace.member_added')).toThrow(/workspace\.member_added/u)
    expect(() => requireActiveTransaction({ isTransactionActive: false }, 'workspace.member_added')).toThrow(/would not commit/u)
  })
})
