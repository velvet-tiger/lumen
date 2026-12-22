import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { eq, sql } from 'drizzle-orm'
import { migrate } from 'drizzle-orm/postgres-js/migrator'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createScratchDatabase } from '../testing/scratchDatabase.ts'
import { fixtureInstance } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { createTestWorkspace } from '../testing/workspaces.ts'
import {
  applyInstanceMigrations,
  CORE_MIGRATIONS_SCHEMA,
  CORE_MIGRATIONS_TABLE,
  findSkippedMigrations,
  INSTANCE_MIGRATIONS_SCHEMA,
  INSTANCE_MIGRATIONS_TABLE,
  MIGRATIONS_FOLDER,
  readJournal,
  readRecordedMigrations,
  runMigrations,
  SkippedMigrationsError,
} from './migrations.ts'
import { oauthAccessToken, oauthClient, oauthConnection, oauthRefreshToken, record, recordRevision, recordTag, tag, user } from './schema/index.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/**
 * A copy of the migrations folder holding only migrations 0000 to `last`,
 * so the real migrator stops there. Removed by the caller.
 */
async function migrationsUpTo(last: number): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'lumen-migrations-'))
  const journal = journalSchema.parse(JSON.parse(await readFile(join(MIGRATIONS_FOLDER, 'meta', '_journal.json'), 'utf8')))
  const kept = journal.entries.filter((entry) => entry.idx <= last)

  await mkdir(join(folder, 'meta'))
  await writeFile(join(folder, 'meta', '_journal.json'), JSON.stringify({ ...journal, entries: kept }))

  for (const entry of kept) {
    await copyFile(join(MIGRATIONS_FOLDER, `${entry.tag}.sql`), join(folder, `${entry.tag}.sql`))
  }

  return folder
}

/** Removes a temporary folder a test made. */
function removeFolder(folder: string): () => Promise<void> {
  return () => rm(folder, { recursive: true, force: true })
}

/**
 * Runs every cleanup a test registered as it made each resource, so a
 * failure part way through still removes what was made. Throws if any fails.
 */
async function runCleanups(cleanups: ReadonlyArray<() => Promise<void>>): Promise<void> {
  const failures = (await Promise.allSettled(cleanups.map((cleanup) => cleanup()))).filter((result): result is PromiseRejectedResult => result.status === 'rejected')

  if (failures.length > 0) {
    throw new AggregateError(failures.map((failure) => failure.reason), 'A test cleanup failed.')
  }
}

const journalSchema = z.looseObject({ entries: z.array(z.looseObject({ idx: z.number().int(), tag: z.string() })) })

describe('runMigrations', () => {
  it('records Drizzle migrations and installs the job queue schema', async () => {
    const schemas = await database.db.execute<{ schema_name: string }>(
      sql`select schema_name from information_schema.schemata where schema_name in ('drizzle', 'pgboss') order by schema_name`,
    )

    expect(schemas.map((row) => row.schema_name)).toEqual(['drizzle', 'pgboss'])
  })

  it('is safe to run again on an up-to-date database', async () => {
    await expect(runMigrations(database.url, fixtureInstance.migrationsFolder, silentLogger)).resolves.toBeUndefined()
  })
})

describe('instance migrations (ADR-0020 step 6, VEL-589)', () => {
  /**
   * An instance migrations folder holding one migration per entry, each
   * creating a table named after its tag. Each table references core's
   * `workspace`, so it fails unless core ran first.
   */
  async function instanceFolder(entries: ReadonlyArray<{ readonly tag: string; readonly when: number }>): Promise<string> {
    const folder = await mkdtemp(join(tmpdir(), 'lumen-instance-migrations-'))
    const journal = { version: '7', dialect: 'postgresql', entries: entries.map((entry, idx) => ({ idx, version: '7', when: entry.when, tag: entry.tag, breakpoints: true })) }

    await mkdir(join(folder, 'meta'))
    await writeFile(join(folder, 'meta', '_journal.json'), JSON.stringify(journal))

    for (const entry of entries) {
      const statement = `CREATE TABLE "${entry.tag}" ("id" text PRIMARY KEY NOT NULL, "workspace_id" text NOT NULL REFERENCES "public"."workspace"("id"));`
      await writeFile(join(folder, `${entry.tag}.sql`), statement)
    }

    return folder
  }

  /** The newest core migration's `when`. */
  async function lastCoreWhen(): Promise<number> {
    const last = (await readJournal(MIGRATIONS_FOLDER)).at(-1)

    if (last === undefined) {
      throw new Error('The core migrations journal has no entries.')
    }

    return last.when
  }

  /** The `created_at` of every migration a tracking table records, oldest first. */
  async function recorded(db: TestDatabase['db'], schema: string, table: string): Promise<number[]> {
    return (await readRecordedMigrations(db, schema, table)).sort((left, right) => left - right)
  }

  const recordedCore = (db: TestDatabase['db']) => recorded(db, CORE_MIGRATIONS_SCHEMA, CORE_MIGRATIONS_TABLE)
  const recordedInstance = (db: TestDatabase['db']) => recorded(db, INSTANCE_MIGRATIONS_SCHEMA, INSTANCE_MIGRATIONS_TABLE)

  it('keeps the instance tracking table beside core’s, in the drizzle schema', async () => {
    // The worker's test database has been through runMigrations.
    const rows = await database.db.execute<{ table: string }>(
      sql`select table_schema || '.' || table_name as table from information_schema.tables where table_schema = 'drizzle' order by table_name`,
    )

    expect(rows.map((row) => row.table)).toEqual(['drizzle.__drizzle_instance_migrations', 'drizzle.__drizzle_migrations'])
  })

  it('applies core first, then the instance, each recorded in its own table, and changes nothing when run again', async () => {
    const cleanups: Array<() => Promise<void>> = []

    try {
      const folder = await instanceFolder([{ tag: '0000_instance_note', when: Date.now() }])
      cleanups.push(removeFolder(folder))
      const scratch = await createScratchDatabase('instancemig')
      cleanups.push(scratch.drop)

      await runMigrations(scratch.url, folder, silentLogger)

      const entries = await readJournal(MIGRATIONS_FOLDER)
      const [foreignKey] = await scratch.db.execute<{ definition: string }>(
        sql`select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = '"0000_instance_note"'::regclass and contype = 'f'`,
      )
      expect(foreignKey?.definition).toContain('REFERENCES workspace(id)')
      expect(await recordedCore(scratch.db)).toEqual(entries.map((entry) => entry.when))
      expect(await recordedInstance(scratch.db)).toHaveLength(1)

      await expect(runMigrations(scratch.url, folder, silentLogger)).resolves.toBeUndefined()

      expect(await recordedCore(scratch.db)).toHaveLength(entries.length)
      expect(await recordedInstance(scratch.db)).toHaveLength(1)
    } finally {
      await runCleanups(cleanups)
    }
  })

  it('still applies a core migration released after an instance migration that was made later still', async () => {
    const cleanups: Array<() => Promise<void>> = []

    try {
      const entries = await readJournal(MIGRATIONS_FOLDER)
      const lastWhen = await lastCoreWhen()
      const upToPrevious = await migrationsUpTo(entries.length - 2)
      cleanups.push(removeFolder(upToPrevious))
      // Generated on the adopter's machine after the last core migration, but applied before the adopter upgraded to it.
      const folder = await instanceFolder([{ tag: '0000_instance_note', when: lastWhen + 1 }])
      cleanups.push(removeFolder(folder))
      const scratch = await createScratchDatabase('instanceorder')
      cleanups.push(scratch.drop)

      await migrate(scratch.db, { migrationsFolder: upToPrevious })
      await applyInstanceMigrations(scratch.db, folder)
      expect(await recordedCore(scratch.db)).not.toContain(lastWhen)

      await runMigrations(scratch.url, folder, silentLogger)

      expect(await recordedCore(scratch.db)).toEqual(entries.map((entry) => entry.when))
      expect(await recordedInstance(scratch.db)).toEqual([lastWhen + 1])
    } finally {
      await runCleanups(cleanups)
    }
  })

  it('would skip that core migration if the instance shared core’s table, which is why it has its own', async () => {
    const cleanups: Array<() => Promise<void>> = []

    try {
      const entries = await readJournal(MIGRATIONS_FOLDER)
      const lastWhen = await lastCoreWhen()
      const upToPrevious = await migrationsUpTo(entries.length - 2)
      cleanups.push(removeFolder(upToPrevious))
      const folder = await instanceFolder([{ tag: '0000_instance_note', when: lastWhen + 1 }])
      cleanups.push(removeFolder(folder))
      const scratch = await createScratchDatabase('sharedtable')
      cleanups.push(scratch.drop)

      await migrate(scratch.db, { migrationsFolder: upToPrevious })
      await migrate(scratch.db, { migrationsFolder: folder })
      await migrate(scratch.db, { migrationsFolder: MIGRATIONS_FOLDER })

      expect(await recordedCore(scratch.db)).not.toContain(lastWhen)
    } finally {
      await runCleanups(cleanups)
    }
  })

  it('refuses a folder holding a migration older than one already applied, naming it, and applies nothing', async () => {
    const cleanups: Array<() => Promise<void>> = []

    try {
      const newer = { tag: '0000_instance_newer', when: Date.now() }
      // Merged from another branch after `newer` was applied, with an older `when`.
      const merged = { tag: '0001_instance_merged', when: newer.when - 1000 }
      const applied = await instanceFolder([newer])
      cleanups.push(removeFolder(applied))
      const both = await instanceFolder([newer, merged])
      cleanups.push(removeFolder(both))
      const scratch = await createScratchDatabase('skipped')
      cleanups.push(scratch.drop)

      await runMigrations(scratch.url, applied, silentLogger)

      const refusal = runMigrations(scratch.url, both, silentLogger)
      await expect(refusal).rejects.toBeInstanceOf(SkippedMigrationsError)
      await expect(refusal).rejects.toMatchObject({ folder: both, tags: [merged.tag] })

      const [table] = await scratch.db.execute<{ found: string | null }>(sql`select to_regclass('"0001_instance_merged"')::text as found`)
      expect(table?.found).toBeNull()
      expect(await recordedInstance(scratch.db)).toEqual([newer.when])
    } finally {
      await runCleanups(cleanups)
    }
  })
})

describe('findSkippedMigrations', () => {
  const entries = [
    { tag: '0000_a', when: 100 },
    { tag: '0001_b', when: 200 },
    { tag: '0002_c', when: 300 },
  ]

  it('skips nothing on a database that has applied none', () => {
    expect(findSkippedMigrations(entries, [])).toEqual([])
  })

  it('skips nothing when every older entry is recorded and the rest are newer', () => {
    expect(findSkippedMigrations(entries, [100])).toEqual([])
    expect(findSkippedMigrations(entries, [100, 200, 300])).toEqual([])
  })

  it('names each entry at or below the newest recorded one that has no row of its own', () => {
    expect(findSkippedMigrations(entries, [100, 300])).toEqual(['0001_b'])
    expect(findSkippedMigrations(entries, [300])).toEqual(['0000_a', '0001_b'])
  })

  it('ignores recorded rows the journal no longer names', () => {
    expect(findSkippedMigrations(entries, [50, 100])).toEqual([])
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

describe('OAuth connection data fixes (migrations 0026 and 0027, VEL-550)', () => {
  it('revokes live code-less connections, and keeps only tokens a live connection’s code issued', async () => {
    // A database of its own, migrated to 0025, so the rows can be seeded as they were before 0026's CHECK.
    const cleanups: Array<() => Promise<void>> = []

    try {
      const upTo0025 = await migrationsUpTo(25)
      cleanups.push(removeFolder(upTo0025))
      const upTo0026 = await migrationsUpTo(26)
      cleanups.push(removeFolder(upTo0026))
      const scratch = await createScratchDatabase('oauthfix')
      cleanups.push(scratch.drop)
      const { db } = scratch
      const id = (label: string) => `${label}-${randomUUID()}`
      const accountId = id('account')
      const clientId = id('client')
      const connection = { liveUnbound: id('live-unbound'), revokedUnbound: id('revoked-unbound'), liveBound: id('live-bound'), revokedBound: id('revoked-bound') }
      const codes = { live: id('code-live'), revoked: id('code-revoked') }
      const tokens = { unbound: id('token-unbound'), revokedConnection: id('token-revoked'), bound: id('token-bound') }
      const revokedAt = new Date('2026-11-30T00:00:00Z')

      await migrate(db, { migrationsFolder: upTo0025 })
      await db.insert(user).values({ id: accountId, name: 'Migration', email: `${accountId}@example.com` })
      await db.insert(oauthClient).values({ id: clientId, clientId, redirectUris: ['http://127.0.0.1:1/cb'] })
      await db.insert(oauthConnection).values([
        { id: connection.liveUnbound, accountId, clientId, access: 'read', createdAt: revokedAt },
        { id: connection.revokedUnbound, accountId, clientId, access: 'read', createdAt: revokedAt, revokedAt },
        { id: connection.liveBound, accountId, clientId, access: 'read', createdAt: revokedAt, authorizationCodeId: codes.live },
        { id: connection.revokedBound, accountId, clientId, access: 'read', createdAt: revokedAt, revokedAt, authorizationCodeId: codes.revoked },
      ])
      const token = (tokenId: string, authorizationCodeId: string | null) => ({ id: tokenId, token: tokenId, clientId, userId: accountId, authorizationCodeId, scopes: ['lumen:read'] })
      await db.insert(oauthRefreshToken).values([token(tokens.unbound, null), token(tokens.revokedConnection, codes.revoked), token(tokens.bound, codes.live)])
      await db.insert(oauthAccessToken).values([token(tokens.unbound, null), token(tokens.revokedConnection, codes.revoked), token(tokens.bound, codes.live)])

      await migrate(db, { migrationsFolder: upTo0026 })

      // 0026 deletes by person and client: this pair has a bound connection, so the revoked connection's tokens survive it.
      const after0026 = (await db.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken)).map((row) => row.id).sort()
      expect(after0026).toEqual([tokens.bound, tokens.revokedConnection, tokens.unbound].sort())

      await migrate(db, { migrationsFolder: MIGRATIONS_FOLDER })

      const rows = await db.select({ id: oauthConnection.id, revokedAt: oauthConnection.revokedAt }).from(oauthConnection)
      const byId = new Map(rows.map((row) => [row.id, row.revokedAt]))
      expect(byId.get(connection.liveUnbound)).not.toBeNull()
      expect(byId.get(connection.revokedUnbound)).toEqual(revokedAt)
      expect(byId.get(connection.liveBound)).toBeNull()
      expect(byId.get(connection.revokedBound)).toEqual(revokedAt)
      expect((await db.select({ id: oauthRefreshToken.id }).from(oauthRefreshToken)).map((row) => row.id)).toEqual([tokens.bound])
      expect((await db.select({ id: oauthAccessToken.id }).from(oauthAccessToken)).map((row) => row.id)).toEqual([tokens.bound])
    } finally {
      await runCleanups(cleanups)
    }
  })
})

describe('the search vector (migration 0030, VEL-538)', () => {
  /** `count` made-up words of six lower-case letters, distinct enough that few repeat. */
  function distinctWords(count: number): string {
    const letters = 'abcdefghijklmnopqrstuvwxyz'

    return Array.from({ length: count }, (_, index) => {
      let word = ''
      let rest = index + 1_000_000

      for (let place = 0; place < 6; place += 1) {
        word += letters[rest % letters.length]
        rest = Math.floor(rest / letters.length)
      }

      return word
    }).join(' ')
  }

  async function insertRecord(workspaceId: string, values: { readonly title: string; readonly body: string; readonly fields: Record<string, unknown> }): Promise<string> {
    const id = randomUUID()
    await database.db.insert(record).values({ id, workspaceId, type: 'page', slug: `search-${id}`, status: 'published', revision: 1, ...values })

    return id
  }

  it('indexes the title at weight A, string fields at B and the body at C, with a GIN index', async () => {
    const workspace = await createTestWorkspace(database.db, 'migration-search-weights')
    const id = await insertRecord(workspace.id, { title: 'Alpha', body: 'Gamma', fields: { note: 'Beta', count: 7, nested: { deep: 'Delta' } } })

    const [row] = await database.db.execute<{ vector: string }>(sql`select search_vector::text as vector from record where id = ${id}`)
    expect(row?.vector).toBe(`'alpha':1A 'beta':2B 'delta':4B 'gamma':5C`)

    const indexes = await database.db.execute<{ indexdef: string }>(sql`select indexdef from pg_indexes where indexname = 'record_search_vector_idx'`)
    expect(indexes[0]?.indexdef).toContain('USING gin (search_vector)')
  })

  it('stores a record with the largest fields and body allowed, all distinct words, under the 1 MiB tsvector cap', async () => {
    const workspace = await createTestWorkspace(database.db, 'migration-search-cap')
    // Fields up to 256 KiB as JSON (RECORD_FIELDS_MAX_BYTES), and a body of 1,000,000 characters (RECORD_BODY_MAX_CHARACTERS).
    const fields = { note: distinctWords(37_000) }
    const body = distinctWords(142_000)
    expect(Buffer.byteLength(JSON.stringify(fields))).toBeLessThanOrEqual(262_144)
    expect(body.length).toBeLessThanOrEqual(1_000_000)

    const id = await insertRecord(workspace.id, { title: 'Largest record', body, fields })

    const [row] = await database.db.execute<{ size: number }>(sql`select pg_column_size(search_vector) as size from record where id = ${id}`)
    expect(row?.size).toBeLessThan(1_048_576)
  })
})

describe('attachments (migration 0031, VEL-530)', () => {
  it('keys each attachment to its record and workspace, cascading on delete, with a unique storage key', async () => {
    const rows = await database.db.execute<{ conname: string; definition: string }>(
      sql`select conname, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'attachment'::regclass order by conname`,
    )
    const byName = new Map(rows.map((row) => [row.conname, row.definition]))

    expect(byName.get('attachment_record_fk')).toContain('FOREIGN KEY (record_id, workspace_id) REFERENCES record(id, workspace_id) ON DELETE CASCADE')
    expect(byName.get('attachment_storage_key_unique')).toBe('UNIQUE (storage_key)')
    expect(byName.get('attachment_file_name_check')).toContain('255')
    expect(byName.get('attachment_sha256_check')).toContain('[0-9a-f]{64}')
  })
})

describe('external references (migration 0034, VEL-557)', () => {
  it('keys each reference to its record and workspace, cascading on delete, once per item, with a link that is http or https', async () => {
    const rows = await database.db.execute<{ conname: string; definition: string }>(
      sql`select conname, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'external_ref'::regclass order by conname`,
    )
    const byName = new Map(rows.map((row) => [row.conname, row.definition]))

    expect(byName.get('external_ref_record_fk')).toContain('FOREIGN KEY (record_id, workspace_id) REFERENCES record(id, workspace_id) ON DELETE CASCADE')
    expect(byName.get('external_ref_record_item_unique')).toBe('UNIQUE (record_id, provider, object_type, external_id)')
    expect(byName.get('external_ref_url_check')).toContain('https?://')
  })

  it('gives every revision a list of references, empty by default, held by the append-only trigger', async () => {
    const [column] = await database.db.execute<{ defaultValue: string; nullable: string }>(
      sql`select column_default as "defaultValue", is_nullable as nullable from information_schema.columns where table_name = 'record_revision' and column_name = 'external_refs'`,
    )
    const [trigger] = await database.db.execute<{ source: string }>(sql`select prosrc as source from pg_proc where proname = 'record_revision_kept'`)

    expect(column).toEqual({ defaultValue: "'[]'::jsonb", nullable: 'NO' })
    expect(trigger?.source).toContain('NEW.external_refs')
    expect(trigger?.source).toContain('OLD.external_refs')
  })
})

describe('the stage of an external reference (migration 0035, VEL-560)', () => {
  it('adds a nullable status of 1 to 100 characters', async () => {
    const [column] = await database.db.execute<{ nullable: string }>(
      sql`select is_nullable as nullable from information_schema.columns where table_name = 'external_ref' and column_name = 'status'`,
    )
    const [check] = await database.db.execute<{ definition: string }>(
      sql`select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'external_ref'::regclass and conname = 'external_ref_status_check'`,
    )

    expect(column).toEqual({ nullable: 'YES' })
    expect(check?.definition).toContain('length(status) >= 1')
    expect(check?.definition).toContain('length(status) <= 100')
  })
})

describe('Kelpie webhooks (migrations 0036 and 0037, VEL-562)', () => {
  it('gives each connection a webhook status of none by default, with checks that keep the id, secret and failure in step with it', async () => {
    const [column] = await database.db.execute<{ defaultValue: string; nullable: string }>(
      sql`select column_default as "defaultValue", is_nullable as nullable from information_schema.columns where table_name = 'kelpie_connection' and column_name = 'webhook_status'`,
    )
    const rows = await database.db.execute<{ conname: string; definition: string }>(
      sql`select conname, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'kelpie_connection'::regclass and contype = 'c' and conname like 'kelpie_connection_webhook_%' order by conname`,
    )

    expect(column).toEqual({ defaultValue: "'none'::text", nullable: 'NO' })
    expect(rows.map((row) => row.conname)).toEqual([
      'kelpie_connection_webhook_claim_check',
      'kelpie_connection_webhook_connected_check',
      'kelpie_connection_webhook_failure_check',
      'kelpie_connection_webhook_id_check',
      'kelpie_connection_webhook_secret_check',
      'kelpie_connection_webhook_status_check',
    ])
  })

  it('keeps one delivery row per workspace and delivery id, tied to its workspace', async () => {
    const rows = await database.db.execute<{ conname: string; definition: string }>(
      sql`select conname, pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'kelpie_webhook_delivery'::regclass order by conname`,
    )
    const byName = new Map(rows.map((row) => [row.conname, row.definition]))

    expect(byName.get('kelpie_webhook_delivery_pkey')).toBe('PRIMARY KEY (workspace_id, delivery_id)')
    expect(byName.get('kelpie_webhook_delivery_workspace_id_workspace_id_fk')).toContain('REFERENCES workspace(id) ON DELETE RESTRICT')
    expect(byName.get('kelpie_webhook_delivery_id_check')).toContain('length(delivery_id)')
  })

  it('lets a registration claim hold a time, and nothing else hold one', async () => {
    const workspace = await createTestWorkspace(database.db, 'migration-0037')
    const [check] = await database.db.execute<{ definition: string }>(
      sql`select pg_get_constraintdef(oid) as definition from pg_constraint where conrelid = 'kelpie_connection'::regclass and conname = 'kelpie_connection_webhook_status_check'`,
    )

    expect(check?.definition).toContain('registering')
    const insert = (claimedAt: string | null) =>
      database.db.execute(
        sql`insert into kelpie_connection (workspace_id, base_url, sealed_key, key_last_four, status, webhook_status, webhook_claimed_at) values (${workspace.id}, 'https://au.kelpiecrm.com', 'sealed', '1234', 'working', 'registering', ${claimedAt}::timestamptz)`,
      )

    await expect(insert(null)).rejects.toThrow()
    await expect(insert(new Date().toISOString())).resolves.toBeDefined()
  })

  it('refuses a registered webhook with no secret', async () => {
    const workspace = await createTestWorkspace(database.db, 'migration-0036')

    await expect(
      database.db.execute(
        sql`insert into kelpie_connection (workspace_id, base_url, status, webhook_status, kelpie_webhook_id) values (${workspace.id}, 'https://au.kelpiecrm.com', 'disconnected', 'registered', 'whk_1')`,
      ),
    ).rejects.toThrow()
  })
})
