import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { serverInstance } from '../../instance/server/settings.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_INSTANCE_NODE_ARGUMENTS } from '../testing/fixtureInstance/nodeArguments.ts'
import { workspace } from './schema/index.ts'
import { seedWorkspaces } from './seedWorkspaces.ts'

const SCRIPT = fileURLToPath(new URL('./seed.ts', import.meta.url))
const SLUGS = serverInstance.seedWorkspaces.map((seed) => seed.slug)

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

async function seeded() {
  return database.db
    .select({ id: workspace.id, slug: workspace.slug, name: workspace.name })
    .from(workspace)
    .where(inArray(workspace.slug, SLUGS))
    .orderBy(workspace.slug)
}

function runSeed(): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...FIXTURE_INSTANCE_NODE_ARGUMENTS, SCRIPT], { env: { DATABASE_URL: database.url, LOG_LEVEL: 'error' } })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

describe('seedWorkspaces', () => {
  it("creates the instance's seeded workspaces, and is safe to run again", async () => {
    await seedWorkspaces(database.db)
    const first = await seeded()

    expect(first.map(({ slug, name }) => ({ slug, name }))).toEqual(
      [...serverInstance.seedWorkspaces].sort((a, b) => a.slug.localeCompare(b.slug)).map(({ slug, name }) => ({ slug, name })),
    )

    const again = await seedWorkspaces(database.db)

    expect(again.every((outcome) => outcome.kind === 'already_present')).toBe(true)
    expect(await seeded()).toEqual(first)
  })

  it('runs as `npm run seed`, with the starter tags, and changes nothing the second time', async () => {
    await runSeed()
    const before = await seeded()

    const result = await runSeed()

    expect(result).toMatchObject({ code: 0, stderr: '' })
    expect(result.stdout).toContain(`Workspace ${serverInstance.seedWorkspaces[0]?.slug} already exists. Nothing changed.`)
    // The starter tags come after the workspaces (decision 34), and a second run has them all.
    expect(result.stdout).toContain(`Workspace ${serverInstance.seedWorkspaces[0]?.slug} has every starter tag. Nothing changed.`)
    expect(await seeded()).toEqual(before)
  })
})
