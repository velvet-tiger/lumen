import { describe, expect, it } from 'vitest'

import { AUDIT_EVENTS, DATABASE_RECORDED_ACTIONS } from './events.ts'
import type { AuditEntry } from './events.ts'
import { InvalidAuditEntryError, toAuditRow } from './record.ts'

const roleChange: AuditEntry = {
  action: 'workspace.member_role_changed',
  actor: { kind: 'account', accountId: 'acc-1', email: 'owner@example.invalid' },
  surface: 'ui',
  workspaceId: 'ws-1',
  targetId: 'acc-2',
  details: { from: 'viewer', to: 'editor' },
}

describe('toAuditRow', () => {
  it('turns an entry into a row, with the target type from the registry', () => {
    expect(toAuditRow(roleChange)).toMatchObject({
      action: 'workspace.member_role_changed',
      actorKind: 'account',
      actorAccountId: 'acc-1',
      actorCredentialId: null,
      actorEmail: 'owner@example.invalid',
      surface: 'ui',
      workspaceId: 'ws-1',
      targetType: 'account',
      targetId: 'acc-2',
      details: { from: 'viewer', to: 'editor' },
      ipAddress: null,
    })
  })

  it('records no account or address for the command line', () => {
    const row = toAuditRow({ ...roleChange, actor: { kind: 'operator' }, surface: 'cli' })

    expect(row).toMatchObject({ actorKind: 'operator', actorAccountId: null, actorEmail: null, surface: 'cli' })
  })

  it('gives every row its own id', () => {
    expect(toAuditRow(roleChange).id).not.toBe(toAuditRow(roleChange).id)
  })

  it('refuses details the types allow but the event does not', () => {
    const noneEnded: AuditEntry = {
      action: 'auth.sessions_ended',
      actor: { kind: 'operator' },
      surface: 'cli',
      workspaceId: null,
      targetId: 'acc-2',
      details: { reason: 'access_revoked', sessions: 0 },
    }

    expect(() => toAuditRow(noneEnded)).toThrow(InvalidAuditEntryError)
  })

  it('refuses details with a field the event does not have', () => {
    const details = { from: 'viewer', to: 'editor', note: 'x' } as const

    expect(() => toAuditRow({ ...roleChange, action: 'workspace.member_role_changed', details })).toThrow(InvalidAuditEntryError)
  })

  it('refuses an empty target id', () => {
    expect(() => toAuditRow({ ...roleChange, action: 'workspace.member_role_changed', targetId: '' })).toThrow(InvalidAuditEntryError)
  })
})

describe('the event registry', () => {
  it('includes the events the database records itself', () => {
    for (const action of DATABASE_RECORDED_ACTIONS) {
      expect(Object.keys(AUDIT_EVENTS)).toContain(action)
    }
  })
})
