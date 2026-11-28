import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import type { AuditSurface } from '../audit/events.ts'
import type { Database } from '../db/connection.ts'
import { user } from '../db/schema/index.ts'
import { createRecordTypeRegistry, PERSON_RECORD_TYPE } from '../records/recordTypes.ts'
import type { RecordTypeDefinition } from '../records/recordTypes.ts'
import { createRecordService } from '../services/records.ts'
import type { CreateRecordInput, RecordCaller, RecordOutcome, RecordService, RecordView, RecordWriteOutcome } from '../services/records.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { uniqueEmail } from './auth.ts'
import { silentLogger } from './logger.ts'
import { addMembership, createTestWorkspace } from './workspaces.ts'
import type { TestWorkspace } from './workspaces.ts'

/**
 * Record types and callers for tests. The production registry is empty
 * until LIT-27 to LIT-31, so tests run the engine with these instead.
 */

/** A type with a classification and a required owner, and fields with one required and one optional value. */
export const TEST_NOTE_TYPE: RecordTypeDefinition = {
  name: 'test_note',
  fields: z
    .object({
      topic: z.string().min(1),
      pages: z.number().int().positive().optional(),
    })
    .strict(),
  statuses: ['draft', 'published'],
  reviewIntervalMonths: 6,
  hasClassification: true,
  ownerRequired: true,
  links: [{ kind: 'about', targetType: PERSON_RECORD_TYPE }],
}

/** A stand-in Person, the type every owner must have. No classification, no owner. */
export const TEST_PERSON_TYPE: RecordTypeDefinition = {
  name: PERSON_RECORD_TYPE,
  fields: z.object({ role: z.string() }).strict(),
  statuses: ['current', 'former'],
  reviewIntervalMonths: 12,
  hasClassification: false,
  ownerRequired: false,
  links: [],
}

export const testRecordTypes = createRecordTypeRegistry([TEST_NOTE_TYPE, TEST_PERSON_TYPE])

/** An account written straight into the table, as a caller on the API surface. */
export async function recordCaller(db: Database, label: string, surface: AuditSurface = 'api'): Promise<RecordCaller> {
  const account = { id: randomUUID(), name: label, email: uniqueEmail(label) }

  await db.insert(user).values(account)
  return { account, surface }
}

/** The record service over the test types, with the real clock unless `now` is given. */
export function testRecordService(db: Database, now: () => Date = () => new Date()): RecordService {
  return createRecordService({ db, registry: testRecordTypes, logger: silentLogger, now })
}

/** The value of an `ok` outcome. Throws, failing the test, on anything else. */
export function okValue<Value>(outcome: RecordOutcome<Value> | RecordWriteOutcome<Value>): Value {
  if (outcome.kind !== 'ok') {
    throw new Error(`Expected ok, got ${JSON.stringify(outcome)}`)
  }

  return outcome.value
}

/** A workspace with one member in each role, and a Person in it to own notes. */
export interface RecordTeam {
  readonly workspace: TestWorkspace
  readonly owner: RecordCaller
  readonly editor: RecordCaller
  readonly viewer: RecordCaller
  readonly person: RecordView
}

async function member(db: Database, workspaceId: string, label: string, role: WorkspaceRole): Promise<RecordCaller> {
  const caller = await recordCaller(db, label)

  await addMembership(db, workspaceId, caller.account.id, role)
  return caller
}

export async function createRecordTeam(db: Database, label: string): Promise<RecordTeam> {
  const workspace = await createTestWorkspace(db, label)
  const owner = await member(db, workspace.id, `${label}-owner`, 'owner')
  const editor = await member(db, workspace.id, `${label}-editor`, 'editor')
  const viewer = await member(db, workspace.id, `${label}-viewer`, 'viewer')
  const person = okValue(
    await testRecordService(db).create(editor, workspace.slug, {
      type: PERSON_RECORD_TYPE,
      title: 'Alex Example',
      status: 'current',
      body: '',
      fields: { role: 'Engineer' },
    }),
  )

  return { workspace, owner, editor, viewer, person }
}

/** A valid note owned by the team's Person, with `overrides` applied. */
export function testNote(team: RecordTeam, overrides: Partial<CreateRecordInput> = {}): CreateRecordInput {
  return {
    type: TEST_NOTE_TYPE.name,
    title: 'Backup policy',
    status: 'draft',
    ownerId: team.person.id,
    body: '# Backups\n\nNightly.',
    fields: { topic: 'backups' },
    classification: 'internal',
    ...overrides,
  }
}

/** Steps a test runs inside the service's one write transaction. Each must use the real database, not the wrapped one. */
export interface TransactionSteps {
  /** Runs just before the transaction starts: after the service's checks, before its write. */
  readonly before?: () => Promise<void>
  /** Runs after the service's work in the transaction, before it commits, so its locks are still held. */
  readonly beforeCommit?: () => Promise<void>
}

/**
 * The database, with `steps` run around the service's one write
 * transaction. For tests of a change made by someone else in the gap
 * between the service's checks and its write, or while its write is still
 * open. A second transaction throws, so a future change that opens another
 * one first cannot silently move the steps.
 */
export function withTransactionSteps(db: Database, steps: TransactionSteps): Database {
  let opened = 0

  return new Proxy(db, {
    get(target, property, receiver) {
      if (property !== 'transaction') {
        return Reflect.get(target, property, receiver)
      }

      return async (...[work, config]: Parameters<Database['transaction']>) => {
        opened += 1

        if (opened > 1) {
          throw new Error('withTransactionSteps: the service opened a second transaction, so the steps no longer mark one place')
        }

        await steps.before?.()

        return target.transaction(async (tx) => {
          const result = await work(tx)

          await steps.beforeCommit?.()
          return result
        }, config)
      }
    },
  })
}

/** The database, with `step` run just before the service's one write transaction starts. */
export function withStepBeforeTransaction(db: Database, step: () => Promise<void>): Database {
  return withTransactionSteps(db, { before: step })
}
