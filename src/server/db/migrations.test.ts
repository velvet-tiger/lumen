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
