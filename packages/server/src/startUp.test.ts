import { spawn } from 'node:child_process'
import { createServer } from 'node:net'
import type { AddressInfo, Server } from 'node:net'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { testAuthConfig } from './testing/auth.ts'
import { TEST_SECRET_ENCRYPTION_KEY } from './testing/kelpie.ts'

/**
 * How the public entry functions start, each in its own process as a
 * consumer's entry file runs them. `DATABASE_URL` names a listener that counts
 * connections, so "before touching the database" is observed, not assumed.
 */

const INDEX = new URL('./index.ts', import.meta.url).href
const FIXTURE = new URL('./testing/fixtureInstance/instance.ts', import.meta.url).href

let listener: Server
let connections = 0

beforeAll(async () => {
  listener = createServer((socket) => {
    connections += 1
    socket.on('error', () => undefined)
    socket.destroy()
  })
  await new Promise<void>((resolve) => listener.listen(0, '127.0.0.1', resolve))
})

afterAll(async () => {
  await new Promise<void>((resolve, reject) => listener.close((error) => (error ? reject(error) : resolve())))
})

beforeEach(() => {
  connections = 0
})

function listenerPort(): number {
  const address: AddressInfo | string | null = listener.address()

  if (address === null || typeof address === 'string') {
    throw new Error('The listener has no port.')
  }

  return address.port
}

interface RunResult {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

/** Runs `body` with core's public exports as `lumen` and the fixture instance as `instance`. Every setting is valid but those in `settings`. */
function run(body: string, settings: Readonly<Record<string, string | undefined>> = {}): Promise<RunResult> {
  const program = `const lumen = await import(${JSON.stringify(INDEX)}); const { fixtureInstance: instance, fixtureInstanceWithoutKelpie: withoutKelpie } = await import(${JSON.stringify(FIXTURE)}); ${body}`
  const env = {
    DATABASE_URL: `postgres://nobody:nothing@127.0.0.1:${listenerPort()}/none`,
    LOG_LEVEL: 'error',
    PORT: '65000',
    BETTER_AUTH_SECRET: testAuthConfig.secret,
    BETTER_AUTH_URL: testAuthConfig.url,
    GOOGLE_CLIENT_ID: testAuthConfig.googleClientId,
    GOOGLE_CLIENT_SECRET: testAuthConfig.googleClientSecret,
    AUTH_ALLOWED_DOMAINS: testAuthConfig.allowedDomains.join(','),
    SECRET_ENCRYPTION_KEY: TEST_SECRET_ENCRYPTION_KEY.toString('base64'),
    S3_ENDPOINT: 'http://127.0.0.1:9',
    S3_REGION: 'us-east-1',
    S3_BUCKET: 'none',
    S3_ACCESS_KEY_ID: 'none',
    S3_SECRET_ACCESS_KEY: 'none',
    S3_FORCE_PATH_STYLE: 'true',
    ...settings,
  }

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', program], { env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

const BAD_INSTANCE = `const bad = {
  ...instance,
  settings: { ...instance.settings, seedWorkspaces: [] },
  recordTypes: instance.recordTypes.map((type) => (type.name === 'vendor' ? { ...type, statuses: [] } : type)),
  sections: { ...instance.sections, landingSection: 'nowhere' },
};`

const ENTRY_FUNCTIONS = [
  ['startLumenServer', "await lumen.startLumenServer({ instance: bad, webDirectory: '/nowhere' })", "await lumen.startLumenServer({ instance, webDirectory: '/nowhere' })"],
  ['startLumenWorker', 'await lumen.startLumenWorker({ instance: bad })', 'await lumen.startLumenWorker({ instance })'],
  ['runLumenCommand', "await lumen.runLumenCommand({ instance: bad, argv: ['seed'] })", "await lumen.runLumenCommand({ instance, argv: ['seed'] })"],
] as const

describe('the entry functions', () => {
  it.each(ENTRY_FUNCTIONS)('%s refuses a bad instance in one line that names each bad field, before it opens the database', async (_name, start) => {
    const result = await run(`${BAD_INSTANCE} ${start}`)

    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr.trimEnd().split('\n')).toHaveLength(1)
    expect(result.stderr).toContain('seedWorkspaces is empty')
    expect(result.stderr).toContain('Record type "vendor": the statuses must be at least one')
    expect(result.stderr).toContain('landingSection must be the slug of one of the sections')
    expect(connections).toBe(0)
  })

  // Without this, the test above would pass if the listener could never see a connection.
  it.each(ENTRY_FUNCTIONS)('%s opens the database once the instance is good', async (_name, _bad, start) => {
    expect((await run(start)).code).toBe(1)
    expect(connections).toBeGreaterThan(0)
  })

  it('startLumenServer refuses a relative webDirectory before it opens the database', async () => {
    expect(await run("await lumen.startLumenServer({ instance, webDirectory: 'dist/web' })")).toEqual({
      code: 1,
      stdout: '',
      stderr: 'webDirectory is invalid: it must be an absolute path.\n',
    })
    expect(connections).toBe(0)
  })

  it('refuses a bad instance for a command that would only print its usage', async () => {
    expect((await run(`${BAD_INSTANCE} await lumen.runLumenCommand({ instance: bad, argv: ['invite'] })`)).stderr).toContain('seedWorkspaces is empty')
  })

  it('starts nothing when core is only imported', async () => {
    expect(await run('')).toEqual({ code: 0, stdout: '', stderr: '' })
    expect(connections).toBe(0)
  })
})

describe('SECRET_ENCRYPTION_KEY', () => {
  const STARTS = [
    ['startLumenServer', (instance: string) => `await lumen.startLumenServer({ instance: ${instance}, webDirectory: '/nowhere' })`],
    ['startLumenWorker', (instance: string) => `await lumen.startLumenWorker({ instance: ${instance} })`],
  ] as const

  it.each(STARTS)('is not needed by %s when the instance has no Kelpie', async (_name, start) => {
    const result = await run(start('withoutKelpie'), { SECRET_ENCRYPTION_KEY: undefined })

    expect(result.stderr).not.toContain('SECRET_ENCRYPTION_KEY')
    // It got past the settings: the next thing it does is open the database, and it refuses to start without one.
    expect(result.code).toBe(1)
    expect(connections).toBeGreaterThan(0)
  })

  it.each(STARTS)('is still needed by %s when the instance has Kelpie', async (_name, start) => {
    const result = await run(start('instance'), { SECRET_ENCRYPTION_KEY: undefined })

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('SECRET_ENCRYPTION_KEY: is not set')
    expect(connections).toBe(0)
  })

  it.each(STARTS)('is still checked by %s when it is set without Kelpie', async (_name, start) => {
    expect((await run(start('withoutKelpie'), { SECRET_ENCRYPTION_KEY: 'short' })).stderr).toContain('SECRET_ENCRYPTION_KEY: must be 32 random bytes')
    expect(connections).toBe(0)
  })
})

describe('runLumenCommand', () => {
  it.each([
    ["['sede']", 'Unknown command "sede".'],
    ['[]', 'No command given.'],
  ])('exits 1 and lists the commands for %s', async (argv, message) => {
    const result = await run(`await lumen.runLumenCommand({ instance, argv: ${argv} })`)

    expect(result).toEqual({ code: 1, stdout: '', stderr: `${message} Commands: migrate, seed, invite, admin, bootstrap, member, revoke, reinstate, db-generate-instance.\n` })
    expect(connections).toBe(0)
  })

  it('prints a command’s usage and exits 1 when its arguments are wrong', async () => {
    const result = await run("await lumen.runLumenCommand({ instance, argv: ['invite'] })")

    expect(result.code).toBe(1)
    expect(result.stderr).toBe('Usage: lumen invite person@example.com\n')
  })
})
