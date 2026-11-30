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
