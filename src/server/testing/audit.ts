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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u

/**
 * Makes every audit insert for one workspace fail, until the returned
 * function is called. A trigger, so the failure happens inside the database
 * transaction, exactly where a real one would. Limited to one workspace so
 * nothing else in the test database is affected.
 */
export async function failAuditEntriesIn(db: Database, workspaceId: string): Promise<() => Promise<void>> {
  if (!UUID.test(workspaceId)) {
    throw new Error(`failAuditEntriesIn needs a test workspace's UUID, not "${workspaceId}"`)
  }

  const trigger = `test_fail_audit_${workspaceId.replaceAll('-', '_')}`

  await db.execute(
    sql.raw(`CREATE OR REPLACE FUNCTION test_fail_audit_entry() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'test: audit entry refused' USING ERRCODE = 'P0001';
END;
$$`),
  )
  // The id is checked above, so it is safe in the statement.
  await db.execute(
    sql.raw(
      `CREATE TRIGGER ${trigger} BEFORE INSERT ON audit_entry FOR EACH ROW WHEN (NEW.workspace_id = '${workspaceId}') EXECUTE FUNCTION test_fail_audit_entry()`,
    ),
  )

  return async () => {
    await db.execute(sql.raw(`DROP TRIGGER IF EXISTS ${trigger} ON audit_entry`))
  }
}
