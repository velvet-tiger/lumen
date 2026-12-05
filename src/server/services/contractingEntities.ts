import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { AuditActor } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { isPlatformAdmin, lockPlatformAdminForShare } from '../auth/platformAdmins.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { classifyContractingEntityConstraint } from '../db/contractingEntityConstraints.ts'
import { findContractingEntity, listContractingEntities } from '../db/contractingEntityReads.ts'
import type { ContractingEntityRow } from '../db/contractingEntityReads.ts'
import {
  insertContractingEntity,
  lockContractingEntityForUpdate,
  renameContractingEntity,
  setContractingEntityArchived,
} from '../db/contractingEntityWrites.ts'
import { CONTRACTING_ENTITY_KEY_MAX_CHARACTERS, CONTRACTING_ENTITY_KEY_PATTERN, CONTRACTING_ENTITY_NAME_MAX_CHARACTERS } from '../db/schema/index.ts'
import type { Logger } from '../logger.ts'
import { findTextProblem, visibleNameSchema } from '../records/textRules.ts'
import type { PlatformAdminCaller } from './platformAdmin.ts'

/**
 * The organisation's contracting entities (VEL-601, ADR-0025): the legal
 * entities a Vendor's contract or a policy Page names. Knows nothing about
 * HTTP: the REST routes, the MCP tool and the admin screens call it.
 *
 * Anyone who can call Lumen reads the list: a signed-in person, an API key or
 * an OAuth grant. It is organisation-wide, not workspace data, so no
 * membership is needed.
 *
 * Only a platform admin creates, renames, archives and restores an entry.
 * Anyone else gets `not_found`, the answer `/v1/admin` gives, so nobody
 * learns the admin surface is there. The admin row is locked for share in
 * the write's transaction, so a removal waits for the write.
 *
 * An entry's key never changes: record fields store it. A name is unique
 * ignoring case. An entry is archived, never deleted, so records keep
 * naming it. Creating a key that exists is refused, never a second row.
 *
 * Every write commits with its audit entry, which names the entry by id and
 * key. The log stream carries ids only.
 */

export type ContractingEntityRefusal =
  /** The caller is not a platform admin, or there is no such entry. */
  | 'not_found'
  /** The input has the wrong shape, such as an unknown option. */
  | 'invalid_request'
  | 'invalid_contracting_entity_key'
  | 'invalid_contracting_entity_name'
  /** Another entry has this key, archived ones included. */
  | 'contracting_entity_key_taken'
  /** Another entry has this name, ignoring case. */
  | 'contracting_entity_name_taken'
  | 'contracting_entity_already_archived'
  /** Restore needs an archived entry. */
  | 'contracting_entity_not_archived'

export type ContractingEntityOutcome<Value> =
  | { readonly kind: 'ok'; readonly value: Value }
  | { readonly kind: 'refused'; readonly refusal: ContractingEntityRefusal }

/** An entry as callers see it. */
export interface ContractingEntityView {
  readonly id: string
  readonly key: string
  readonly name: string
  readonly archived: boolean
  readonly createdAt: Date
  readonly updatedAt: Date
}

export interface ListContractingEntitiesInput {
  /** Archived entries too. Left out: current ones only. */
  readonly includeArchived?: boolean
}

export interface CreateContractingEntityInput {
  readonly key: string
  readonly name: string
}

export interface ContractingEntityServiceDependencies {
  readonly db: Database
  readonly logger: Logger
  readonly now: () => Date
}

export interface ContractingEntityService {
  /** By name, ignoring case. */
  readonly list: (caller: Caller, input: ListContractingEntitiesInput) => Promise<ContractingEntityOutcome<readonly ContractingEntityView[]>>
  readonly create: (caller: PlatformAdminCaller, input: CreateContractingEntityInput) => Promise<ContractingEntityOutcome<ContractingEntityView>>
  /** The key stays as it is. The same name again changes nothing and records nothing. */
  readonly rename: (caller: PlatformAdminCaller, id: string, name: string) => Promise<ContractingEntityOutcome<ContractingEntityView>>
  readonly archive: (caller: PlatformAdminCaller, id: string) => Promise<ContractingEntityOutcome<ContractingEntityView>>
  readonly restore: (caller: PlatformAdminCaller, id: string) => Promise<ContractingEntityOutcome<ContractingEntityView>>
}

const listInputSchema = z.object({ includeArchived: z.boolean().optional() }).strict()
const keySchema = z.string().max(CONTRACTING_ENTITY_KEY_MAX_CHARACTERS).regex(new RegExp(CONTRACTING_ENTITY_KEY_PATTERN, 'u'))
const nameSchema = visibleNameSchema(CONTRACTING_ENTITY_NAME_MAX_CHARACTERS)
const idSchema = z.uuid()

function refused<Value>(refusal: ContractingEntityRefusal): ContractingEntityOutcome<Value> {
  return { kind: 'refused', refusal }
}

function ok<Value>(value: Value): ContractingEntityOutcome<Value> {
  return { kind: 'ok', value }
}

/** An entry as callers see it. Pure. */
export function contractingEntityView(row: ContractingEntityRow): ContractingEntityView {
  return { id: row.id, key: row.key, name: row.name, archived: row.archivedAt !== null, createdAt: row.createdAt, updatedAt: row.updatedAt }
}

/** The name, normalised as stored, or null when it breaks the visible-name rule. Pure. */
function parseName(input: string): string | null {
  if (findTextProblem(input) !== null) {
    return null
  }

  const parsed = nameSchema.safeParse(input)

  return parsed.success ? parsed.data : null
}

function actorOf(caller: PlatformAdminCaller): AuditActor {
  return { kind: 'account', accountId: caller.account.id, email: caller.account.email }
}

type EntityAction = 'contracting_entity.created' | 'contracting_entity.renamed' | 'contracting_entity.archived' | 'contracting_entity.restored'

async function recordEntry(tx: DatabaseExecutor, caller: PlatformAdminCaller, action: EntityAction, row: ContractingEntityRow): Promise<void> {
  await recordAuditEntry(drizzleAuditWriter(tx), {
    action,
    actor: actorOf(caller),
    surface: caller.surface,
    workspaceId: null,
    targetId: row.id,
    details: { key: row.key },
  })
}

/** What a write transaction gives back: what it wrote, or why it wrote nothing. */
type Committed = { readonly kind: 'written'; readonly row: ContractingEntityRow; readonly changed: boolean } | { readonly kind: 'refused'; readonly refusal: ContractingEntityRefusal }

/**
 * Runs a write in a transaction with the admin row locked for share, so an
 * admin removed since the first check gets `not_found`. A known key or name clash
 * becomes its refusal; anything else is thrown.
 */
async function writeAsAdmin(db: Database, caller: PlatformAdminCaller, write: (tx: DatabaseExecutor) => Promise<Committed>): Promise<Committed> {
  try {
    return await db.transaction(async (tx): Promise<Committed> => {
      if (!(await lockPlatformAdminForShare(tx, caller.account.id))) {
        return { kind: 'refused', refusal: 'not_found' }
      }

      return write(tx)
    })
  } catch (error: unknown) {
    const refusal = classifyContractingEntityConstraint(error)

    if (refusal === null) {
      throw error
    }

    return { kind: 'refused', refusal }
  }
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createContractingEntityService(dependencies: ContractingEntityServiceDependencies): ContractingEntityService {
  /** Runs `operation` for a platform admin. Anyone else gets `not_found` before their input is looked at. */
  async function asAdmin<Value>(caller: PlatformAdminCaller, operation: () => Promise<ContractingEntityOutcome<Value>>): Promise<ContractingEntityOutcome<Value>> {
    return (await isPlatformAdmin(dependencies.db, caller.account.id)) ? operation() : refused('not_found')
  }

  return {
    // Any caller the routes or the MCP endpoint admitted may read the list, so the caller is not consulted.
    list: (_caller, input) => listEntities(dependencies, input),
    create: (caller, input) => asAdmin(caller, () => createEntity(dependencies, caller, input)),
    rename: (caller, id, name) => asAdmin(caller, () => renameEntity(dependencies, caller, id, name)),
    archive: (caller, id) => asAdmin(caller, () => moveEntity(dependencies, caller, id, 'archived')),
    restore: (caller, id) => asAdmin(caller, () => moveEntity(dependencies, caller, id, 'active')),
  }
}

async function listEntities(
  dependencies: ContractingEntityServiceDependencies,
  input: ListContractingEntitiesInput,
): Promise<ContractingEntityOutcome<readonly ContractingEntityView[]>> {
  const parsed = listInputSchema.safeParse(input)

  if (!parsed.success) {
    return refused('invalid_request')
  }

  const rows = await listContractingEntities(dependencies.db, parsed.data.includeArchived ?? false)

  return ok(rows.map(contractingEntityView))
}

async function createEntity(
  dependencies: ContractingEntityServiceDependencies,
  caller: PlatformAdminCaller,
  input: CreateContractingEntityInput,
): Promise<ContractingEntityOutcome<ContractingEntityView>> {
  const key = keySchema.safeParse(input.key)

  if (!key.success) {
    return refused('invalid_contracting_entity_key')
  }

  const name = parseName(input.name)

  if (name === null) {
    return refused('invalid_contracting_entity_name')
  }

  const written = await writeAsAdmin(dependencies.db, caller, async (tx) => {
    const now = dependencies.now()
    const row = await insertContractingEntity(tx, { id: randomUUID(), key: key.data, name, createdAt: now, updatedAt: now })

    await recordEntry(tx, caller, 'contracting_entity.created', row)
    return { kind: 'written', row, changed: true }
  })

  return finish(dependencies, caller, written, 'created')
}

/** The outcome of a write, logged when it changed something. */
function finish(
  dependencies: ContractingEntityServiceDependencies,
  caller: PlatformAdminCaller,
  written: Committed,
  what: string,
): ContractingEntityOutcome<ContractingEntityView> {
  if (written.kind === 'refused') {
    return refused(written.refusal)
  }

  if (written.changed) {
    dependencies.logger.info(`contracting entities: ${what}`, { contractingEntityId: written.row.id, by: caller.account.id })
  }

  return ok(contractingEntityView(written.row))
}

async function renameEntity(
  dependencies: ContractingEntityServiceDependencies,
  caller: PlatformAdminCaller,
  id: string,
  input: string,
): Promise<ContractingEntityOutcome<ContractingEntityView>> {
  const name = parseName(input)

  if (name === null) {
    return refused('invalid_contracting_entity_name')
  }

  if (!idSchema.safeParse(id).success) {
    return refused('not_found')
  }

  const written = await writeAsAdmin(dependencies.db, caller, async (tx) => {
    const current = await lockContractingEntityForUpdate(tx, id)

    if (current === null) {
      return { kind: 'refused', refusal: 'not_found' }
    }

    // An exact match only: "acme" to "Acme" is a real rename.
    const row = await renameContractingEntity(tx, id, name, dependencies.now())

    if (row === null) {
      return { kind: 'written', row: current, changed: false }
    }

    await recordEntry(tx, caller, 'contracting_entity.renamed', row)
    return { kind: 'written', row, changed: true }
  })

  return finish(dependencies, caller, written, 'renamed')
}

/** Archives an entry (`to: 'archived'`) or restores it (`to: 'active'`). */
async function moveEntity(
  dependencies: ContractingEntityServiceDependencies,
  caller: PlatformAdminCaller,
  id: string,
  to: 'archived' | 'active',
): Promise<ContractingEntityOutcome<ContractingEntityView>> {
  if (!idSchema.safeParse(id).success) {
    return refused('not_found')
  }

  const archiving = to === 'archived'
  const written = await writeAsAdmin(dependencies.db, caller, async (tx) => {
    const now = dependencies.now()
    const row = await setContractingEntityArchived(tx, id, archiving ? now : null, now)

    if (row !== null) {
      await recordEntry(tx, caller, archiving ? 'contracting_entity.archived' : 'contracting_entity.restored', row)
      return { kind: 'written', row, changed: true }
    }

    // Nothing changed: the entry is gone, or already in the state asked for.
    const current = await findContractingEntity(tx, id)

    if (current === null) {
      return { kind: 'refused', refusal: 'not_found' }
    }

    return { kind: 'refused', refusal: archiving ? 'contracting_entity_already_archived' : 'contracting_entity_not_archived' }
  })

  return finish(dependencies, caller, written, archiving ? 'archived' : 'restored')
}
