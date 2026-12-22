import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { invitation, platformAdmin, user } from './db/schema/index.ts'
import { uniqueEmail } from './testing/auth.ts'
import { connectTestDatabase } from './testing/database.ts'
import type { TestDatabase } from './testing/database.ts'
import { createScratchDatabase } from './testing/scratchDatabase.ts'

/**
 * The commands with no test file of their own, each run in its own process as
 * a person would. The environment is spelled out, so no `.env` file is read.
 */

const COMMAND = fileURLToPath(new URL('./testing/fixtureInstance/command.ts', import.meta.url))
const INDEX = new URL('./index.ts', import.meta.url).href
const FIXTURE = new URL('./testing/fixtureInstance/instance.ts', import.meta.url).href

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

interface RunResult {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

function run(nodeArguments: readonly string[], databaseUrl: string): Promise<RunResult> {
  const env = { DATABASE_URL: databaseUrl, LOG_LEVEL: 'error', AUTH_ALLOWED_DOMAINS: 'example.com' }

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, nodeArguments, { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

/** A program that runs `migrate` for the fixture with `migrationsFolder` in place of its own, which is empty. Undefined leaves the folder out. */
function migrateWith(migrationsFolder: string | undefined): readonly string[] {
  const program = `const { runLumenCommand } = await import(${JSON.stringify(INDEX)});
    const { fixtureInstance: { migrationsFolder: _own, ...rest } } = await import(${JSON.stringify(FIXTURE)});
    await runLumenCommand({ instance: { ...rest, ...${JSON.stringify({ migrationsFolder })} }, argv: ['migrate'] });`

  return ['--input-type=module', '--eval', program]
}

/** An instance's migrations folder with one migration, whose table references core's `workspace`. */
async function folderWithOneMigration(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'lumen-command-migrations-'))
  const entry = { idx: 0, version: '7', when: Date.now(), tag: '0000_fixture_note', breakpoints: true }

  await mkdir(join(folder, 'meta'))
  await writeFile(join(folder, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: [entry] }))
  await writeFile(join(folder, '0000_fixture_note.sql'), 'CREATE TABLE "fixture_note" ("workspace_id" text NOT NULL REFERENCES "public"."workspace"("id"));')

  return folder
}

describe('migrate', () => {
  it('brings an empty database up to date with core’s migrations and the passed instance’s', async () => {
    const folder = await folderWithOneMigration()

    try {
      const scratch = await createScratchDatabase('migratecmd')

      try {
        expect(await run(migrateWith(folder), scratch.url)).toEqual({ code: 0, stdout: '', stderr: '' })

        const [found] = await scratch.db.execute<{ core: string | null; instance: string | null; jobs: string | null }>(
          sql`select to_regclass('record')::text as core, to_regclass('fixture_note')::text as instance, to_regclass('pgboss.job')::text as jobs`,
        )
        expect(found).toEqual({ core: 'record', instance: 'fixture_note', jobs: 'pgboss.job' })
      } finally {
        await scratch.drop()
      }
    } finally {
      await rm(folder, { recursive: true, force: true })
    }
  })

  it('skips the instance’s step when the instance has no migrations folder', async () => {
    const scratch = await createScratchDatabase('migratenone')

    try {
      expect(await run(migrateWith(undefined), scratch.url)).toEqual({ code: 0, stdout: '', stderr: '' })

      const [found] = await scratch.db.execute<{ core: string | null; tracking: string | null; jobs: string | null }>(
        sql`select to_regclass('record')::text as core, to_regclass('drizzle.__drizzle_instance_migrations')::text as tracking, to_regclass('pgboss.job')::text as jobs`,
      )
      expect(found).toEqual({ core: 'record', tracking: null, jobs: 'pgboss.job' })
    } finally {
      await scratch.drop()
    }
  })

  it('refuses a migrations folder with no journal', async () => {
    const folder = join(tmpdir(), `lumen-no-such-folder-${randomUUID()}`)
    const result = await run(migrateWith(folder), database.url)

    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain(`it has no readable journal at ${join(folder, 'meta', '_journal.json')}.`)
  })
})

describe('admin', () => {
  it('makes an existing account a platform admin and exits 0', async () => {
    const id = randomUUID()
    const email = uniqueEmail('cli-admin')
    await database.db.insert(user).values({ id, name: 'CLI', email })

    const result = await run([COMMAND, 'admin', email], database.url)

    expect(result).toMatchObject({ code: 0, stderr: '' })
    expect(result.stdout).toContain(email)
    expect(await database.db.select().from(platformAdmin).where(eq(platformAdmin.accountId, id))).toHaveLength(1)
  })

  it('exits 1 for an address with no account', async () => {
    const email = uniqueEmail('cli-no-account')
    const result = await run([COMMAND, 'admin', email], database.url)

    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain(email)
  })
})

describe('bootstrap', () => {
  it('invites an address with a pending admin grant and exits 0', async () => {
    const email = uniqueEmail('cli-bootstrap')

    const result = await run([COMMAND, 'bootstrap', email], database.url)

    expect(result).toMatchObject({ code: 0, stderr: '' })
    expect(result.stdout).toContain(email)
    expect(await database.db.select({ grant: invitation.pendingAdminGrant }).from(invitation).where(eq(invitation.email, email))).toEqual([{ grant: 'command' }])
  })

  it('exits 1 for an address outside the allowed domains', async () => {
    const email = uniqueEmail('cli-bootstrap', 'example.org')
    const result = await run([COMMAND, 'bootstrap', email], database.url)

    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(await database.db.select().from(invitation).where(eq(invitation.email, email))).toEqual([])
  })
})
