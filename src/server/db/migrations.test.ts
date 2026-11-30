import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { runMigrations } from './migrations.ts'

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
