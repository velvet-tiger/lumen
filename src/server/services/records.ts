import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import type { AuditActor, AuditSurface } from '../audit/events.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { isPlatformAdmin, lockPlatformAdminForShare } from '../auth/platformAdmins.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { classifyRecordConstraint } from '../db/recordConstraints.ts'
import type { RecordConstraintContext } from '../db/recordConstraints.ts'
import {
  findOwnerCandidate,
  findRecord,
  findRecordForPlatformAdmin,
  listReachablePersons,
  listRecords,
  ownsOtherRecords,
  RECORD_POSITION_TIME_PATTERN,
  RECORD_SORTS,
} from '../db/recordReads.ts'
import type { RecordFieldEquals, RecordPosition, RecordRow, RecordSort } from '../db/recordReads.ts'
import { deleteArchivedRecordAtRevision, insertRecord, updateRecordAtRevision } from '../db/recordWrites.ts'
import type { NewRecordRow, RecordChanges, RecordState } from '../db/recordWrites.ts'
import { lockMembershipForShare } from '../db/workspaceWrites.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import type { Logger } from '../logger.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { classificationSchema } from '../records/classification.ts'
import type { Classification } from '../records/classification.ts'
import { checkFields, envelopeRefusal, RECORD_BODY_MAX_CHARACTERS, toRecordIssues } from '../records/recordRules.ts'
import type { EnvelopeRefusal, RecordIssue } from '../records/recordRules.ts'
import { PERSON_RECORD_TYPE } from '../records/recordTypes.ts'
import type { RecordFields, RecordTypeDefinition, RecordTypeRegistry } from '../records/recordTypes.ts'
import { addMonths } from '../records/reviewDate.ts'
import { recordSlugSchema, slugFromTitle } from '../records/slug.ts'
import { findTextProblem, storableDateSchema } from '../records/textRules.ts'
import { isRealTime } from './audit.ts'
import type { SignedInAccount } from './session.ts'

/**
 * The record engine (LIT-20): create, read, list, update, archive, restore
 * and hard-delete records of any type in the registry. Knows nothing about
 * HTTP: the REST routes (LIT-25) and the MCP tools (L2) call it.
 *
 * Every call reads the caller's workspace scope first. A workspace outside
 * it, and a record in one, is `not_found`, exactly like one that does not
 * exist. Any role may read. Writing needs editor or owner, or `forbidden`.
 * Hard delete is the exception: platform admins only, with no membership
 * needed (ADR-0005).
 *
 * Every change after create names the revision it was based on. A record
 * that has moved on answers `stale`, with its current version, so the
 * caller re-reads rather than overwrites (plan §9.1).
 *
 * Every write commits with its audit entry. The log stream carries ids only,
 * never an email address or a title.
 *
 * Lists filter by type, status, owner and typed text or yes/no fields, and
 * sort by last update, title or review date, each with its own cursor.
 *
 * Not built here: capabilities (LIT-23), revision history (LIT-21), links
 * (LIT-22).
 */

/** Someone signed in, acting on their own behalf. `WorkspaceCaller` fits this shape. */
export interface RecordCaller {
  readonly account: SignedInAccount
  /** Where the request came from, for the audit log. */
  readonly surface: AuditSurface
}

export type RecordRefusal =
  /** No such workspace or record, or one the caller cannot reach. Hard delete: also a caller who is not a platform admin. */
  | 'not_found'
  /** The caller is a viewer in the workspace. */
  | 'forbidden'
  /** The input has the wrong shape. `issues` says where. */
  | 'invalid_input'
  /** The registry has no such type. */
  | 'unknown_type'
  | 'invalid_title'
  | 'invalid_slug'
  /** No slug was given, and the title gives none. */
  | 'slug_required'
  /** Another record of the same type in the workspace has this slug. */
  | 'slug_taken'
  | EnvelopeRefusal
  /** Not on the classification scale. */
  | 'invalid_classification'
  /** The owner is not a current (unarchived) record of type `person`, or does not exist. */
  | 'invalid_owner'
  /** Hard delete: another record, in any workspace, still names this one as its owner. */
  | 'owner_in_use'
  /** The body or the fields are over their size limit. `issues` says which. */
  | 'too_large'
  /** The fields break the type's schema. `issues` says where. */
  | 'invalid_fields'
  /** Not a `YYYY-MM-DD` date. */
  | 'invalid_review_by'
  /** An archived record cannot be changed. Restore it first. */
  | 'archived'
  | 'already_archived'
  /** Restore and hard delete need an archived record. */
  | 'not_archived'
  | 'invalid_cursor'

/** A record as callers see it. `fields` are the type's schema output. */
export interface RecordView {
  readonly id: string
  readonly workspaceId: string
  readonly type: string
  readonly title: string
  readonly slug: string
  readonly status: string
  readonly ownerId: string | null
  readonly body: string
  readonly fields: RecordFields
  readonly classification: Classification | null
  /** `YYYY-MM-DD`, or null for no review date. */
  readonly reviewBy: string | null
  readonly revision: number
  readonly archivedAt: Date | null
  readonly createdAt: Date
  readonly updatedAt: Date
}

type Refused = { readonly kind: 'refused'; readonly refusal: RecordRefusal; readonly issues: readonly RecordIssue[] }

export type RecordOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | Refused

/** A change based on an old revision changes nothing and gives back the record as it is now. */
export type RecordWriteOutcome<Value> = RecordOutcome<Value> | { readonly kind: 'stale'; readonly current: RecordView }

/**
 * A stale hard delete gives back the current revision only. The admin may
 * not be a member of the record's workspace, so they see no content.
 */
export type RecordDeleteOutcome = RecordOutcome<null> | { readonly kind: 'stale'; readonly revision: number }

export interface RecordPage {
  readonly records: readonly RecordView[]
  /** Pass back to get the next page. Null on the last page. */
  readonly nextCursor: string | null
}

/** `fields` is checked against the type's schema, so its shape is whatever JSON the caller sent. */
export interface CreateRecordInput {
  readonly type: string
  readonly title: string
  /** Derived from the title when left out. */
  readonly slug?: string
  readonly status: string
  readonly ownerId?: string | null
  readonly body: string
  readonly fields: unknown
  /** Checked against the scale: anything else is refused as `invalid_classification`. */
  readonly classification?: Classification | string | null
  /** Today plus the type's review interval when left out. Null for no review date. */
  readonly reviewBy?: string | null
}

/** Only what is given changes. `fields` replaces the fields as a whole. */
export interface RecordChangeInput {
  readonly title?: string
  readonly slug?: string
  readonly status?: string
  readonly ownerId?: string | null
  readonly body?: string
  readonly fields?: unknown
  /** Checked against the scale: anything else is refused as `invalid_classification`. */
  readonly classification?: Classification | string | null
  readonly reviewBy?: string | null
}

export interface UpdateRecordInput {
  readonly expectedRevision: number
  readonly changes: RecordChangeInput
}

export interface RevisionInput {
  readonly expectedRevision: number
}

export interface ListRecordsInput {
  readonly type?: string
  readonly status?: string
  /** Only records this Person owns. */
  readonly ownerId?: string
  /**
   * Typed fields that must equal these values, compared as text. Needs
   * `type`, and each key must be a top-level string or boolean field of it.
   */
  readonly fields?: Readonly<Record<string, string>>
  /** `updated` when left out. */
  readonly sort?: RecordSort
  readonly includeArchived?: boolean
  /** 1 to RECORD_PAGE_LIMIT_MAX. */
  readonly limit?: number
  /** From a previous page's `nextCursor`. */
  readonly cursor?: string
}

/** A Person a caller may choose as an owner: one they can read, in a workspace they reach. */
export interface OwnerCandidateView {
  readonly id: string
  readonly title: string
  readonly workspace: { readonly id: string; readonly slug: string; readonly name: string }
}

/**
 * The most owner candidates one answer holds. Lumen's people fit many times
 * over. Past this, the picker needs search (LIT-32).
 */
export const OWNER_CANDIDATES_MAX = 1_000

/** The most records one page holds. */
export const RECORD_PAGE_LIMIT_MAX = 100

/** A page's size when the caller names none. */
export const RECORD_PAGE_LIMIT_DEFAULT = 50

export interface RecordServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly logger: Logger
  readonly now: () => Date
}

export interface RecordService {
  readonly create: (caller: RecordCaller, workspaceSlug: string, input: CreateRecordInput) => Promise<RecordOutcome<RecordView>>
  readonly get: (caller: RecordCaller, workspaceSlug: string, recordId: string) => Promise<RecordOutcome<RecordView>>
  /** Most recently updated first, unless `sort` says otherwise. Archived records only with `includeArchived`. */
  readonly list: (caller: RecordCaller, workspaceSlug: string, input: ListRecordsInput) => Promise<RecordOutcome<RecordPage>>
  /**
   * Every current Person the caller can read, in any workspace they reach,
   * by title. For choosing an owner. Never a Person in a workspace outside
   * the caller's scope.
   */
  readonly listOwnerCandidates: (caller: RecordCaller) => Promise<readonly OwnerCandidateView[]>
  readonly update: (
    caller: RecordCaller,
    workspaceSlug: string,
    recordId: string,
    input: UpdateRecordInput,
  ) => Promise<RecordWriteOutcome<RecordView>>
  readonly archive: (
    caller: RecordCaller,
    workspaceSlug: string,
    recordId: string,
    input: RevisionInput,
  ) => Promise<RecordWriteOutcome<RecordView>>
  readonly restore: (
    caller: RecordCaller,
    workspaceSlug: string,
    recordId: string,
    input: RevisionInput,
  ) => Promise<RecordWriteOutcome<RecordView>>
  /** Platform admins only, and only an archived record. Gone for good: there is no undo. */
  readonly hardDelete: (caller: RecordCaller, recordId: string, input: RevisionInput) => Promise<RecordDeleteOutcome>
}

/** Thrown when a stored record breaks its type: an unknown type, a status it no longer allows, or fields that no longer match. A bug or a missing data migration (ADR-0006). */
export class StoredRecordMismatchError extends Error {
  override readonly name = 'StoredRecordMismatchError'
}

const typeNameSchema = z.string().min(1).max(100)
/** The longest title, after trimming. */
export const RECORD_TITLE_MAX_CHARACTERS = 200
const ID_MAX_CHARACTERS = 200
const titleSchema = z.string().trim().min(1).max(RECORD_TITLE_MAX_CHARACTERS)
const idSchema = z.string().min(1).max(ID_MAX_CHARACTERS)
const reviewBySchema = storableDateSchema.nullable()
const revisionSchema = z.number().int().min(1)
const bodySchema = z.string().max(RECORD_BODY_MAX_CHARACTERS)

const createInputSchema = z
  .object({
    type: typeNameSchema,
    title: titleSchema,
    slug: recordSlugSchema.optional(),
    status: z.string().min(1).max(100),
    ownerId: idSchema.nullable().optional(),
    body: bodySchema,
    fields: z.unknown(),
    classification: classificationSchema.nullable().optional(),
    reviewBy: reviewBySchema.optional(),
  })
  .strict()

const changesSchema = z
  .object({
    title: titleSchema.optional(),
    slug: recordSlugSchema.optional(),
    status: z.string().min(1).max(100).optional(),
    ownerId: idSchema.nullable().optional(),
    body: bodySchema.optional(),
    fields: z.unknown().optional(),
    classification: classificationSchema.nullable().optional(),
    reviewBy: reviewBySchema.optional(),
  })
  .strict()
  .refine((changes) => Object.values(changes).some((value) => value !== undefined), { message: 'Name at least one change' })

const updateInputSchema = z.object({ expectedRevision: revisionSchema, changes: changesSchema }).strict()
const revisionInputSchema = z.object({ expectedRevision: revisionSchema }).strict()

/** A top-level field name, as a type's schema would declare it. */
const fieldKeySchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]*$/u).max(100)

/** Few filters at once: each is a JSON lookup on every row the other filters leave. */
const FIELD_FILTERS_MAX = 10

/**
 * The longest cursor the service accepts. A title cursor holds the last
 * title, and JSON can write one UTF-16 unit of it as up to six bytes (a
 * control character as `\u0001`); the id likewise. Base64 then adds a third.
 * The route takes the same limit.
 */
export const RECORD_CURSOR_MAX_CHARACTERS = Math.ceil(((RECORD_TITLE_MAX_CHARACTERS + ID_MAX_CHARACTERS) * 6 + 64) * (4 / 3))

const listInputSchema = z
  .object({
    type: typeNameSchema.optional(),
    status: z.string().min(1).max(100).optional(),
    ownerId: idSchema.optional(),
    fields: z
      .record(fieldKeySchema, z.string().max(500))
      .refine((fields) => Object.keys(fields).length <= FIELD_FILTERS_MAX, { message: `Filter on at most ${FIELD_FILTERS_MAX} fields` })
      .optional(),
    sort: z.enum(RECORD_SORTS).optional(),
    includeArchived: z.boolean().optional(),
    limit: z.number().int().min(1).max(RECORD_PAGE_LIMIT_MAX).optional(),
    cursor: z.string().min(1).max(RECORD_CURSOR_MAX_CHARACTERS).optional(),
  })
  .strict()

/** The refusal an input key gives when it is the one at fault. Any other key gives `invalid_input`. */
const REFUSAL_BY_INPUT_KEY: Readonly<Record<string, RecordRefusal>> = {
  title: 'invalid_title',
  slug: 'invalid_slug',
  classification: 'invalid_classification',
  reviewBy: 'invalid_review_by',
  cursor: 'invalid_cursor',
}

function refused(refusal: RecordRefusal, issues: readonly RecordIssue[] = []): Refused {
  return { kind: 'refused', refusal, issues }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

/** Parses an input at the service boundary. A failure names the field at fault when it can. */
function parseInput<Output>(schema: z.ZodType<Output>, input: unknown): RecordOutcome<Output> {
  // Every text input, list filter and typed field, checked once: Postgres refuses NUL in text
  // and JSON, and a deeply nested input must be refused before anything recurses into it.
  const problem = findTextProblem(input)

  if (problem !== null) {
    return refused('invalid_input', [problem])
  }

  const parsed = schema.safeParse(input)

  if (parsed.success) {
    return ok(parsed.data)
  }

  const [first] = parsed.error.issues
  const issues = toRecordIssues(parsed.error, null)

  if (first?.code === 'too_big' && first.path.includes('body')) {
    return refused('too_large', issues)
  }

  const key = first?.path.map(String).find((segment) => REFUSAL_BY_INPUT_KEY[segment] !== undefined)

  return refused(key === undefined ? 'invalid_input' : (REFUSAL_BY_INPUT_KEY[key] ?? 'invalid_input'), issues)
}

function actorOf(caller: RecordCaller): AuditActor {
  return { kind: 'account', accountId: caller.account.id, email: caller.account.email }
}

function canWrite(role: WorkspaceRole): boolean {
  return role === 'owner' || role === 'editor'
}

interface Reached {
  readonly scope: WorkspaceScope
  readonly workspace: ScopedWorkspace
}

/** The workspace, if the caller can reach it, or why not. Writes need editor or owner. */
async function reach(db: Database, caller: RecordCaller, workspaceSlug: string, access: 'read' | 'write'): Promise<RecordOutcome<Reached>> {
  const scope = await loadWorkspaceScope(db, caller.account.id)
  const workspace = findReachableWorkspace(scope, workspaceSlug)

  if (workspace === null) {
    return refused('not_found')
  }

  if (access === 'write' && !canWrite(workspace.role)) {
    return refused('forbidden')
  }

  return ok({ scope, workspace })
}

/**
 * A stored row as callers see it, read back through its type. Throws
 * `StoredRecordMismatchError` for a row that breaks its type: that is a bug,
 * not something the caller can fix.
 */
function toView(registry: RecordTypeRegistry, row: RecordRow): RecordView {
  const mismatch = (problem: string) => new StoredRecordMismatchError(`Stored record ${row.id} (type "${row.type}") ${problem}`)
  const definition = registry.find(row.type)

  if (definition === null) {
    throw mismatch('has a type the registry does not know')
  }

  if (!definition.statuses.includes(row.status)) {
    throw mismatch(`has status "${row.status}", which its type does not allow`)
  }

  const fields = definition.fields.safeParse(row.fields)

  if (!fields.success) {
    throw mismatch(`has fields that do not match its type: ${z.prettifyError(fields.error)}`)
  }

  // The database allows only the scale, so a parse failure is a broken constraint.
  const classification = classificationSchema.nullable().parse(row.classification)

  return { ...row, fields: fields.data, classification }
}

/** Why the owner may not own a record, or null when it may. Only a current Person can own (plan §4). */
async function ownerRefusal(db: Database, ownerId: string | null): Promise<RecordRefusal | null> {
  if (ownerId === null) {
    return null
  }

  const candidate = await findOwnerCandidate(db, ownerId)

  return candidate?.type === PERSON_RECORD_TYPE && candidate.archivedAt === null ? null : 'invalid_owner'
}

/** What a write transaction gives back: what it wrote, or why it wrote nothing. */
type Committed<Value> = { readonly kind: 'written'; readonly value: Value } | { readonly kind: 'refused'; readonly refusal: RecordRefusal }

/** Runs a write, turning a known record constraint violation into its refusal. Anything else is thrown. */
async function refusingOnConstraint<Value>(context: RecordConstraintContext, write: () => Promise<Committed<Value>>): Promise<Committed<Value>> {
  try {
    return await write()
  } catch (error: unknown) {
    const refusal = classifyRecordConstraint(error, context)

    if (refusal === null) {
      throw error
    }

    return { kind: 'refused', refusal }
  }
}

/**
 * Checks, inside the write's transaction, that the caller may still write
 * in the workspace. The role read before the transaction may be stale: a
 * removal or demotion since then must stop the write. The membership row is
 * locked for share until commit, so a role change waits for the write.
 * Null when the write may go ahead.
 */
async function writeAccessRefusal(tx: DatabaseExecutor, caller: RecordCaller, workspaceId: string): Promise<RecordRefusal | null> {
  const role = await lockMembershipForShare(tx, workspaceId, caller.account.id)

  if (role === null) {
    return 'not_found'
  }

  return canWrite(role) ? null : 'forbidden'
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createRecordService(dependencies: RecordServiceDependencies): RecordService {
  return {
    create: (caller, workspaceSlug, input) => createRecord(dependencies, caller, workspaceSlug, input),
    get: (caller, workspaceSlug, recordId) => getRecord(dependencies, caller, workspaceSlug, recordId),
    list: (caller, workspaceSlug, input) => listRecordPage(dependencies, caller, workspaceSlug, input),
    listOwnerCandidates: (caller) => listOwnerCandidates(dependencies, caller),
    update: (caller, workspaceSlug, recordId, input) => updateRecord(dependencies, caller, workspaceSlug, recordId, input),
    archive: (caller, workspaceSlug, recordId, input) => moveRecord(dependencies, caller, { workspaceSlug, recordId, to: 'archived' }, input),
    restore: (caller, workspaceSlug, recordId, input) => moveRecord(dependencies, caller, { workspaceSlug, recordId, to: 'active' }, input),
    hardDelete: (caller, recordId, input) => hardDeleteRecord(dependencies, caller, recordId, input),
  }
}

type CreateInput = z.infer<typeof createInputSchema>

/** The row a create would insert, or why it may not. Reads only: the owner's type. */
async function prepareCreate(
  dependencies: RecordServiceDependencies,
  workspaceId: string,
  definition: RecordTypeDefinition,
  input: CreateInput,
): Promise<RecordOutcome<NewRecordRow>> {
  const slug = input.slug ?? slugFromTitle(input.title)

  if (slug === null) {
    return refused('slug_required')
  }

  const envelope = { status: input.status, classification: input.classification ?? null, ownerId: input.ownerId ?? null }
  const envelopeProblem = envelopeRefusal(definition, envelope)

  if (envelopeProblem !== null) {
    return refused(envelopeProblem)
  }

  const fields = checkFields(definition, input.fields)

  if (fields.kind === 'too_large') {
    return refused('too_large', [fields.issue])
  }

  if (fields.kind === 'invalid') {
    return refused('invalid_fields', fields.issues)
  }

  const ownerProblem = await ownerRefusal(dependencies.db, envelope.ownerId)

  if (ownerProblem !== null) {
    return refused(ownerProblem)
  }

  const now = dependencies.now()

  return ok({
    id: randomUUID(),
    workspaceId,
    type: definition.name,
    title: input.title,
    slug,
    ...envelope,
    body: input.body,
    fields: fields.fields,
    reviewBy: input.reviewBy === undefined ? addMonths(now, definition.reviewIntervalMonths) : input.reviewBy,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  })
}

async function createRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  input: CreateRecordInput,
): Promise<RecordOutcome<RecordView>> {
  const { db, registry, logger } = dependencies
  const parsed = parseInput(createInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reach(db, caller, workspaceSlug, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const definition = registry.find(parsed.value.type)

  if (definition === null) {
    return refused('unknown_type')
  }

  const prepared = await prepareCreate(dependencies, reached.value.workspace.id, definition, parsed.value)

  if (prepared.kind === 'refused') {
    return prepared
  }

  const written = await refusingOnConstraint('write', () =>
    db.transaction(async (tx): Promise<Committed<RecordRow>> => {
      const denied = await writeAccessRefusal(tx, caller, prepared.value.workspaceId)

      if (denied !== null) {
        return { kind: 'refused', refusal: denied }
      }

      const row = await insertRecord(tx, prepared.value)

      await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, 'record.created', row))
      return { kind: 'written', value: row }
    }),
  )

  if (written.kind === 'refused') {
    return refused(written.refusal)
  }

  logger.info('records: created', logFields(caller, written.value))
  return ok(toView(registry, written.value))
}

type RecordAction = 'record.created' | 'record.updated' | 'record.archived' | 'record.restored' | 'record.deleted'

/**
 * The audit entry for a write: the type and the revision. Never the title,
 * the slug, the fields or the body. A slug is usually made from the title,
 * which can be a person's name, and the log is kept after a hard delete.
 * The target id names the record.
 */
function auditEntryFor(caller: RecordCaller, action: RecordAction, row: RecordRow) {
  return {
    action,
    actor: actorOf(caller),
    surface: caller.surface,
    workspaceId: row.workspaceId,
    targetId: row.id,
    details: { type: row.type, revision: row.revision },
  }
}

/** What the log stream gets about a write: ids, the type and the revision. */
function logFields(caller: RecordCaller, row: RecordRow): Readonly<Record<string, string | number>> {
  return { workspaceId: row.workspaceId, recordId: row.id, type: row.type, revision: row.revision, by: caller.account.id }
}

async function getRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  recordId: string,
): Promise<RecordOutcome<RecordView>> {
  const reached = await reach(dependencies.db, caller, workspaceSlug, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const row = await findRecord(dependencies.db, reached.value.scope, reached.value.workspace.id, recordId)

  return row === null ? refused('not_found') : ok(toView(dependencies.registry, row))
}

const cursorSchema = z.discriminatedUnion('s', [
  z.object({ s: z.literal('updated'), t: z.string().regex(RECORD_POSITION_TIME_PATTERN), id: idSchema }).strict(),
  z.object({ s: z.literal('title'), v: z.string().min(1).max(RECORD_TITLE_MAX_CHARACTERS), id: idSchema }).strict(),
  z.object({ s: z.literal('review_by'), d: storableDateSchema.nullable(), id: idSchema }).strict(),
])

/**
 * An opaque cursor for a position. It holds the last record's sort value,
 * which for `title` is its title: the caller has just read that record. Pure.
 */
export function encodeRecordCursor(position: RecordPosition): string {
  const payload =
    position.sort === 'updated'
      ? { s: position.sort, t: position.updatedAt, id: position.id }
      : position.sort === 'title'
        ? { s: position.sort, v: position.title, id: position.id }
        : { s: position.sort, d: position.reviewBy, id: position.id }

  return Buffer.from(JSON.stringify(payload)).toString('base64url')
}

/** The position a cursor names, or null when it is not one this service made. Pure. */
export function decodeRecordCursor(cursor: string): RecordPosition | null {
  let decoded: unknown

  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch (error: unknown) {
    // Only text that is not JSON is expected here.
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return null
  }

  // Postgres would fail on a NUL in a cursor's title or id, rather than refuse it.
  const parsed = findTextProblem(decoded) === null ? cursorSchema.safeParse(decoded) : null

  if (parsed === null || !parsed.success) {
    return null
  }

  switch (parsed.data.s) {
    case 'updated':
      // The pattern alone allows impossible dates, which Postgres would refuse with an error.
      return isRealTime(parsed.data.t) ? { sort: 'updated', updatedAt: parsed.data.t, id: parsed.data.id } : null
    case 'title':
      return { sort: 'title', title: parsed.data.v, id: parsed.data.id }
    case 'review_by':
      return { sort: 'review_by', reviewBy: parsed.data.d, id: parsed.data.id }
  }
}

/** JSON Schema types a field may have to be filtered on by equality. */
const FILTERABLE_FIELD_TYPES: ReadonlySet<string> = new Set(['string', 'boolean'])

const propertySchema = z.object({ type: z.string().optional() })
const fieldsObjectSchema = z.object({ properties: z.record(z.string(), z.unknown()) })

/**
 * The field filters for `definition`, or the issues with them. A key must be
 * a top-level string or boolean field of the type: anything else could
 * never match as text, and the caller should hear that rather than get an
 * empty page. Pure.
 */
function fieldFilters(
  definition: RecordTypeDefinition,
  fields: Readonly<Record<string, string>>,
): RecordOutcome<readonly RecordFieldEquals[]> {
  const schema = fieldsObjectSchema.parse(z.toJSONSchema(definition.fields, { io: 'input', unrepresentable: 'throw' }))
  const issues: RecordIssue[] = []

  for (const key of Object.keys(fields)) {
    const property = propertySchema.safeParse(Object.hasOwn(schema.properties, key) ? schema.properties[key] : undefined)

    if (!property.success || property.data.type === undefined || !FILTERABLE_FIELD_TYPES.has(property.data.type)) {
      issues.push({ path: `fields.${key}`, message: `"${key}" is not a text or yes/no field of ${definition.name}` })
    }
  }

  return issues.length === 0 ? ok(Object.entries(fields).map(([key, value]) => ({ key, value }))) : refused('invalid_input', issues)
}

/** The list's filters, checked against the registry, or why they cannot be used. Pure. */
function listFilters(
  registry: RecordTypeRegistry,
  input: z.infer<typeof listInputSchema>,
): RecordOutcome<{ readonly fieldEquals: readonly RecordFieldEquals[] }> {
  const definition = input.type === undefined ? null : registry.find(input.type)

  if (input.type !== undefined && definition === null) {
    return refused('unknown_type')
  }

  if (definition !== null && input.status !== undefined && !definition.statuses.includes(input.status)) {
    return refused('invalid_status')
  }

  if (input.fields === undefined || Object.keys(input.fields).length === 0) {
    return ok({ fieldEquals: [] })
  }

  if (definition === null) {
    return refused('invalid_input', [{ path: 'fields', message: 'Name a type to filter on its fields' }])
  }

  const filters = fieldFilters(definition, input.fields)

  return filters.kind === 'ok' ? ok({ fieldEquals: filters.value }) : filters
}

async function listRecordPage(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  input: ListRecordsInput,
): Promise<RecordOutcome<RecordPage>> {
  const { db, registry } = dependencies
  const parsed = parseInput(listInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const { type, includeArchived, cursor } = parsed.value
  const sort = parsed.value.sort ?? 'updated'
  const limit = parsed.value.limit ?? RECORD_PAGE_LIMIT_DEFAULT
  const after = cursor === undefined ? null : decodeRecordCursor(cursor)

  // A cursor from a page in another order would start this one in the wrong place.
  if (cursor !== undefined && (after === null || after.sort !== sort)) {
    return refused('invalid_cursor')
  }

  const reached = await reach(db, caller, workspaceSlug, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const filters = listFilters(registry, parsed.value)

  if (filters.kind === 'refused') {
    return filters
  }

  // One more than asked for says whether there is a next page.
  const rows = await listRecords(db, reached.value.scope, reached.value.workspace.id, {
    type: type ?? null,
    status: parsed.value.status ?? null,
    ownerId: parsed.value.ownerId ?? null,
    fieldEquals: filters.value.fieldEquals,
    includeArchived: includeArchived ?? false,
    sort,
    after,
    limit: limit + 1,
  })
  const page = rows.slice(0, limit)
  const last = page.at(-1)

  return ok({
    records: page.map(({ row }) => toView(registry, row)),
    nextCursor: rows.length > limit && last !== undefined ? encodeRecordCursor(last.position) : null,
  })
}

async function listOwnerCandidates(dependencies: RecordServiceDependencies, caller: RecordCaller): Promise<readonly OwnerCandidateView[]> {
  const scope = await loadWorkspaceScope(dependencies.db, caller.account.id)
  const workspaces = new Map(scope.workspaces.map((workspace) => [workspace.id, workspace]))
  const persons = await listReachablePersons(dependencies.db, scope, PERSON_RECORD_TYPE, OWNER_CANDIDATES_MAX)

  return persons.map((person) => {
    const workspace = workspaces.get(person.workspaceId)

    // withinScope matched only these workspaces, so a miss is a bug in the scope.
    if (workspace === undefined) {
      throw new Error(`Owner candidate ${person.id} is in workspace ${person.workspaceId}, outside the caller's scope`)
    }

    return { id: person.id, title: person.title, workspace: { id: workspace.id, slug: workspace.slug, name: workspace.name } }
  })
}

/** The record a change is about, as it is now, or why the change may not go ahead. */
interface ChangeTarget {
  readonly reached: Reached
  readonly row: RecordRow
  readonly view: RecordView
}

/**
 * Reaches the record for a change based on `expectedRevision`. Refuses as
 * `not_found` or `forbidden`, and answers `stale` when the record has moved
 * on. Reads only.
 */
async function reachForChange(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  recordId: string,
  expectedRevision: number,
): Promise<RecordWriteOutcome<ChangeTarget>> {
  const reached = await reach(dependencies.db, caller, workspaceSlug, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const row = await findRecord(dependencies.db, reached.value.scope, reached.value.workspace.id, recordId)

  if (row === null) {
    return refused('not_found')
  }

  const view = toView(dependencies.registry, row)

  return row.revision === expectedRevision ? ok({ reached: reached.value, row, view }) : { kind: 'stale', current: view }
}

/**
 * Applies a change at the expected revision, with its audit entry, in one
 * transaction. When the record moved on in the meantime, nothing changes and
 * the answer is `stale` with the record as it is now.
 */
async function applyChange(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  change: { readonly target: ChangeTarget; readonly state: RecordState; readonly action: RecordAction; readonly changes: RecordChanges },
): Promise<RecordWriteOutcome<RecordView>> {
  const { db, registry, logger } = dependencies
  const { reached, row } = change.target
  const revisionTarget = { workspaceId: reached.workspace.id, recordId: row.id, revision: row.revision, state: change.state }

  const written = await refusingOnConstraint('write', () =>
    db.transaction(async (tx): Promise<Committed<RecordRow | null>> => {
      const denied = await writeAccessRefusal(tx, caller, reached.workspace.id)

      if (denied !== null) {
        return { kind: 'refused', refusal: denied }
      }

      const updated = await updateRecordAtRevision(tx, reached.scope, revisionTarget, change.changes)

      if (updated !== null) {
        await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, change.action, updated))
      }

      return { kind: 'written', value: updated }
    }),
  )

  if (written.kind === 'refused') {
    return refused(written.refusal)
  }

  if (written.value === null) {
    const current = await findRecord(db, reached.scope, reached.workspace.id, row.id)

    return current === null ? refused('not_found') : { kind: 'stale', current: toView(registry, current) }
  }

  logger.info(`records: ${change.action.slice('record.'.length)}`, logFields(caller, written.value))
  return ok(toView(registry, written.value))
}

type ParsedChanges = z.infer<typeof changesSchema>

/** The record's envelope after `changes`. A value left out keeps the current one; null is a real value. */
function nextEnvelope(view: RecordView, changes: ParsedChanges) {
  return {
    status: changes.status ?? view.status,
    classification: changes.classification === undefined ? view.classification : changes.classification,
    ownerId: changes.ownerId === undefined ? view.ownerId : changes.ownerId,
  }
}

/** The changes to write, or why they break the record's type. Reads only: a new owner's type. */
async function prepareChanges(
  dependencies: RecordServiceDependencies,
  view: RecordView,
  changes: ParsedChanges,
): Promise<RecordOutcome<RecordChanges>> {
  const definition = dependencies.registry.find(view.type)

  // toView has already read this record through its type.
  if (definition === null) {
    throw new StoredRecordMismatchError(`Stored record ${view.id} has a type the registry does not know`)
  }

  const envelopeProblem = envelopeRefusal(definition, nextEnvelope(view, changes))

  if (envelopeProblem !== null) {
    return refused(envelopeProblem)
  }

  const fields = changes.fields === undefined ? null : checkFields(definition, changes.fields)

  if (fields?.kind === 'too_large') {
    return refused('too_large', [fields.issue])
  }

  if (fields?.kind === 'invalid') {
    return refused('invalid_fields', fields.issues)
  }

  if (changes.ownerId !== undefined && changes.ownerId !== view.ownerId) {
    const ownerProblem = await ownerRefusal(dependencies.db, changes.ownerId)

    if (ownerProblem !== null) {
      return refused(ownerProblem)
    }
  }

  const { fields: _replaced, ...envelopeChanges } = changes

  return ok({ ...envelopeChanges, ...(fields === null ? {} : { fields: fields.fields }), updatedAt: dependencies.now() })
}

async function updateRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  recordId: string,
  input: UpdateRecordInput,
): Promise<RecordWriteOutcome<RecordView>> {
  const parsed = parseInput(updateInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const target = await reachForChange(dependencies, caller, workspaceSlug, recordId, parsed.value.expectedRevision)

  if (target.kind !== 'ok') {
    return target
  }

  if (target.value.row.archivedAt !== null) {
    return refused('archived')
  }

  const changes = await prepareChanges(dependencies, target.value.view, parsed.value.changes)

  if (changes.kind === 'refused') {
    return changes
  }

  return applyChange(dependencies, caller, { target: target.value, state: 'active', action: 'record.updated', changes: changes.value })
}

/** Archives a record (`to: 'archived'`) or restores it (`to: 'active'`). */
async function moveRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  move: { readonly workspaceSlug: string; readonly recordId: string; readonly to: RecordState },
  input: RevisionInput,
): Promise<RecordWriteOutcome<RecordView>> {
  const parsed = parseInput(revisionInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const target = await reachForChange(dependencies, caller, move.workspaceSlug, move.recordId, parsed.value.expectedRevision)

  if (target.kind !== 'ok') {
    return target
  }

  const archiving = move.to === 'archived'

  if ((target.value.row.archivedAt !== null) === archiving) {
    return refused(archiving ? 'already_archived' : 'not_archived')
  }

  const now = dependencies.now()

  return applyChange(dependencies, caller, {
    target: target.value,
    state: archiving ? 'active' : 'archived',
    action: archiving ? 'record.archived' : 'record.restored',
    changes: { archivedAt: archiving ? now : null, updatedAt: now },
  })
}

/**
 * Deletes an archived record for good. Platform admins only: anyone else
 * gets `not_found` before anything about the record is read. The admin is
 * checked again inside the delete's transaction, with the row locked. No membership
 * is needed (ADR-0005), so nothing here shows the admin the record's content.
 */
async function hardDeleteRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  recordId: string,
  input: RevisionInput,
): Promise<RecordDeleteOutcome> {
  const { db, logger } = dependencies

  if (!(await isPlatformAdmin(db, caller.account.id))) {
    return refused('not_found')
  }

  const parsed = parseInput(revisionInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const expectedRevision = parsed.value.expectedRevision
  const refusal = deleteRefusal(await findRecordForPlatformAdmin(db, recordId), expectedRevision)

  if (refusal !== null) {
    return refusal
  }

  const deleted = await refusingOnConstraint('delete', () =>
    db.transaction(async (tx): Promise<Committed<RecordRow | null>> => {
      // The check above may be stale. An admin removed since then gets the
      // same answer as anyone else.
      if (!(await lockPlatformAdminForShare(tx, caller.account.id))) {
        return { kind: 'refused', refusal: 'not_found' }
      }

      // The owner foreign key would refuse anyway. Checking first gives the
      // clear answer; a record made owner after this check still fails the
      // delete on the key, which answers the same.
      if (await ownsOtherRecords(tx, recordId)) {
        return { kind: 'refused', refusal: 'owner_in_use' }
      }

      const row = await deleteArchivedRecordAtRevision(tx, recordId, expectedRevision)

      if (row !== null) {
        await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, 'record.deleted', row))
      }

      return { kind: 'written', value: row }
    }),
  )

  if (deleted.kind === 'refused') {
    return refused(deleted.refusal)
  }

  if (deleted.value === null) {
    // Changed between the read and the delete: answer for the record as it is now.
    return deleteRefusal(await findRecordForPlatformAdmin(db, recordId), expectedRevision) ?? refused('not_found')
  }

  logger.info('records: deleted', logFields(caller, deleted.value))
  return ok(null)
}

/** Why a hard delete at `expectedRevision` may not go ahead on `row`, or null when it may. Pure. */
function deleteRefusal(row: RecordRow | null, expectedRevision: number): RecordDeleteOutcome | null {
  if (row === null) {
    return refused('not_found')
  }

  if (row.revision !== expectedRevision) {
    return { kind: 'stale', revision: row.revision }
  }

  return row.archivedAt === null ? refused('not_archived') : null
}
