import type { BetterAuthOptions, BetterAuthPlugin, DBTransactionAdapter } from 'better-auth'

import type { AuditRow, AuditWriter } from '../audit/record.ts'

/**
 * Lets an audit entry join Better Auth's transaction (VEL-519).
 *
 * A workspace change goes through the organization plugin, which writes
 * through Better Auth's adapter. To commit the change and its audit entry
 * together, the entry must be written through the same transaction adapter.
 * Better Auth's adapter only writes models it knows, and drops any field its
 * schema does not declare (`transformInput` in @better-auth/core 1.7.28,
 * `db/adapter/factory.mjs`). This plugin declares `audit_entry` for that, and
 * nothing else: no endpoints, no hooks.
 *
 * `occurred_at` is left out on purpose: the database's clock sets it.
 */

/** The model name, which is also the table's key in the Drizzle adapter's schema. */
export const AUDIT_MODEL = 'auditEntry'

type WrittenField = Exclude<keyof AuditRow, 'id'>

const required = (type: 'string' | 'json') => ({ type, required: true })
const optional = { type: 'string', required: false } as const

const AUDIT_FIELDS = {
  action: required('string'),
  actorKind: required('string'),
  actorAccountId: optional,
  actorCredentialId: optional,
  actorEmail: optional,
  surface: required('string'),
  workspaceId: optional,
  targetType: optional,
  targetId: optional,
  details: required('json'),
  ipAddress: optional,
} as const satisfies Record<WrittenField, { readonly type: 'string' | 'json'; readonly required: boolean }>

export function auditLogPlugin() {
  return {
    id: 'lumen-audit-log',
    schema: { [AUDIT_MODEL]: { fields: AUDIT_FIELDS } },
  } satisfies BetterAuthPlugin
}

/**
 * An audit writer over one of Better Auth's adapters. Given the adapter
 * `getCurrentAdapter` returns inside `runWithTransaction`, the row joins that
 * transaction. `forceAllowId` keeps Lumen's own UUID, rather than one Better
 * Auth generates.
 */
export function adapterAuditWriter<Options extends BetterAuthOptions>(adapter: DBTransactionAdapter<Options>): AuditWriter {
  return {
    insert: async (row) => {
      await adapter.create({ model: AUDIT_MODEL, data: { ...row }, forceAllowId: true })
    },
  }
}
