import { describe, expect, it } from 'vitest'

import { parseSession, SessionParseError } from './session.ts'

const valid = {
  account: { name: 'Test Person', email: 'test.person@example.invalid' },
  workspaces: [{ id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' }],
  canViewAuditLog: false,
  platformAdmin: false,
}

describe('parseSession', () => {
  it('accepts a well-formed session', () => {
    expect(parseSession(valid)).toEqual(valid)
  })

  it('rejects duplicate workspace slugs', () => {
    const duplicated = { ...valid, workspaces: [...valid.workspaces, { id: 'ws-2', slug: 'alpha', name: 'Alpha again', role: 'owner' }] }

    expect(() => parseSession(duplicated)).toThrow(SessionParseError)
  })

  it('rejects a session that does not say whether to offer the audit log', () => {
    expect(() => parseSession({ account: valid.account, workspaces: valid.workspaces })).toThrow(SessionParseError)
  })

  it('rejects a slug that is not safe in a URL', () => {
    const unsafe = { ...valid, workspaces: [{ id: 'ws-1', slug: 'Alpha/Beta', name: 'Alpha', role: 'owner' }] }

    expect(() => parseSession(unsafe)).toThrow(SessionParseError)
  })
})
