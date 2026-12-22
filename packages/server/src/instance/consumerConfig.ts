import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

import { z } from 'zod'

/** The `lumen` key in the package.json of the app that uses Lumen. */
export type ConsumerConfig = {
  /** The app's folder, which holds its package.json and its `.env` files. */
  readonly folder: string
  /** The absolute path of the module that exports `instance`. */
  readonly instancePath: string
  /** The absolute path of the instance's Drizzle schema, or null. Only `db-generate-instance` needs it. */
  readonly schemaPath: string | null
}

/** A `lumen` key a person has to fix. The message names the file and the key. */
export class ConsumerConfigError extends Error {
  override readonly name = 'ConsumerConfigError'
}

/** Its own copy of `schemaRules.ts`'s rule: that file loads core's tables, and this runs before the `.env` files are read. */
const notSet = (issue: { readonly code?: string; readonly input: unknown }): string | undefined => {
  if (issue.code !== 'invalid_type') {
    return undefined
  }

  return issue.input === undefined ? 'is not set' : 'has the wrong type'
}

const EXAMPLE = '"lumen": { "instance": "./src/server/instance.ts" }'

const modulePath = z.string({ error: notSet }).trim().min(1, 'is empty')

const manifestSchema = z.looseObject(
  {
    lumen: z.strictObject({ instance: modulePath, schema: modulePath.optional() }, { error: notSet }),
  },
  { error: () => 'is not a JSON object' },
)

/** The nearest package.json at or above `start`, as npm finds one. Null when there is none. */
export function findManifest(start: string): string | null {
  const path = join(start, 'package.json')

  if (existsSync(path)) {
    return path
  }

  const parent = dirname(start)

  return parent === start ? null : findManifest(parent)
}

function parseJson(path: string, text: string): unknown {
  try {
    return JSON.parse(text)
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      throw new ConsumerConfigError(`${path} is not JSON.`, { cause: error })
    }

    throw error
  }
}

/** Checks the text of the package.json at `path`. Pure: it does not look for the files the config names. */
export function parseConsumerConfig(path: string, text: string): ConsumerConfig {
  const parsed = manifestSchema.safeParse(parseJson(path, text))

  if (!parsed.success) {
    const problems = parsed.error.issues.map((issue) => [issue.path.join('.'), issue.message].filter((part) => part !== '').join(' '))

    throw new ConsumerConfigError(`The Lumen config in ${path} is invalid: ${problems.join('; ')}. It looks like this: ${EXAMPLE}.`)
  }

  const folder = dirname(path)
  const { instance, schema } = parsed.data.lumen

  return { folder, instancePath: resolve(folder, instance), schemaPath: schema === undefined ? null : resolve(folder, schema) }
}

/** Throws when a file the config names is missing. */
function requireFile(manifest: string, key: string, path: string): void {
  if (!existsSync(path)) {
    throw new ConsumerConfigError(`lumen.${key} in ${manifest} names a file that does not exist: ${path}.`)
  }
}

/** Reads the config of the app that `start` is in. Throws `ConsumerConfigError` when a person has to fix it. */
export function readConsumerConfig(start: string): ConsumerConfig {
  const manifest = findManifest(start)

  if (manifest === null) {
    throw new ConsumerConfigError(`No package.json in ${start} or above it. Run lumen in the folder of the app that uses Lumen.`)
  }

  const config = parseConsumerConfig(manifest, readFileSync(manifest, 'utf8'))
  requireFile(manifest, 'instance', config.instancePath)

  if (config.schemaPath !== null) {
    requireFile(manifest, 'schema', config.schemaPath)
  }

  return config
}
