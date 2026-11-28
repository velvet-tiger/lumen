import { randomUUID } from 'node:crypto'

import { eq, sql } from 'drizzle-orm'
import postgres from 'postgres'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { recordAuditEntry } from '../audit/record.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { drizzleAuditWriter } from './auditWrites.ts'
import { auditEntry } from './schema/index.ts'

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

/** Inserts an entry that happened `years` ago, as a clean-up job would find it. */
async function recordOneFrom(years: number): Promise<string> {
  const id = randomUUID()

  await database.db.execute(
    sql`insert into audit_entry (id, occurred_at, action, actor_kind, surface) values (${id}, now() - make_interval(years => ${years}), 'platform_admin.granted', 'operator', 'cli')`,
  )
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
