import { drizzle } from 'drizzle-orm/postgres-js'
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import * as schema from './schema/index.ts'

export type Database = PostgresJsDatabase<typeof schema>

/** The transaction `db.transaction` hands its callback. */
export type DatabaseTransaction = Parameters<Parameters<Database['transaction']>[0]>[0]

/**
 * Either the database or one transaction on it. Write functions take this,
 * so a caller can put a change and its audit entry in one transaction.
 */
export type DatabaseExecutor = Database | DatabaseTransaction

/** An open database connection pool and the Drizzle client over it. */
export interface DatabaseConnection {
  readonly db: Database
  readonly close: () => Promise<void>
}

export interface ConnectOptions {
  /** Seconds to wait for a connection before a query fails. */
  readonly connectTimeoutSeconds?: number
}

/**
 * Opens a connection pool. postgres.js connects lazily, so this does not touch
 * the network; the first query does.
 */
export function connectDatabase(url: string, options: ConnectOptions = {}): DatabaseConnection {
  const client = postgres(url, {
    connect_timeout: options.connectTimeoutSeconds ?? 10,
    // Postgres reports NOTICE messages, for example "schema already exists",
    // on every idempotent migration. They are not problems, so drop them.
    onnotice: () => undefined,
  })

  return {
    db: drizzle(client, { schema, casing: 'snake_case' }),
    close: () => client.end({ timeout: 5 }),
  }
}
