import { and, eq, isNotNull, isNull, ne } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import type { ContractingEntityRow } from './contractingEntityReads.ts'
import { contractingEntity } from './schema/index.ts'

/**
 * Writes to the `contracting_entity` table (ADR-0025). Pass the transaction
 * that also writes the audit entry, so both commit or neither does. There is
 * no delete: records keep naming an entry, so it is archived instead.
 */

export type NewContractingEntityRow = typeof contractingEntity.$inferInsert

/** Inserts an entry and gives back the row stored. A key or name clash throws (`db/contractingEntityConstraints.ts`). */
export async function insertContractingEntity(tx: DatabaseExecutor, values: NewContractingEntityRow): Promise<ContractingEntityRow> {
  const [row] = await tx.insert(contractingEntity).values(values).returning()

  if (row === undefined) {
    throw new Error(`Inserting contracting entity ${values.key} returned no row`)
  }

  return row
}

/**
 * Inserts the entry unless one with its key exists, and gives back the row
 * stored, or null when the key was taken. For `lumen seed`, which never
 * renames an existing entry. A name clash still throws.
 */
export async function insertContractingEntityUnlessKeyTaken(tx: DatabaseExecutor, values: NewContractingEntityRow): Promise<ContractingEntityRow | null> {
  const [row] = await tx.insert(contractingEntity).values(values).onConflictDoNothing({ target: contractingEntity.key }).returning()

  return row ?? null
}

/** Locks the entry for update until the transaction ends, and gives it back. Null when there is none. */
export async function lockContractingEntityForUpdate(tx: DatabaseExecutor, id: string): Promise<ContractingEntityRow | null> {
  const [row] = await tx.select().from(contractingEntity).where(eq(contractingEntity.id, id)).for('update')

  return row ?? null
}

/** Renames the entry when its name differs, and gives back the new row. Null when nothing changed. A name clash throws. */
export async function renameContractingEntity(tx: DatabaseExecutor, id: string, name: string, now: Date): Promise<ContractingEntityRow | null> {
  const [row] = await tx
    .update(contractingEntity)
    .set({ name, updatedAt: now })
    .where(and(eq(contractingEntity.id, id), ne(contractingEntity.name, name)))
    .returning()

  return row ?? null
}

/**
 * Archives the entry (`archivedAt` set) or restores it (null), when it is in
 * the other state, and gives back the new row. Null when nothing changed.
 */
export async function setContractingEntityArchived(tx: DatabaseExecutor, id: string, archivedAt: Date | null, now: Date): Promise<ContractingEntityRow | null> {
  const [row] = await tx
    .update(contractingEntity)
    .set({ archivedAt, updatedAt: now })
    .where(and(eq(contractingEntity.id, id), archivedAt === null ? isNotNull(contractingEntity.archivedAt) : isNull(contractingEntity.archivedAt)))
    .returning()

  return row ?? null
}
