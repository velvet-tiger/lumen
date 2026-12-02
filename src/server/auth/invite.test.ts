import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_INSTANCE_NODE_ARGUMENTS } from '../testing/fixtureInstance/nodeArguments.ts'
import { findInvitation } from './invitations.ts'

/**
 * Runs the real `invite.ts` entry point as `npm run invite` would, in its own
 * process, against the test database. The environment is spelled out, so no
 * `.env` file is read.
 */

const SCRIPT = fileURLToPath(new URL('./invite.ts', import.meta.url))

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

function runInvite(args: readonly string[], environment: Readonly<Record<string, string>>): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [...FIXTURE_INSTANCE_NODE_ARGUMENTS, SCRIPT, ...args], { env: environment })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

function environment(overrides: Readonly<Record<string, string>> = {}): Readonly<Record<string, string>> {
  return { DATABASE_URL: database.url, LOG_LEVEL: 'error', AUTH_ALLOWED_DOMAINS: 'example.com', ...overrides }
}

describe('npm run invite', () => {
  it('invites an address and exits 0', async () => {
    const email = uniqueEmail('cli')

    const result = await runInvite([email], environment())

    expect(result).toMatchObject({ code: 0, stderr: '' })
    expect(result.stdout).toContain(`Invited ${email}`)
    expect(await findInvitation(database.db, email)).not.toBeNull()
  })

  it('exits 0 and says so when the address is already invited', async () => {
    const email = uniqueEmail('cli-repeat')
    await runInvite([email], environment())

    const result = await runInvite([email], environment())

    expect(result.code).toBe(0)
    expect(result.stdout).toContain('already invited')
  })

  it('exits 1 for an address outside the allowed domains', async () => {
    const result = await runInvite([uniqueEmail('cli-outside', 'example.org')], environment())

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('not in an allowed domain')
  })

  it.each([
    ['no address', []],
    ['two addresses', ['a@example.com', 'b@example.com']],
  ])('prints the usage and exits 1 given %s', async (_case, args) => {
    const result = await runInvite(args, environment())

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('Usage: npm run invite -- person@example.com')
  })

  it('exits 1 and names AUTH_ALLOWED_DOMAINS when it is not set', async () => {
    const { AUTH_ALLOWED_DOMAINS: _unset, ...withoutDomains } = environment()

    const result = await runInvite([uniqueEmail('cli-no-config')], withoutDomains)

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('AUTH_ALLOWED_DOMAINS: is not set')
  })
})
