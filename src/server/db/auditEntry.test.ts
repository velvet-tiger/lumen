import { randomUUID } from 'node:crypto'

import { eq, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { recordAuditEntry } from '../audit/record.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { drizzleAuditWriter } from './auditWrites.ts'
import { auditEntry, session, user } from './schema/index.ts'

/**
 * The database's own guarantees for the audit log (migration 0005): nobody,
 * not even a query that bypasses Lumen's code, can change an entry, or
 * delete one before it is 7 years old.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** Records an entry through the real writer, and returns its id. */
async function recordOne(): Promise<string> {
  const targetId = randomUUID()

  await recordAuditEntry(drizzleAuditWriter(database.db), {
    action: 'platform_admin.granted',
    actor: { kind: 'operator' },
    surface: 'cli',
    workspaceId: null,
    targetId,
    details: { email: `guarantee-${targetId}@example.com` },
  })

  const [row] = await database.db.select({ id: auditEntry.id }).from(auditEntry).where(eq(auditEntry.targetId, targetId))

  if (row === undefined) {
    throw new Error('recordAuditEntry wrote no row')
  }

  return row.id
}

/**
 * Inserts an entry that happened `years` ago, as a clean-up job would find
 * it. The database stamps every insert with its own clock (migration 0006),
 * so this turns that trigger off for one insert, inside one transaction, the
 * way only the table's owner can. The app's code has no such path.
 */
async function recordOneFrom(years: number): Promise<string> {
  const id = randomUUID()

  await database.db.transaction(async (tx) => {
    await tx.execute(sql`alter table audit_entry disable trigger audit_entry_set_occurred_at`)
    await tx.execute(
      sql`insert into audit_entry (id, occurred_at, action, actor_kind, surface) values (${id}, now() - make_interval(years => ${years}), 'platform_admin.granted', 'operator', 'cli')`,
    )
    await tx.execute(sql`alter table audit_entry enable trigger audit_entry_set_occurred_at`)
  })
  return id
}

/** The Postgres error a failed statement threw, wherever Drizzle wrapped it. */
async function postgresErrorOf(statement: Promise<unknown>): Promise<InstanceType<typeof postgres.PostgresError>> {
  try {
    await statement
  } catch (error: unknown) {
    let current: unknown = error

    while (current instanceof Error) {
      if (current instanceof postgres.PostgresError) {
        return current
      }

      current = current.cause
    }

    throw error
  }

  throw new Error('The statement succeeded, but it should have been refused')
}

async function exists(id: string): Promise<boolean> {
  return (await database.db.select({ id: auditEntry.id }).from(auditEntry).where(eq(auditEntry.id, id))).length === 1
}

describe('the audit_entry table', () => {
  it('refuses an UPDATE', async () => {
    const id = await recordOne()

    const error = await postgresErrorOf(database.db.update(auditEntry).set({ action: 'auth.signed_in' }).where(eq(auditEntry.id, id)))

    expect(error.code).toBe('23001')
    expect(error.constraint_name).toBe('audit_entry_append_only')
    expect((await database.db.select({ action: auditEntry.action }).from(auditEntry).where(eq(auditEntry.id, id)))[0]?.action).toBe(
      'platform_admin.granted',
    )
  })

  it('refuses a DELETE of an entry younger than 7 years', async () => {
    const recent = await recordOne()
    const nearlySeven = await recordOneFrom(6)

    for (const id of [recent, nearlySeven]) {
      const error = await postgresErrorOf(database.db.delete(auditEntry).where(eq(auditEntry.id, id)))

      expect(error.constraint_name).toBe('audit_entry_append_only')
      expect(await exists(id)).toBe(true)
    }
  })

  it('allows a DELETE of an entry older than 7 years, for a later clean-up job', async () => {
    const old = await recordOneFrom(8)

    await database.db.delete(auditEntry).where(eq(auditEntry.id, old))

    expect(await exists(old)).toBe(false)
  })

  it('refuses a TRUNCATE', async () => {
    const id = await recordOne()

    const error = await postgresErrorOf(database.db.execute(sql`truncate audit_entry`))

    expect(error.constraint_name).toBe('audit_entry_append_only')
    expect(await exists(id)).toBe(true)
  })

  it('sets occurred_at itself, so an entry cannot be back-dated and then deleted', async () => {
    const id = randomUUID()

    await database.db.execute(
      sql`insert into audit_entry (id, occurred_at, action, actor_kind, surface) values (${id}, now() - interval '8 years', 'platform_admin.granted', 'operator', 'cli')`,
    )

    const [row] = await database.db.select({ occurredAt: auditEntry.occurredAt }).from(auditEntry).where(eq(auditEntry.id, id))
    expect(Math.abs((row?.occurredAt.getTime() ?? 0) - Date.now())).toBeLessThan(60_000)
    const error = await postgresErrorOf(database.db.delete(auditEntry).where(eq(auditEntry.id, id)))
    expect(error.constraint_name).toBe('audit_entry_append_only')
  })

  it('keeps entries written in one transaction in the order they were written', async () => {
    const ids = [randomUUID(), randomUUID(), randomUUID()]

    await database.db.transaction(async (tx) => {
      for (const id of ids) {
        await tx.execute(sql`insert into audit_entry (id, action, actor_kind, surface) values (${id}, 'platform_admin.granted', 'operator', 'cli')`)
      }
    })

    const rows = await database.db.execute<{ id: string }>(
      sql`select id from audit_entry where id in (${sql.join(ids.map((id) => sql`${id}`), sql`, `)}) order by occurred_at, id`,
    )
    expect(rows.map((row) => row.id)).toEqual(ids)
  })

  it('runs every audit trigger function with a fixed search_path', async () => {
    const functions = ['audit_entry_append_only', 'audit_entry_set_occurred_at', 'audit_account_created', 'audit_signed_in']
    const rows = await database.db.execute<{ proname: string; proconfig: string[] | null }>(
      sql`select proname, proconfig from pg_proc where proname in (${sql.join(functions.map((name) => sql`${name}`), sql`, `)})`,
    )

    expect(rows.map((row) => row.proname).sort()).toEqual([...functions].sort())
    for (const row of rows) {
      // pg_temp named last, so a temporary table can never come first (migration 0017).
      expect(row.proconfig, row.proname).toEqual(['search_path=public, pg_temp'])
    }
  })

  it('keeps at most 512 characters of a sign-in user agent', async () => {
    const accountId = randomUUID()
    const sessionId = randomUUID()
    await database.db.insert(user).values({ id: accountId, name: 'Agent', email: `agent-${accountId}@example.com` })

    await database.db.insert(session).values({
      id: sessionId,
      token: randomUUID(),
      userId: accountId,
      expiresAt: new Date(Date.now() + 60_000),
      userAgent: 'x'.repeat(5000),
    })

    const [row] = await database.db.select({ details: auditEntry.details }).from(auditEntry).where(eq(auditEntry.targetId, sessionId))
    expect(row?.details).toEqual({ userAgent: 'x'.repeat(512) })
  })

  it('refuses an actor kind or surface it does not know', async () => {
    const badKind = await postgresErrorOf(
      database.db.execute(sql`insert into audit_entry (action, actor_kind, surface) values ('x', 'robot', 'ui')`),
    )
    const badSurface = await postgresErrorOf(
      database.db.execute(sql`insert into audit_entry (action, actor_kind, surface) values ('x', 'operator', 'email')`),
    )

    expect(badKind.constraint_name).toBe('audit_entry_actor_kind_check')
    expect(badSurface.constraint_name).toBe('audit_entry_surface_check')
  })
})
