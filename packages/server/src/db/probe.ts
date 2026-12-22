import { sql } from 'drizzle-orm'

import type { DatabaseProbe } from '../services/health.ts'
import type { Database } from './connection.ts'

/** A health probe that runs `select 1` on the given database. */
export function createDatabaseProbe(db: Database): DatabaseProbe {
  return {
    ping: async () => {
      await db.execute(sql`select 1`)
    },
  }
}
