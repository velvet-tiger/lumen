import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createTestWorkspace } from '../testing/workspaces.ts'
import { MIGRATIONS_FOLDER, runMigrations } from './migrations.ts'
import { record, recordRevision, recordTag, tag } from './schema/index.ts'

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
