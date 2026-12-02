import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { user } from '../db/schema/index.ts'
import { testAuthConfig, uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_INSTANCE_NODE_ARGUMENTS } from '../testing/fixtureInstance/nodeArguments.ts'
import { createTestWorkspace } from '../testing/workspaces.ts'

/** Runs the real `member.ts` entry point in its own process, as `npm run member` would. */

const SCRIPT = fileURLToPath(new URL('./member.ts', import.meta.url))

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function runMember(args: readonly string[]): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  const env = {
    DATABASE_URL: database.url,
    LOG_LEVEL: 'error',
    BETTER_AUTH_SECRET: testAuthConfig.secret,
    BETTER_AUTH_URL: testAuthConfig.url,
    GOOGLE_CLIENT_ID: testAuthConfig.googleClientId,
    GOOGLE_CLIENT_SECRET: testAuthConfig.googleClientSecret,
    AUTH_ALLOWED_DOMAINS: testAuthConfig.allowedDomains.join(','),
  }

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...FIXTURE_INSTANCE_NODE_ARGUMENTS, SCRIPT, ...args], { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

describe('npm run member', () => {
  it('gives an account a role, then changes nothing on a repeat', async () => {
    const email = uniqueEmail('cli-member')
    await database.db.insert(user).values({ id: randomUUID(), name: 'CLI', email })
    const target = await createTestWorkspace(database.db, 'cli')

    const first = await runMember([email, target.slug, 'owner'])
    expect(first.code).toBe(0)
    expect(first.stdout).toContain(`${email} is now owner in ${target.slug}.`)

    const second = await runMember([email, target.slug, 'owner'])
    expect(second.code).toBe(0)
    expect(second.stdout).toContain('Nothing changed.')
  })

  it('refuses a role that is not owner, editor or viewer', async () => {
    const result = await runMember([uniqueEmail('cli-role'), 'any-workspace', 'admin'])

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('ROLE is one of: owner, editor, viewer.')
  })
})
