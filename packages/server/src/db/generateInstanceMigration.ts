import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join, relative } from 'node:path'
import { pathToFileURL } from 'node:url'

import type { LumenCommand } from '../command.ts'

const NO_SCHEMA =
  'db-generate-instance needs the path of your Drizzle schema. Set lumen.schema in package.json, for example "schema": "./src/server/db/schema.ts".'

const NO_DRIZZLE_KIT = 'db-generate-instance needs drizzle-kit, which is not installed. Add it to your devDependencies: npm install --save-dev drizzle-kit'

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
 * from the instance's own Drizzle schema into its migrations folder. Reads the
 * schema and not the database, so it needs no DATABASE_URL.
 *
 * The instance's migrations are a sequence of their own, so one never takes a
 * number that a later core release uses.
 */
export const generateInstanceMigrationCommand: LumenCommand = async ({ instance, schemaPath }) => {
  if (schemaPath === null) {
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

  return runNode([
    drizzleKit,
    'generate',
    '--dialect=postgresql',
    '--casing=snake_case',
    `--schema=${schemaPath}`,
    // Relative, because drizzle-kit reads the folder's last snapshot from `./` plus this path.
    `--out=${relative(process.cwd(), instance.migrationsFolder)}`,
  ])
}
