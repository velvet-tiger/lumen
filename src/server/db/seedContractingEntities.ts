import { randomUUID } from 'node:crypto'

import { serverInstance } from '../../instance/server/settings.ts'
import type { StarterContractingEntity } from '../../instance/server/settings.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from './auditWrites.ts'
import type { Database } from './connection.ts'
import { classifyContractingEntityConstraint } from './contractingEntityConstraints.ts'
import { insertContractingEntityUnlessKeyTaken } from './contractingEntityWrites.ts'

/**
 * The starter contracting entities, for `make seed` (ADR-0025). They are
 * declared in `src/instance/server/settings.ts`.
 *
 * A starter is matched by key. One that exists, archived or not, is left
 * exactly as it is, even when a platform admin renamed it, and records
 * nothing. A starter whose name another entry already has is not created;
 * the outcome says so.
 */

export interface ContractingEntitySeedOutcome {
  /** The keys this run created. Empty when all were there. */
  readonly created: readonly string[]
  /** Starters not created because another entry has their name, ignoring case. */
  readonly nameTaken: readonly string[]
}

/** Creates any starter missing by key. Safe to repeat. Each new entry commits with its audit entry, actor operator, surface cli. */
export async function seedContractingEntities(
  db: Database,
  starters: readonly StarterContractingEntity[] = serverInstance.starterContractingEntities,
): Promise<ContractingEntitySeedOutcome> {
  const created: string[] = []
  const nameTaken: string[] = []

  for (const starter of starters) {
    const outcome = await seedOne(db, starter)

    if (outcome === 'created') {
      created.push(starter.key)
    } else if (outcome === 'name_taken') {
      nameTaken.push(starter.key)
    }
  }

  return { created, nameTaken }
}

async function seedOne(db: Database, starter: StarterContractingEntity): Promise<'created' | 'exists' | 'name_taken'> {
  try {
    return await db.transaction(async (tx) => {
      const now = new Date()
      const row = await insertContractingEntityUnlessKeyTaken(tx, { id: randomUUID(), key: starter.key, name: starter.name, createdAt: now, updatedAt: now })

      if (row === null) {
        return 'exists'
      }

      await recordAuditEntry(drizzleAuditWriter(tx), {
        action: 'contracting_entity.created',
        actor: { kind: 'operator' },
        surface: 'cli',
        workspaceId: null,
        targetId: row.id,
        details: { key: row.key },
      })
      return 'created'
    })
  } catch (error: unknown) {
    if (classifyContractingEntityConstraint(error) !== 'contracting_entity_name_taken') {
      throw error
    }

    return 'name_taken'
  }
}

/** What happened, for the person running the command. */
export function describeContractingEntitySeedOutcome(outcome: ContractingEntitySeedOutcome): string {
  const lines = [
    outcome.created.length === 0
      ? 'Every starter contracting entity exists. Nothing changed.'
      : `Created ${outcome.created.length} starter contracting entities: ${outcome.created.join(', ')}.`,
  ]

  if (outcome.nameTaken.length > 0) {
    lines.push(`Not created, because another contracting entity has the same name: ${outcome.nameTaken.join(', ')}. Rename one in /admin, then run make seed again.`)
  }

  return lines.join('\n')
}
