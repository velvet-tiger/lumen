import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

import { z } from 'zod'

import type { LumenCommand } from '../command.ts'
import { journalPath } from './migrations.ts'

const USAGE = 'Usage: lumen db-generate-instance [--custom] [--name add_rota]'

const NO_SCHEMA =
  'db-generate-instance needs your Drizzle schema and a folder for its migrations. Set lumen.schema in package.json, for example "schema": "./src/server/db/schema.ts", and migrationsFolder in the instance.'

const NO_DRIZZLE_KIT = 'db-generate-instance needs drizzle-kit, which is not installed. Add it to your devDependencies: npm install --save-dev drizzle-kit'

const nameSchema = z.string().regex(/^\w[\w-]*$/u)

/**
 * The arguments to pass on to drizzle-kit, or null when one is not allowed.
 * `--custom` writes an empty migration for SQL a schema cannot hold, such as a
 * trigger, and `--name` names the file. The rest are this command's to set.
 */
function drizzleKitArguments(argv: readonly string[]): readonly string[] | null {
  const [first, ...rest] = argv

  if (first === undefined) {
    return []
  }

  const [value, others] = first === '--name' ? [rest[0], rest.slice(1)] : [/^--name=(.*)$/su.exec(first)?.[1], rest]
  const name = nameSchema.safeParse(value)
  const passed = first === '--custom' ? '--custom' : name.success ? `--name=${name.data}` : null
  const remaining = drizzleKitArguments(others)

  return passed === null || remaining === null ? null : [passed, ...remaining]
}

/** Writes the empty journal of a new migrations folder, as drizzle-kit would. Leaves a journal that is there alone. */
async function createJournal(folder: string): Promise<void> {
  const path = journalPath(folder)

  if (existsSync(path)) {
    return
  }

  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, `${JSON.stringify({ version: '7', dialect: 'postgresql', entries: [] }, null, 2)}\n`)
}

/** drizzle-kit's command file, or null when it is not installed. It is an optional peer dependency: nothing else needs it. */
function findDrizzleKit(): string | null {
  try {
    // Its `exports` leave out `bin.cjs`, so this finds the file beside the entry it does export.
    return join(dirname(createRequire(import.meta.url).resolve('drizzle-kit')), 'bin.cjs')
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'MODULE_NOT_FOUND') {
      return null
    }

    throw error
  }
}

/** Runs Node on `args` with this terminal, because drizzle-kit asks when a change may be a rename. */
function runNode(args: readonly string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit' })
    child.on('error', reject)
    // A signal leaves no code, and is not a success.
    child.on('close', (code) => resolve(code ?? 1))
  })
}

/**
 * The command behind `lumen db-generate-instance`. Generates SQL migrations
 * from the instance's own Drizzle schema into its migrations folder, which it
 * creates the first time. Reads the schema and not the database, so it needs no
 * DATABASE_URL.
 *
 * The instance's migrations are a sequence of their own, so one never takes a
 * number that a later core release uses.
 */
export const generateInstanceMigrationCommand: LumenCommand = async ({ instance: { migrationsFolder }, argv, schemaPath }) => {
  const passedOn = drizzleKitArguments(argv)

  if (passedOn === null) {
    process.stderr.write(`${USAGE}\n`)
    return 1
  }

  if (schemaPath === null || migrationsFolder === null) {
    process.stderr.write(`${NO_SCHEMA}\n`)
    return 1
  }

  const drizzleKit = findDrizzleKit()

  if (drizzleKit === null) {
    process.stderr.write(`${NO_DRIZZLE_KIT}\n`)
    return 1
  }

  // drizzle-kit exits 0 when it cannot load the schema. Loading it here first makes that a failure.
  await import(pathToFileURL(schemaPath).href)
  await createJournal(migrationsFolder)

  return runNode([
    drizzleKit,
    'generate',
    '--dialect=postgresql',
    '--casing=snake_case',
    `--schema=${schemaPath}`,
    // Relative, because drizzle-kit reads the folder's last snapshot from `./` plus this path.
    `--out=${relative(process.cwd(), migrationsFolder)}`,
    ...passedOn,
  ])
}
