import { spawn } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

/**
 * The `lumen` bin, run in its own process in an app's folder as a person would.
 * The environment is spelled out, so only the app's own `.env` files are read.
 */

const BIN = fileURLToPath(new URL('../bin/lumen.js', import.meta.url))
const FIXTURE = new URL('./testing/fixtureInstance/instance.ts', import.meta.url).href
const COMMANDS = 'Commands: migrate, seed, invite, admin, bootstrap, member, revoke, reinstate, db-generate-instance.\n'

interface RunResult {
  readonly code: number | null
  readonly stdout: string
  readonly stderr: string
}

let app: string

beforeEach(async () => {
  // The real path, because the messages name it and macOS links its temporary folder.
  app = await realpath(await mkdtemp(join(tmpdir(), 'lumen-cli-')))
})

afterEach(async () => {
  await rm(app, { recursive: true, force: true })
})

function lumen(argv: readonly string[], env: Readonly<Record<string, string>> = {}): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--conditions=lumen-source', BIN, ...argv], { cwd: app, env })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString()))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
    child.on('error', reject)
    child.on('close', (code) => resolve({ code, stdout, stderr }))
  })
}

/** Writes the app's package.json and its instance module, which core's fixture fills. */
async function writeApp(config: unknown, instanceModule = `export { fixtureInstance as instance } from ${JSON.stringify(FIXTURE)}`): Promise<void> {
  await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'acme', type: 'module', lumen: config }))
  await writeFile(join(app, 'instance.ts'), instanceModule)
}

describe('the lumen bin', () => {
  it.each([
    [['sede'], 'Unknown command "sede".'],
    [[], 'No command given.'],
  ])('exits 1 and lists the commands for %j', async (argv, message) => {
    await writeApp({ instance: './instance.ts' })

    expect(await lumen(argv)).toEqual({ code: 1, stdout: '', stderr: `${message} ${COMMANDS}` })
  })

  it('exits 1 in one line that names the key and the file when the app has no config', async () => {
    await writeFile(join(app, 'package.json'), '{}')
    const result = await lumen(['migrate'])

    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain(`The Lumen config in ${join(app, 'package.json')} is invalid: lumen is not set.`)
    expect(result.stderr.trimEnd().split('\n')).toHaveLength(1)
  })

  it('exits 1 when the module does not export instance', async () => {
    await writeApp({ instance: './instance.ts' }, 'export const other = 1')

    expect(await lumen(['migrate'])).toEqual({
      code: 1,
      stdout: '',
      stderr: `${join(app, 'instance.ts')}, which lumen.instance in package.json names, does not export \`instance\`.\n`,
    })
  })

  it('checks the instance before any command, as every caller does', async () => {
    await writeApp({ instance: './instance.ts' }, 'export const instance = {}')
    const result = await lumen(['invite'])

    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain("The instance's settings")
  })

  it('reads .env.local before .env, and lets the environment beat both', async () => {
    const names = ['ONLY_ENV', 'BOTH_FILES', 'EVERYWHERE']
    const report = `process.stdout.write(${JSON.stringify(names)}.map((name) => process.env[name]).join(' '))`
    await writeApp({ instance: './instance.ts' }, `${report}; export { fixtureInstance as instance } from ${JSON.stringify(FIXTURE)}`)
    await writeFile(join(app, '.env'), 'ONLY_ENV=env\nBOTH_FILES=env\nEVERYWHERE=env\n')
    await writeFile(join(app, '.env.local'), 'BOTH_FILES=local\nEVERYWHERE=local\n')

    expect((await lumen(['invite'], { EVERYWHERE: 'shell' })).stdout).toBe('env local shell')
  })

  it('gives a command the settings in the .env files', async () => {
    await writeApp({ instance: './instance.ts' })
    await writeFile(join(app, '.env'), 'DATABASE_URL=not-a-url\nLOG_LEVEL=error\n')

    const result = await lumen(['migrate'])

    expect(result.code).toBe(1)
    expect(result.stderr).toBe(
      'Invalid environment. Set each variable named below, in the environment or in the .env file of the app that runs Lumen.\n  DATABASE_URL: must be a postgres:// URL\n',
    )
  })
})

describe('lumen db-generate-instance', () => {
  it('exits 1 and names the key when the config has no schema', async () => {
    await writeApp({ instance: './instance.ts' })
    const result = await lumen(['db-generate-instance'])

    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain('Set lumen.schema in package.json')
  })

  // drizzle-kit itself exits 0 here.
  it('fails when the schema cannot be loaded', async () => {
    await writeApp({ instance: './instance.ts', schema: './schema.ts' })
    await writeFile(join(app, 'schema.ts'), "throw new Error('a broken schema')")
    const result = await lumen(['db-generate-instance'])

    expect(result).toMatchObject({ code: 1, stdout: '' })
    expect(result.stderr).toContain('a broken schema')
  })
})
