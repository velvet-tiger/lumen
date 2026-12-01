import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { eq, sql, TransactionRollbackError } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createTestWorkspace } from '../testing/workspaces.ts'
import { MIGRATIONS_FOLDER, runMigrations } from './migrations.ts'
import { oauthAccessToken, oauthClient, oauthConnection, oauthRefreshToken, record, recordRevision, recordTag, tag, user } from './schema/index.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

describe('runMigrations', () => {
  it('records Drizzle migrations and installs the job queue schema', async () => {
    const schemas = await database.db.execute<{ schema_name: string }>(
      sql`select schema_name from information_schema.schemata where schema_name in ('drizzle', 'pgboss') order by schema_name`,
    )

    expect(schemas.map((row) => row.schema_name)).toEqual(['drizzle', 'pgboss'])
  })

  it('is safe to run again on an up-to-date database', async () => {
    await expect(runMigrations(database.url, silentLogger)).resolves.toBeUndefined()
  })
})

describe('the vendor indexes (migration 0012)', () => {
  it('indexes a vendor’s renewal date and earliest certification expiry, for vendors only', async () => {
    const rows = await database.db.execute<{ indexname: string; indexdef: string }>(
      sql`select indexname, indexdef from pg_indexes where tablename = 'record' and indexname like 'record_vendor_%' order by indexname`,
    )

    expect(rows.map((row) => row.indexname)).toEqual(['record_vendor_certification_expiry_idx', 'record_vendor_renewal_date_idx'])

    for (const row of rows) {
      expect(row.indexdef, row.indexname).toContain(`WHERE (type = 'vendor'::text)`)
    }
  })

  it('finds the earliest certification expiry, ignoring certifications with none and anything malformed', async () => {
    const earliest = async (fields: unknown) => {
      const [row] = await database.db.execute<{ expiry: string | null }>(
        sql`select public.vendor_earliest_certification_expiry(${JSON.stringify(fields)}::jsonb) as expiry`,
      )

      return row?.expiry
    }

    expect(
      await earliest({
        certifications: [{ kind: 'soc_2', expiresOn: '2027-09-01' }, { kind: 'other' }, { kind: 'iso_27001', expiresOn: '2027-03-01' }],
      }),
    ).toBe('2027-03-01')
    expect(await earliest({ certifications: [{ kind: 'other' }] })).toBeNull()
    expect(await earliest({})).toBeNull()
    expect(await earliest({ certifications: 'none' })).toBeNull()
    expect(await earliest({ certifications: ['2027-01-01', { expiresOn: '2028-01-01' }] })).toBe('2028-01-01')
  })
})

describe('the handbook tree (migration 0013)', () => {
  it('keys each Page and its parent to the same workspace, and restricts deleting a parent', async () => {
    const rows = await database.db.execute<{ conname: string; definition: string }>(
      sql`select conname, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'page_tree'::regclass order by conname`,
    )
    const byName = new Map(rows.map((row) => [row.conname, row.definition]))

    expect(byName.get('page_tree_record_fk')).toContain('FOREIGN KEY (record_id, workspace_id) REFERENCES record(id, workspace_id) ON DELETE CASCADE')
    expect(byName.get('page_tree_parent_fk')).toContain('FOREIGN KEY (parent_id, workspace_id) REFERENCES record(id, workspace_id) ON DELETE RESTRICT')
    expect(byName.has('page_tree_sort_key_check')).toBe(true)
    expect(byName.has('page_tree_not_own_parent_check')).toBe(true)
  })
})

describe('the handbook sort key limits (migration 0014)', () => {
  it('caps a key at 64 characters and keeps siblings’ keys apart, checked at the end of each statement', async () => {
    const rows = await database.db.execute<{ conname: string; definition: string; condeferrable: boolean }>(
      sql`select conname, pg_get_constraintdef(oid) as definition, condeferrable from pg_constraint where conrelid = 'page_tree'::regclass`,
    )
    const byName = new Map(rows.map((row) => [row.conname, row]))

    expect(byName.get('page_tree_sort_key_check')?.definition).toContain('length(sort_key) <= 64')
    expect(byName.get('page_tree_sibling_sort_key_unique')?.definition).toContain('UNIQUE NULLS NOT DISTINCT (workspace_id, parent_id, sort_key)')
    expect(byName.get('page_tree_sibling_sort_key_unique')?.condeferrable).toBe(true)
  })
})

describe('revisions (migration 0015)', () => {
  it('keys each revision to its record and workspace, cascading on delete', async () => {
    const rows = await database.db.execute<{ conname: string; definition: string }>(
      sql`select conname, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'record_revision'::regclass order by conname`,
    )
    const byName = new Map(rows.map((row) => [row.conname, row.definition]))

    expect(byName.get('record_revision_record_fk')).toContain('FOREIGN KEY (record_id, workspace_id) REFERENCES record(id, workspace_id) ON DELETE CASCADE')
    expect(byName.get('record_revision_pkey')).toContain('PRIMARY KEY (record_id, revision)')
    expect(byName.get('record_revision_summary_check')).toContain('500')
  })

  it('runs the trigger function with a fixed search path, naming public.record in full (migration 0016)', async () => {
    const [row] = await database.db.execute<{ config: string[] | null; source: string }>(
      sql`select proconfig as config, prosrc as source from pg_proc where proname = 'record_revision_kept'`,
    )

    expect(row?.config).toEqual(['search_path=public, pg_temp'])
    expect(row?.source).toContain('FROM public.record WHERE')
  })

  it('gives a record that existed before it one revision, at its current number, with its tags by name', async () => {
    // The backfill, as the migration runs it, for one record made without a revision, as before 0015.
    const migration = await readFile(join(MIGRATIONS_FOLDER, '0015_record_revision.sql'), 'utf8')
    const backfill = migration.split('--> statement-breakpoint').at(-1) ?? ''
    expect(backfill).toContain('FROM record r;')

    const workspace = await createTestWorkspace(database.db, 'backfill')
    const recordId = randomUUID()
    const tagId = randomUUID()
    const updatedAt = new Date('2026-11-01T00:00:00Z')

    await database.db.insert(record).values({
      id: recordId,
      workspaceId: workspace.id,
      type: 'test_note',
      title: 'Older record',
      slug: 'older-record',
      status: 'draft',
      body: 'Before history',
      fields: { topic: 'old' },
      classification: 'internal',
      reviewBy: '2027-01-01',
      revision: 4,
      archivedAt: updatedAt,
      updatedAt,
    })
    await database.db.insert(tag).values({ id: tagId, workspaceId: workspace.id, name: 'Legacy' })
    await database.db.insert(recordTag).values({ recordId, tagId, workspaceId: workspace.id })

    // Only this record: every other one in the test database already has its revisions.
    await database.db.execute(sql.raw(backfill.replace('FROM record r;', `FROM record r WHERE r.id = '${recordId}';`)))

    const rows = await database.db.select().from(recordRevision).where(eq(recordRevision.recordId, recordId))

    expect(rows).toEqual([
      expect.objectContaining({
        workspaceId: workspace.id,
        revision: 4,
        title: 'Older record',
        body: 'Before history',
        fields: { topic: 'old' },
        reviewBy: '2027-01-01',
        archived: true,
        tags: [{ id: tagId, name: 'Legacy' }],
        actorKind: 'system',
        actorAccountId: null,
        surface: 'migration',
        summary: 'History before revisions were kept is not available',
        sources: [],
        createdAt: updatedAt,
      }),
    ])
  })
})

describe('OAuth connection data fixes (migrations 0026 and 0027, LIT-44)', () => {
  /** A migration's statements, as the migrator splits them, less any that `skip` matches. */
  async function statementsOf(file: string, skip: (statement: string) => boolean = () => false): Promise<readonly string[]> {
    const migration = await readFile(join(MIGRATIONS_FOLDER, file), 'utf8')

    return migration
      .split('--> statement-breakpoint')
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0 && !skip(statement))
  }

  it('revokes live code-less connections, and keeps only tokens a live connection’s code issued', async () => {
    const fix0026 = await statementsOf('0026_oauth_connection_bound.sql', (statement) => statement.includes('ADD CONSTRAINT'))
    const fix0027 = await statementsOf('0027_oauth_tokens_bound_by_code.sql')
    const id = (label: string) => `${label}-${randomUUID()}`
    const accountId = id('account')
    const clientId = id('client')
    const connection = { liveUnbound: id('live-unbound'), revokedUnbound: id('revoked-unbound'), liveBound: id('live-bound'), revokedBound: id('revoked-bound') }
    const codes = { live: id('code-live'), revoked: id('code-revoked') }
    const tokens = { unbound: id('token-unbound'), revokedConnection: id('token-revoked'), bound: id('token-bound') }
    const revokedAt = new Date('2026-11-30T00:00:00Z')
    const observed: Record<string, unknown> = {}

    // Run on the shared test database inside a transaction, then roll back, so no other row is changed for good.
    await database.db
      .transaction(async (tx) => {
        // Seeding a live code-less row needs the CHECK off, as before 0026.
        await tx.execute(sql`alter table oauth_connection drop constraint oauth_connection_bound_check`)
        await tx.insert(user).values({ id: accountId, name: 'Migration', email: `${accountId}@example.com` })
        await tx.insert(oauthClient).values({ id: clientId, clientId, redirectUris: ['http://127.0.0.1:1/cb'] })
        await tx.insert(oauthConnection).values([
          { id: connection.liveUnbound, accountId, clientId, access: 'read', createdAt: revokedAt },
          { id: connection.revokedUnbound, accountId, clientId, access: 'read', createdAt: revokedAt, revokedAt },
          { id: connection.liveBound, accountId, clientId, access: 'read', createdAt: revokedAt, authorizationCodeId: codes.live },
          { id: connection.revokedBound, accountId, clientId, access: 'read', createdAt: revokedAt, revokedAt, authorizationCodeId: codes.revoked },
        ])
        const token = (tokenId: string, authorizationCodeId: string | null) => ({ id: tokenId, token: tokenId, clientId, userId: accountId, authorizationCodeId, scopes: ['lumen:read'] })
        await tx.insert(oauthRefreshToken).values([token(tokens.unbound, null), token(tokens.revokedConnection, codes.revoked), token(tokens.bound, codes.live)])
        await tx.insert(oauthAccessToken).values([token(tokens.unbound, null), token(tokens.revokedConnection, codes.revoked), token(tokens.bound, codes.live)])

        for (const statement of fix0026) {
          await tx.execute(sql.raw(statement))
        }

        // 0026 deletes by person and client: this pair has a bound connection, so the revoked connection's tokens survive it.
        observed.after0026 = (await tx.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken).where(eq(oauthRefreshToken.clientId, clientId))).map((row) => row.id).sort()

        for (const statement of fix0027) {
          await tx.execute(sql.raw(statement))
        }

        observed.connections = await tx
          .select({ id: oauthConnection.id, revokedAt: oauthConnection.revokedAt })
          .from(oauthConnection)
          .where(eq(oauthConnection.clientId, clientId))
        observed.refresh = (await tx.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken).where(eq(oauthRefreshToken.clientId, clientId))).map((row) => row.id)
        observed.access = (await tx.select({ id: oauthAccessToken.id }).from(oauthAccessToken).where(eq(oauthAccessToken.clientId, clientId))).map((row) => row.id)
        tx.rollback()
      })
      .catch((error: unknown) => {
        // The rollback above ends the transaction on purpose.
        if (!(error instanceof TransactionRollbackError)) {
          throw error
        }
      })

    const byId = new Map((observed.connections as { id: string; revokedAt: Date | null }[]).map((row) => [row.id, row.revokedAt]))
    expect(byId.get(connection.liveUnbound)).not.toBeNull()
    expect(byId.get(connection.revokedUnbound)).toEqual(revokedAt)
    expect(byId.get(connection.liveBound)).toBeNull()
    expect(byId.get(connection.revokedBound)).toEqual(revokedAt)
    expect(observed.after0026).toEqual([tokens.bound, tokens.revokedConnection, tokens.unbound].sort())
    expect(observed.refresh).toEqual([tokens.bound])
    expect(observed.access).toEqual([tokens.bound])
  })
})
