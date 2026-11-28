import { z } from 'zod'

/**
 * The one place Lumen reads its environment.
 *
 * Each entry point parses what it needs at boot and fails before doing any
 * work if a value is missing or malformed. Nothing else in `src/server` reads
 * `process.env`; it receives a parsed config as an argument instead.
 */

export type EnvironmentSource = Readonly<Record<string, string | undefined>>

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

/** A configuration problem, reported at boot as a message rather than a stack. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

const postgresUrl = z.url({
  protocol: /^postgres(ql)?$/u,
  error: (issue) => (issue.input === undefined ? 'is not set' : 'must be a postgres:// URL'),
})

const databaseSchema = z.object({
  DATABASE_URL: postgresUrl,
  LOG_LEVEL: z.enum(LOG_LEVELS),
})

const serverSchema = databaseSchema.extend({
  PORT: z.coerce.number().int().min(1).max(65535),
})

const testSchema = z.object({
  TEST_DATABASE_URL: postgresUrl,
  // Set by Vitest in each worker. Absent outside a test run.
  VITEST_POOL_ID: z.string().regex(/^[0-9]+$/u).optional(),
})

export interface DatabaseConfig {
  readonly databaseUrl: string
  readonly logLevel: LogLevel
}

export interface ServerConfig extends DatabaseConfig {
  readonly port: number
}

export interface TestConfig {
  readonly testDatabaseUrl: string
  readonly vitestPoolId: string | null
}

function parse<Schema extends z.ZodType>(schema: Schema, source: EnvironmentSource): z.infer<Schema> {
  const result = schema.safeParse(source)

  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    throw new ConfigError(
      `Invalid environment. Copy .env.example to .env, or run \`make setup\`.\n  ${problems.join('\n  ')}`,
    )
  }

  return result.data
}

/** Config for anything that only talks to the database: migrations and the worker. */
export function parseDatabaseConfig(source: EnvironmentSource): DatabaseConfig {
  const parsed = parse(databaseSchema, source)

  return { databaseUrl: parsed.DATABASE_URL, logLevel: parsed.LOG_LEVEL }
}

/** Config for the web service. */
export function parseServerConfig(source: EnvironmentSource): ServerConfig {
  const parsed = parse(serverSchema, source)

  return { databaseUrl: parsed.DATABASE_URL, logLevel: parsed.LOG_LEVEL, port: parsed.PORT }
}

/** Config for the test suite. Tests fail, not skip, without a test database. */
export function parseTestConfig(source: EnvironmentSource): TestConfig {
  const parsed = parse(testSchema, source)

  return { testDatabaseUrl: parsed.TEST_DATABASE_URL, vitestPoolId: parsed.VITEST_POOL_ID ?? null }
}
