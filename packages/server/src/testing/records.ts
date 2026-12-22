import { randomUUID } from 'node:crypto'

import { DrizzleQueryError, sql } from 'drizzle-orm'
import { z } from 'zod'

import type { AuditSurface } from '../audit/events.ts'
import { createInvitation } from '../auth/invitations.ts'
import type { Database, DatabaseExecutor, DatabaseTransaction } from '../db/connection.ts'
import { contractingEntity, user } from '../db/schema/index.ts'
import { PERSON_PICKER } from '../records/fieldWidgets.ts'
import { KELPIE_PROVIDER_DECLARATION, KELPIE_PROVIDER_NAME } from '../externalRefs/kelpieProvider.ts'
import { createRecordTypeRegistry, PERSON_RECORD_TYPE } from '../records/recordTypes.ts'
import type { RecordTypeDefinition } from '../records/recordTypes.ts'
import { storableDateSchema } from '../records/textRules.ts'
import { createAttachmentService } from '../services/attachments.ts'
import type { AttachmentService } from '../services/attachments.ts'
import { createLinkService } from '../services/links.ts'
import type { LinkService } from '../services/links.ts'
import { createRecordService } from '../services/records.ts'
import type { CreateRecordInput, RecordCaller, RecordService, RecordView } from '../services/records.ts'
import { createMemoryObjectStore } from '../storage/memoryObjectStore.ts'
import type { ObjectStore } from '../storage/objectStore.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { uniqueEmail } from './auth.ts'
import { silentLogger } from './logger.ts'
import { addMembership, createTestWorkspace } from './workspaces.ts'
import type { TestWorkspace } from './workspaces.ts'

/**
 * Record types and callers for tests. Tests run the record and link
 * services with these types, so no test depends on a production type.
 */

/** The key of a contracting entity for a Vendor's required field. `ensureTestContractingEntity` makes it exist. */
export const TEST_CONTRACTING_ENTITY = 'test_entity'

/**
 * Makes sure the current contracting entity TEST_CONTRACTING_ENTITY exists,
 * as `lumen seed` would make a starter one. The test database is shared by the
 * files a worker runs, so an entry already there is left as it is. Call it
 * before a test writes a Vendor or a policy Page.
 */
export async function ensureTestContractingEntity(db: DatabaseExecutor): Promise<string> {
  await db
    .insert(contractingEntity)
    .values({ id: randomUUID(), key: TEST_CONTRACTING_ENTITY, name: 'Test contracting entity' })
    .onConflictDoNothing({ target: contractingEntity.key })

  return TEST_CONTRACTING_ENTITY
}

/**
 * A type with a classification and a required owner, fields with one
 * required and one optional value, links to Persons and to other notes, and
 * references to Kelpie companies and deals.
 */
export const TEST_NOTE_TYPE: RecordTypeDefinition = {
  name: 'test_note',
  description: 'A note for tests.',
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
  links: [
    { kind: 'about', targetType: PERSON_RECORD_TYPE, label: 'About', inverseLabel: 'Notes about them' },
    { kind: 'relates_to', targetType: 'test_note', label: 'Relates to', inverseLabel: 'Related from' },
  ],
  externalRefs: [
    { provider: KELPIE_PROVIDER_NAME, objectType: 'company', label: 'Kelpie company' },
    { provider: KELPIE_PROVIDER_NAME, objectType: 'deal', label: 'Kelpie deal' },
  ],
}

/** A stand-in Person, the type every owner must have. No classification, no owner. */
export const TEST_PERSON_TYPE: RecordTypeDefinition = {
  name: PERSON_RECORD_TYPE,
  description: 'A stand-in Person for tests.',
  fields: z.object({ role: z.string() }).strict(),
  statuses: ['current', 'former'],
  reviewIntervalMonths: 12,
  hasClassification: false,
  ownerRequired: false,
  links: [],
  acceptsAttachments: false,
}

/**
 * A type with a sortable date field, a default sort on it, list columns, a
 * hidden status, and a field holding a Person's id. No classification, no owner, no links.
 */
export const TEST_EVENT_TYPE: RecordTypeDefinition = {
  name: 'test_event',
  description: 'An event for tests.',
  fields: z
    .object({
      startsOn: storableDateSchema.optional(),
      endsOn: storableDateSchema.optional(),
      host: z.string().min(1).optional().meta(PERSON_PICKER),
    })
    .strict(),
  statuses: ['planned', 'held'],
  reviewIntervalMonths: 12,
  hasClassification: false,
  ownerRequired: false,
  links: [],
  sortableDateFields: ['startsOn', 'endsOn'],
  defaultSort: 'field:startsOn',
  listColumns: ['startsOn', 'host'],
  hiddenStatuses: ['held'],
}

export const testRecordTypes = createRecordTypeRegistry([TEST_NOTE_TYPE, TEST_PERSON_TYPE, TEST_EVENT_TYPE], [KELPIE_PROVIDER_DECLARATION])

/** A caller that is a signed-in account, so a test can read its account id. */
export interface AccountRecordCaller extends RecordCaller {
  readonly actor: Extract<RecordCaller['actor'], { readonly kind: 'account' }>
}

/**
 * An account written straight into the table, as a caller on the API surface.
 * It gets a sign-in invitation too, as every real account has, so its API keys
 * pass the access re-check (services/apiKeys.ts).
 */
export async function recordCaller(db: Database, label: string, surface: AuditSurface = 'api'): Promise<AccountRecordCaller> {
  const account = { id: randomUUID(), name: label, email: uniqueEmail(label) }

  await db.insert(user).values(account)
  await createInvitation(db, { email: account.email, invitedBy: null })
  return { actor: { kind: 'account', account }, surface }
}

/** The record service over the test types, with the real clock unless `now` is given. */
export function testRecordService(db: Database, now: () => Date = () => new Date()): RecordService {
  return createRecordService({ db, registry: testRecordTypes, logger: silentLogger, now })
}

/** The link service over the test types, with the real clock unless `now` is given. */
export function testLinkService(db: Database, now: () => Date = () => new Date()): LinkService {
  return createLinkService({ db, registry: testRecordTypes, logger: silentLogger, now })
}

/** The attachment service over the test types, on a memory store unless a test passes one. Files up to 1 MiB. */
export function testAttachmentService(db: Database, store: ObjectStore = createMemoryObjectStore()): AttachmentService {
  return createAttachmentService({ db, registry: testRecordTypes, store, maxBytes: 1_048_576, logger: silentLogger, now: () => new Date() })
}

/**
 * A clock that starts now and moves on one millisecond each time it is read,
 * so changes written one after another never share a time. Two changes in
 * the same millisecond have no set order (a known limit of VEL-581 in
 * `docs/plans/state-tracker.md`), which a test of order must not depend on.
 */
export function steppingClock(): () => Date {
  let at = Date.now()

  return () => new Date(at++)
}

/** The value of an `ok` outcome from any service. Throws, failing the test, on anything else. */
export function okValue<Value>(outcome: { readonly kind: 'ok'; readonly value: Value } | { readonly kind: 'refused' | 'stale' }): Value {
  if (outcome.kind !== 'ok') {
    throw new Error(`Expected ok, got ${JSON.stringify(outcome)}`)
  }

  return outcome.value
}

/** A workspace with one member in each role, and a Person in it to own notes. */
export interface RecordTeam {
  readonly workspace: TestWorkspace
  readonly owner: AccountRecordCaller
  readonly editor: AccountRecordCaller
  readonly viewer: AccountRecordCaller
  /** A Person in `workspace`, written by its owner. An owner must be a Person in the record's own workspace (ADR-0031). */
  readonly person: RecordView
}

async function member(db: Database, workspaceId: string, label: string, role: WorkspaceRole): Promise<AccountRecordCaller> {
  const caller = await recordCaller(db, label)

  await addMembership(db, workspaceId, caller.actor.account.id, role)
  return caller
}

export async function createRecordTeam(db: Database, label: string): Promise<RecordTeam> {
  const workspace = await createTestWorkspace(db, label)
  const owner = await member(db, workspace.id, `${label}-owner`, 'owner')
  const editor = await member(db, workspace.id, `${label}-editor`, 'editor')
  const viewer = await member(db, workspace.id, `${label}-viewer`, 'viewer')
  const person = okValue(
    await testRecordService(db).create(owner, workspace.slug, {
      type: PERSON_RECORD_TYPE,
      title: 'Alex Example',
      slug: `person-${randomUUID()}`,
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
 * The tables every record write reads first inside its transaction: the
 * caller's membership, or for a hard delete the caller's platform admin row
 * (services/records.ts). A transaction that touched neither is not a write
 * transaction.
 */
const WRITE_ACCESS_TABLES = ['workspace_member', 'platform_admin'] as const

const pidSchema = z.object({ pid: z.number().int() })
const lockedTableSchema = z.object({ relname: z.string() })

/** The tables a backend holds a lock on. Read from another connection, so it works while that backend's transaction is aborted. */
async function tablesLockedBy(db: Database, pid: number): Promise<readonly string[]> {
  const rows = await db.execute(
    sql`select c.relname from pg_locks l join pg_class c on c.oid = l.relation where l.pid = ${pid} and l.locktype = 'relation'`,
  )

  return rows.map((row) => lockedTableSchema.parse(row).relname)
}

/** The backend pid of the connection this executor runs on. */
export async function backendPid(executor: DatabaseExecutor): Promise<number> {
  const [row] = await executor.execute(sql`select pg_backend_pid() as pid`)

  return pidSchema.parse(row).pid
}

/** True for an error from an insert, update or delete the database refused. */
function isFailedWrite(error: unknown): boolean {
  return error instanceof DrizzleQueryError && /^(insert|update|delete)\b/iu.test(error.query.trim())
}

/**
 * Fails unless the transaction on `pid` is the service's write transaction.
 * A step meant for the gap before the write, but run before some earlier
 * transaction instead, would otherwise let a pre-check refuse and the test
 * pass while proving the wrong thing.
 */
async function assertWriteTransaction(db: Database, pid: number): Promise<void> {
  const locked = await tablesLockedBy(db, pid)

  if (!WRITE_ACCESS_TABLES.some((table) => locked.includes(table))) {
    throw new Error(
      `withTransactionSteps: the wrapped transaction never read ${WRITE_ACCESS_TABLES.join(' or ')}, so it is not the write transaction and the steps are misplaced`,
    )
  }
}

/**
 * The database, with `steps` run around the service's one write
 * transaction. For tests of a change made by someone else in the gap
 * between the service's checks and its write, or while its write is still
 * open. The helper fails the call when the service opens a second
 * transaction, or when the transaction it wrapped is not the write
 * transaction, so a future change cannot silently move the steps.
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
          const pid = await backendPid(tx)

          let result: Awaited<ReturnType<typeof work>>

          try {
            result = await work(tx)
          } catch (error: unknown) {
            // A failed write ends the transaction, and its locks with it, so
            // the lock check cannot run. The failed statement is the proof
            // instead: pre-checks only read.
            if (!isFailedWrite(error)) {
              await assertWriteTransaction(target, pid)
            }

            throw error
          }

          await steps.beforeCommit?.()
          await assertWriteTransaction(target, pid)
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

/** A transaction started on its own connection, so a test can watch it wait. */
export interface BlockedTransaction {
  readonly pid: number
  /** Settles when the transaction has committed, or rejects with its error. */
  readonly done: Promise<void>
  readonly finished: () => boolean
}

/**
 * Starts `work` in a transaction on its own connection, and gives back that
 * connection's pid once it is known, while the work may still be waiting.
 */
export async function startTransactionOnOwnConnection(
  db: Database,
  work: (tx: DatabaseTransaction) => Promise<unknown>,
): Promise<BlockedTransaction> {
  let finished = false
  let announcePid: (pid: number) => void = () => undefined
  const pidKnown = new Promise<number>((resolve) => {
    announcePid = resolve
  })

  const done = db
    .transaction(async (tx) => {
      announcePid(await backendPid(tx))
      await work(tx)
    })
    .then(() => {
      finished = true
    })

  // A transaction that fails before announcing its pid must not leave the test waiting forever.
  const pid = await Promise.race([pidKnown, done.then(() => Promise.reject(new Error('The transaction ended before it announced its pid')))])

  return { pid, done, finished: () => finished }
}

/**
 * Waits until some backend is blocked by the one with this pid, for work whose
 * own pid a test cannot learn, such as a request. Polls and fails as
 * `waitUntilWaitingOnLock` does.
 */
export async function waitUntilBlocking(db: Database, pid: number): Promise<void> {
  const deadline = Date.now() + 5_000

  while (Date.now() < deadline) {
    const [row] = await db.execute(sql`select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and ${pid} = any(pg_blocking_pids(pid))`)

    if (z.object({ waiting: z.number() }).parse(row).waiting > 0) {
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  throw new Error(`Backend ${pid} blocked no other within five seconds`)
}

/**
 * Waits until the backend with this pid is blocked on a lock. Polls the
 * database's own view of its backends rather than guessing a time. Fails
 * after five seconds, which only happens when nothing holds the lock.
 */
export async function waitUntilWaitingOnLock(db: Database, pid: number): Promise<void> {
  const deadline = Date.now() + 5_000

  while (Date.now() < deadline) {
    const [row] = await db.execute(sql`select count(*)::int as waiting from pg_stat_activity where pid = ${pid} and wait_event_type = 'Lock'`)

    if (z.object({ waiting: z.number() }).parse(row).waiting > 0) {
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  throw new Error(`Backend ${pid} did not wait on a lock within five seconds`)
}
