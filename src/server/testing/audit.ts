import { randomUUID } from 'node:crypto'

import { asc, eq, sql } from 'drizzle-orm'

import type { Database } from '../db/connection.ts'
import { auditEntry } from '../db/schema/index.ts'

/**
 * The audit log for tests: read what was recorded, and make recording fail
 * on purpose to show a change rolls back with its entry.
 */

export type StoredAuditEntry = typeof auditEntry.$inferSelect

/** Entries about one thing (an account, an invitation, a workspace), oldest first. */
export function auditEntriesAbout(db: Database, targetId: string): Promise<StoredAuditEntry[]> {
  return db.select().from(auditEntry).where(eq(auditEntry.targetId, targetId)).orderBy(asc(auditEntry.occurredAt), asc(auditEntry.id))
}

/** Entries in one workspace, oldest first. */
export function auditEntriesIn(db: Database, workspaceId: string): Promise<StoredAuditEntry[]> {
  return db.select().from(auditEntry).where(eq(auditEntry.workspaceId, workspaceId)).orderBy(asc(auditEntry.occurredAt), asc(auditEntry.id))
}

/** Entries an account made, oldest first. */
export function auditEntriesBy(db: Database, accountId: string): Promise<StoredAuditEntry[]> {
  return db
    .select()
    .from(auditEntry)
    .where(eq(auditEntry.actorAccountId, accountId))
    .orderBy(asc(auditEntry.occurredAt), asc(auditEntry.id))
}

/** Entries recording one address, as actor or in the details, oldest first. */
export function auditEntriesMentioning(db: Database, email: string): Promise<StoredAuditEntry[]> {
  return db
    .select()
    .from(auditEntry)
    .where(sql`${auditEntry.actorEmail} = ${email} or ${auditEntry.details} ->> 'email' = ${email}`)
    .orderBy(asc(auditEntry.occurredAt), asc(auditEntry.id))
}

/** What a forced failure matches. Every field given must match. */
export interface AuditFailureMatch {
  readonly workspaceId?: string
  readonly targetId?: string
  readonly action?: string
  /** `details ->> 'email'`. */
  readonly email?: string
}

// Values go into the trigger's WHEN clause, so only plain ids, action names
// and test addresses are accepted.
const SAFE_VALUE = /^[A-Za-z0-9._@+-]+$/u

function condition(column: string, value: string): string {
  if (!SAFE_VALUE.test(value)) {
    throw new Error(`failAuditEntries cannot match "${value}"`)
  }

  return `${column} = '${value}'`
}

/**
 * Makes every audit insert that matches fail, until the returned function is
 * called. A trigger, so the failure happens inside the database transaction,
 * exactly where a real one would. Match on something unique to the test, so
 * nothing else in the test database is affected.
 */
export async function failAuditEntries(db: Database, match: AuditFailureMatch): Promise<() => Promise<void>> {
  const conditions = [
    match.workspaceId === undefined ? null : condition('NEW.workspace_id', match.workspaceId),
    match.targetId === undefined ? null : condition('NEW.target_id', match.targetId),
    match.action === undefined ? null : condition('NEW.action', match.action),
    match.email === undefined ? null : condition("NEW.details ->> 'email'", match.email),
  ].filter((part): part is string => part !== null)

  if (conditions.length === 0) {
    throw new Error('failAuditEntries needs something to match, or it would fail every audit insert')
  }

  const trigger = `test_fail_audit_${randomUUID().replaceAll('-', '_')}`

  await db.execute(
    sql.raw(`CREATE OR REPLACE FUNCTION test_fail_audit_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'test: audit entry refused' USING ERRCODE = 'P0001';
END;
$$`),
  )
  // Every value is checked by `condition`, so it is safe in the statement.
  await db.execute(
    sql.raw(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_entry FOR EACH ROW WHEN (${conditions.join(' AND ')}) EXECUTE FUNCTION test_fail_audit_entry()`,
    ),
  )

  return async () => {
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${trigger} ON audit_entry`))
  }
}

/** Makes every audit insert for one workspace fail, until the returned function is called. */
export function failAuditEntriesIn(db: Database, workspaceId: string): Promise<() => Promise<void>> {
  return failAuditEntries(db, { workspaceId })
}
