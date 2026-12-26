import { spawn } from 'node:child_process'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import type { AddressInfo, Server } from 'node:net'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { SIGN_IN_LIMITS } from './auth/createAuth.ts'
import { createSecretCipher } from './crypto/secretCipher.ts'
import { runMigrations } from './db/migrations.ts'
import { kelpieConnection } from './db/schema/index.ts'
import { testAuthConfig } from './testing/auth.ts'
import { TEST_SECRET_ENCRYPTION_KEY } from './testing/kelpie.ts'
import { silentLogger } from './testing/logger.ts'
import { createRecordTeam } from './testing/records.ts'
import { createScratchDatabase } from './testing/scratchDatabase.ts'
import type { ScratchDatabase } from './testing/scratchDatabase.ts'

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

/** Starts `body` in its own process, with core's public exports as `lumen` and the fixture instance as `instance`. Every setting is valid but those in `settings`. */
function start(body: string, settings: Readonly<Record<string, string | undefined>>): ChildProcessWithoutNullStreams {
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

  return spawn(process.execPath, ['--input-type=module', '--eval', program], { env })
}

/** Runs `body` as `start` does, until its process ends. */
function run(body: string, settings: Readonly<Record<string, string | undefined>> = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = start(body, settings)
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

describe('the client IP settings', () => {
  const START = "await lumen.startLumenServer({ instance, webDirectory: '/nowhere' })"
  const HTTPS = { BETTER_AUTH_URL: 'https://lumen.example.com', LOG_LEVEL: 'warn' }

  it('startLumenServer warns, and goes on, when the address is https and no setting describes the proxy', async () => {
    const result = await run(START, HTTPS)

    expect(result.stdout).toContain('neither TRUSTED_PROXIES nor CLIENT_IP_HEADER is set')
    expect(connections).toBeGreaterThan(0)
  })

  it('startLumenServer does not warn once a setting describes it', async () => {
    expect((await run(START, { ...HTTPS, TRUSTED_PROXIES: '192.0.2.1' })).stdout).not.toContain('TRUSTED_PROXIES')
    // It got past the settings, so the silence is not a refusal.
    expect(connections).toBeGreaterThan(0)
  })

  it('startLumenServer refuses a malformed one before it opens the database', async () => {
    const result = await run(START, { TRUSTED_PROXIES: 'proxy.internal' })

    expect(result.code).toBe(1)
    expect(result.stderr).toContain('TRUSTED_PROXIES')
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

describe('on a migrated database', () => {
  let scratch: ScratchDatabase

  beforeAll(async () => {
    scratch = await createScratchDatabase('start_up')
    await runMigrations(scratch.url, null, silentLogger)
  })

  afterAll(async () => {
    await scratch.drop()
  })

  /** Runs `body` until its log says `ready`, gives `check` that log so far, then stops the process as a host does. Gives back the exit code. */
  async function whileRunning(body: string, ready: string, check: (log: readonly string[]) => Promise<void>, settings: Readonly<Record<string, string | undefined>> = {}): Promise<unknown> {
    const child = start(body, { DATABASE_URL: scratch.url, LOG_LEVEL: 'info', ...settings })
    const ended = once(child, 'close')
    let output = ''

    try {
      await new Promise<void>((resolve, reject) => {
        const read = (chunk: Buffer): void => {
          output += chunk.toString()

          if (output.includes(ready)) {
            resolve()
          }
        }
        child.stdout.on('data', read)
        child.stderr.on('data', read)
        child.on('error', reject)
        child.on('close', (code) => reject(new Error(`It ended with ${code} before it was ready: ${output}`)))
      })
      await check(output.split('\n'))
    } finally {
      child.kill('SIGTERM')
      // Past this it is stuck, and must not outlive the test.
      const stuck = setTimeout(() => child.kill('SIGKILL'), 10_000)
      await ended
      clearTimeout(stuck)
    }

    return child.exitCode
  }

  async function freePort(): Promise<string> {
    const held = createServer()
    await new Promise<void>((resolve) => held.listen(0, '127.0.0.1', resolve))
    const address = held.address()
    await new Promise((resolve) => held.close(resolve))

    if (address === null || typeof address === 'string') {
      throw new Error('No free port.')
    }

    return String(address.port)
  }

  it('startLumenServer limits each client behind the proxy TRUSTED_PROXIES names on its own', async () => {
    const port = await freePort()
    const startSignIn = async (client: string): Promise<number> => {
      const response = await fetch(`http://127.0.0.1:${port}/v1/auth/sign-in/social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: testAuthConfig.url, 'x-forwarded-for': `203.0.113.200, ${client}` },
        body: JSON.stringify({ provider: 'google', callbackURL: '/' }),
      })
      await response.text()

      return response.status
    }

    await whileRunning(
      "await lumen.startLumenServer({ instance, webDirectory: '/nowhere' })",
      '"listening"',
      async () => {
        for (let attempt = 0; attempt < SIGN_IN_LIMITS.perClient.sign_in; attempt += 1) {
          expect(await startSignIn('198.51.100.1')).toBe(200)
        }

        expect(await startSignIn('198.51.100.1')).toBe(429)
        expect(await startSignIn('198.51.100.2')).toBe(200)
      },
      { PORT: port, TRUSTED_PROXIES: '127.0.0.1' },
    )
  })

  it.each([
    ['with Kelpie', 'instance', 6],
    ['without Kelpie', 'withoutKelpie', 4],
  ])('the worker starts %s and registers its jobs', async (_case, instance, jobs) => {
    const code = await whileRunning(`await lumen.startLumenWorker({ instance: ${instance} })`, 'worker started', async (log) => {
      expect(JSON.parse(log.find((line) => line.includes('worker started')) ?? '')).toMatchObject({ jobs })
    })

    expect(code).toBe(0)
  })

  it.each([
    ['with Kelpie', 'instance', 401],
    ['without Kelpie', 'withoutKelpie', 404],
  ])('the web service starts %s and answers', async (_case, instance, kelpieStatus) => {
    const port = await freePort()
    const code = await whileRunning(`await lumen.startLumenServer({ instance: ${instance}, webDirectory: '/nowhere' })`, '"listening"', async (log) => {
      expect((await fetch(`http://127.0.0.1:${port}/healthz`)).status).toBe(200)
      expect((await fetch(`http://127.0.0.1:${port}/v1/workspaces/none/kelpie`)).status).toBe(kelpieStatus)
      expect(log.join('\n')).not.toContain('sealed workspace keys')
    }, { PORT: port })

    expect(code).toBe(0)
  })

  it('the web service without Kelpie says how many sealed Kelpie keys are still held, and names no workspace', async () => {
    const team = await createRecordTeam(scratch.db, 'keys-left')
    const sealedKey = createSecretCipher(TEST_SECRET_ENCRYPTION_KEY).seal('kp_live_left_behind_key_1', team.workspace.id)
    await scratch.db.insert(kelpieConnection).values({ workspaceId: team.workspace.id, baseUrl: 'https://au.kelpiecrm.com', sealedKey, keyLastFour: 'ey_1', status: 'working' })
    // A disconnected workspace keeps its row and no key, so it does not count.
    const cleared = await createRecordTeam(scratch.db, 'keys-cleared')
    await scratch.db.insert(kelpieConnection).values({ workspaceId: cleared.workspace.id, baseUrl: 'https://au.kelpiecrm.com', status: 'disconnected' })
    const said = async (instance: string) => {
      let warnings: readonly string[] = []
      await whileRunning(`await lumen.startLumenServer({ instance: ${instance}, webDirectory: '/nowhere' })`, '"listening"', async (log) => {
        warnings = log.filter((line) => line.includes('sealed workspace keys'))
      }, { PORT: await freePort() })

      return warnings
    }

    const warnings = await said('withoutKelpie')
    expect(warnings).toHaveLength(1)
    expect(JSON.parse(warnings[0] ?? '')).toMatchObject({ level: 'warn', connections: 1 })
    expect(warnings[0]).not.toContain(team.workspace.id)
    expect(warnings[0]).not.toContain(team.workspace.slug)
    expect(await said('instance')).toEqual([])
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
