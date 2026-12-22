import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from './database.ts'
import type { TestDatabase } from './database.ts'
import { fixtureInstance, fixtureInstanceWithoutTables } from './fixtureInstance/instance.ts'
import { migrateScratchDatabase } from './index.ts'

let database: TestDatabase
let folder: string
let emptyFolder: string

beforeAll(async () => {
  database = await connectTestDatabase()
  folder = await mkdtemp(join(tmpdir(), 'lumen-scratch-migrations-'))
  await mkdir(join(folder, 'meta'))
  emptyFolder = await mkdtemp(join(tmpdir(), 'lumen-no-migrations-'))
  await mkdir(join(emptyFolder, 'meta'))
  const entries = ['0000_one', '0001_two'].map((tag, idx) => ({ idx, version: '7', when: 1_700_000_000_000 + idx, tag, breakpoints: true }))
  await writeFile(join(folder, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries }))
  await writeFile(join(folder, '0000_one.sql'), 'CREATE TABLE "one" ("workspace_id" text REFERENCES "public"."workspace"("id"));')
})

afterAll(async () => {
  await rm(folder, { recursive: true, force: true })
  await rm(emptyFolder, { recursive: true, force: true })
  await database.close()
})

/** The scratch databases this worker's database left behind. */
async function leftOver(): Promise<number> {
  const rows = await database.db.execute(sql`select 1 from pg_database where starts_with(datname, current_database() || '_instance_')`)

  return rows.length
}

describe('migrateScratchDatabase', () => {
  it('names every migration it applied, and removes its database', async () => {
    await writeFile(join(folder, '0001_two.sql'), 'ALTER TABLE "one" ADD COLUMN "note" text;')

    expect(await migrateScratchDatabase({ ...fixtureInstance, migrationsFolder: folder })).toEqual({ declared: ['0000_one', '0001_two'], applied: ['0000_one', '0001_two'] })
    expect(await leftOver()).toBe(0)
  })

  it('rejects when a migration fails, and still removes its database', async () => {
    await writeFile(join(folder, '0001_two.sql'), 'ALTER TABLE "no_such_table" ADD COLUMN "note" text;')

    await expect(migrateScratchDatabase({ ...fixtureInstance, migrationsFolder: folder })).rejects.toThrow()
    expect(await leftOver()).toBe(0)
  })

  it('gives empty lists for an instance with no migrations', async () => {
    await writeFile(join(emptyFolder, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: [] }))

    expect(await migrateScratchDatabase({ ...fixtureInstanceWithoutTables, migrationsFolder: emptyFolder })).toEqual({ declared: [], applied: [] })
    expect(await migrateScratchDatabase(fixtureInstanceWithoutTables)).toEqual({ declared: [], applied: [] })
  })
})
