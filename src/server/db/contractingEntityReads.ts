import { asc, eq, inArray, isNull, sql } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { contractingEntity } from './schema/index.ts'

/**
 * Reads of the `contracting_entity` table (ADR-0025). The list is
 * organisation-wide, so these take no workspace scope: every caller reads
 * the same list.
 */

export type ContractingEntityRow = typeof contractingEntity.$inferSelect

/** Every entry by name, ignoring case. Archived ones only with `includeArchived`. */
export async function listContractingEntities(db: DatabaseExecutor, includeArchived: boolean): Promise<readonly ContractingEntityRow[]> {
  return db
    .select()
    .from(contractingEntity)
    .where(includeArchived ? undefined : isNull(contractingEntity.archivedAt))
    .orderBy(asc(sql`lower(${contractingEntity.name})`), asc(contractingEntity.key))
}

/** The entry with this id, or null. The id must be a UUID: the column's type refuses anything else. */
export async function findContractingEntity(db: DatabaseExecutor, id: string): Promise<ContractingEntityRow | null> {
  const [row] = await db.select().from(contractingEntity).where(eq(contractingEntity.id, id))

  return row ?? null
}

/** The entries with these keys, archived ones included. A key with no entry is left out. */
export async function findContractingEntitiesByKey(db: DatabaseExecutor, keys: readonly string[]): Promise<readonly ContractingEntityRow[]> {
  if (keys.length === 0) {
    return []
  }

  return db.select().from(contractingEntity).where(inArray(contractingEntity.key, [...keys]))
}
