import { createHash, randomUUID } from 'node:crypto'

import { accountIdOf, actorId, auditActorOf, credentialIdOf } from '../actor.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { findAttachment, findUploaderName, listAttachments, listNamedStorageKeys } from '../db/attachmentReads.ts'
import type { AttachmentRow } from '../db/attachmentReads.ts'
import { deleteAttachmentFromRecord, insertAttachment, lockAttachmentRecordForShare } from '../db/attachmentWrites.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { findRecord } from '../db/recordReads.ts'
import type { RecordRow } from '../db/recordReads.ts'
import { ATTACHMENT_CONTENT_TYPE_MAX_CHARACTERS, ATTACHMENT_FILE_NAME_MAX_CHARACTERS } from '../db/schema/index.ts'
import { lockActorForShare } from '../db/workspaceWrites.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { WorkspaceScope } from '../db/workspaceScope.ts'
import type { Logger } from '../logger.ts'
import { acceptsAttachments, editorOnlyStatusesOf } from '../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { hasInvisibleCharacter, isStorableId } from '../records/textRules.ts'
import { safeErrorMessage } from '../safeErrorMessage.ts'
import type { ObjectStore, StoredObject } from '../storage/objectStore.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { RecordCaller } from './records.ts'
import { writeRoute } from './writeRoute.ts'

/**
 * Files on a record (VEL-530, plan §5.5, ADR-0023). Knows nothing about HTTP:
 * the REST routes call it, and the UI reaches it through them.
 *
 * Anyone who can see a record can list and download its attachments, through
 * the scope (`withinScope`), so a viewer of a draft Page gets `not_found` as
 * for the Page itself (ADR-0011). Only editors and owners upload and delete.
 * An archived record takes no new file and loses none until it is restored.
 *
 * The bytes live in an `ObjectStore`, under a key made of the workspace,
 * record and attachment ids, never the file name. An upload writes the
 * object first, then the row and its audit entry in one transaction. If that
 * transaction refuses or fails, the object is deleted again. A delete removes
 * the row and its audit entry in one transaction, then the object. An object
 * left behind by a failed delete, or by a record's hard delete, which takes
 * the rows by cascade, is removed by the orphan sweep
 * (`jobs/attachmentOrphanSweep.ts`).
 *
 * Attachments are not part of a record's revisions (ADR-0013): the audit log
 * records each upload and delete. The log stream carries ids only.
 *
 * No MCP tool uploads or downloads yet. When one does, it must carry
 * provenance like the other MCP writes (decision 63).
 */

export type AttachmentRefusal =
  /** No such workspace, record or attachment, or one the caller cannot reach. */
  | 'not_found'
  /** The caller is a viewer in the record's workspace. */
  | 'forbidden'
  /** The file name or content type is not allowed, or the file is empty. `issues` says which. */
  | 'invalid_input'
  /** The file is larger than the limit. */
  | 'too_large'
  /** The record is archived. Restore it first. */
  | 'archived'
  /** The record's type takes no attachments, such as a Person (ADR-0023). */
  | 'attachments_not_accepted'

type Refused = { readonly kind: 'refused'; readonly refusal: AttachmentRefusal; readonly issues: readonly RecordIssue[] }

export type AttachmentOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | Refused

export interface AttachmentUploader {
  readonly kind: AttachmentRow['actorKind']
  readonly accountId: string | null
  /** The account's name, null when the account is gone. */
  readonly name: string | null
}

export interface AttachmentView {
  readonly id: string
  readonly recordId: string
  readonly fileName: string
  readonly contentType: string
  readonly sizeBytes: number
  /** Lowercase hex SHA-256 of the bytes. */
  readonly sha256: string
  readonly createdAt: Date
  readonly uploader: AttachmentUploader
}

export interface RecordAttachments {
  readonly attachments: readonly AttachmentView[]
  /** True when the list was cut short at ATTACHMENTS_LIST_MAX. */
  readonly truncated: boolean
}

export interface UploadAttachmentInput {
  /** As the client named it. Trimmed and checked here. */
  readonly fileName: string
  /** As the client declared it. Blank for a type the client did not know. */
  readonly contentType: string
  readonly bytes: Uint8Array
}

/** A file to send: what it is, and its bytes as a stream. */
export interface AttachmentDownload {
  readonly attachment: AttachmentView
  readonly object: StoredObject
}

/** The most attachments one list holds. */
export const ATTACHMENTS_LIST_MAX = 500

/** Where every attachment object sits in the bucket. The orphan sweep lists under it. */
export const ATTACHMENT_KEY_PREFIX = 'attachments/'

/** The type stored for a file whose client declared none. */
export const UNKNOWN_CONTENT_TYPE = 'application/octet-stream'

export interface AttachmentServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly store: ObjectStore
  /** The largest file, in bytes (ATTACHMENT_MAX_BYTES). */
  readonly maxBytes: number
  readonly logger: Logger
  readonly now: () => Date
}

export interface AttachmentService {
  /** The attachments on a record the caller can see, oldest first. */
  readonly list: (caller: RecordCaller, workspaceSlug: string, recordId: string) => Promise<AttachmentOutcome<RecordAttachments>>
  /**
   * Whether the caller may add a file to the record now: it is reachable, they
   * may write there, its type takes files and it is not archived. Reads only.
   * The upload route asks before it reads a body; `upload` checks again.
   */
  readonly checkUpload: (caller: RecordCaller, workspaceSlug: string, recordId: string) => Promise<AttachmentOutcome<null>>
  /** Stores a file on a record. Editors and owners only. */
  readonly upload: (caller: RecordCaller, workspaceSlug: string, recordId: string, input: UploadAttachmentInput) => Promise<AttachmentOutcome<AttachmentView>>
  /** One attachment's bytes, for anyone who can see its record. */
  readonly download: (caller: RecordCaller, workspaceSlug: string, recordId: string, attachmentId: string) => Promise<AttachmentOutcome<AttachmentDownload>>
  /** Removes an attachment and its file. Editors and owners only. */
  readonly remove: (caller: RecordCaller, workspaceSlug: string, recordId: string, attachmentId: string) => Promise<AttachmentOutcome<null>>
}

/** A stored attachment whose object is missing from the store: the row and the bucket disagree. */
export class AttachmentObjectMissingError extends Error {
  override readonly name = 'AttachmentObjectMissingError'
}

function refused(refusal: AttachmentRefusal, issues: readonly RecordIssue[] = []): Refused {
  return { kind: 'refused', refusal, issues }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

function canWrite(role: WorkspaceRole): boolean {
  return role === 'owner' || role === 'editor'
}

/** The storage key for an attachment: ids only, so nothing a person typed reaches the bucket's paths. Pure. */
export function attachmentStorageKey(workspaceId: string, recordId: string, attachmentId: string): string {
  return `${ATTACHMENT_KEY_PREFIX}${workspaceId}/${recordId}/${attachmentId}`
}

const PATH_SEPARATOR = /[/\\]/u

/** The file name as stored: NFC and trimmed. Or the problem with it. Pure. */
export function checkFileName(raw: string): { readonly kind: 'ok'; readonly value: string } | { readonly kind: 'refused'; readonly issue: RecordIssue } {
  const name = raw.normalize('NFC').trim()
  const problem = (message: string) => ({ kind: 'refused', issue: { path: 'fileName', message } }) as const

  if (name.length === 0) {
    return problem('Name the file')
  }

  if (name.length > ATTACHMENT_FILE_NAME_MAX_CHARACTERS) {
    return problem(`Use a file name of at most ${ATTACHMENT_FILE_NAME_MAX_CHARACTERS} characters`)
  }

  if (hasInvisibleCharacter(name)) {
    return problem('Use visible characters only in the file name: no control, zero-width or text-direction characters')
  }

  if (PATH_SEPARATOR.test(name) || name === '.' || name === '..') {
    return problem('Use a file name with no slashes or backslashes')
  }

  return { kind: 'ok', value: name }
}

/** A media type: `type/subtype`, in the characters RFC 6838 allows. */
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,126}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/u

/**
 * The content type as stored: lowercase, with any parameters such as
 * `; charset=utf-8` dropped. A blank type, which a browser sends for a file
 * it does not know, is stored as `application/octet-stream`, which means
 * exactly that. Or the problem with it. Pure.
 */
export function checkContentType(raw: string): { readonly kind: 'ok'; readonly value: string } | { readonly kind: 'refused'; readonly issue: RecordIssue } {
  const [essence = ''] = raw.split(';')
  const type = essence.trim().toLowerCase()

  if (type === '') {
    return { kind: 'ok', value: UNKNOWN_CONTENT_TYPE }
  }

  if (type.length > ATTACHMENT_CONTENT_TYPE_MAX_CHARACTERS || !MEDIA_TYPE.test(type)) {
    return { kind: 'refused', issue: { path: 'contentType', message: 'Send a media type such as application/pdf' } }
  }

  return { kind: 'ok', value: type }
}

function viewOf(row: AttachmentRow, uploaderName: string | null): AttachmentView {
  return {
    id: row.id,
    recordId: row.recordId,
    fileName: row.fileName,
    contentType: row.contentType,
    sizeBytes: row.sizeBytes,
    sha256: row.sha256,
    createdAt: row.createdAt,
    uploader: { kind: row.actorKind, accountId: row.actorAccountId, name: uploaderName },
  }
}

interface Reached {
  readonly scope: WorkspaceScope
  readonly record: RecordRow
}

/** The record, if the caller can reach it, or why not. Writes need editor or owner in its workspace. */
async function reachRecord(
  db: DatabaseExecutor,
  registry: RecordTypeRegistry,
  caller: RecordCaller,
  target: { readonly workspaceSlug: string; readonly recordId: string },
  access: 'read' | 'write',
): Promise<AttachmentOutcome<Reached>> {
  if (!isStorableId(target.recordId)) {
    return refused('not_found')
  }

  const scope = await loadWorkspaceScope(db, caller.actor, editorOnlyStatusesOf(registry))
  const workspace = findReachableWorkspace(scope, target.workspaceSlug)

  if (workspace === null) {
    return refused('not_found')
  }

  if (access === 'write' && !canWrite(workspace.role)) {
    return refused('forbidden')
  }

  const record = await findRecord(db, scope, workspace.id, target.recordId)

  return record === null ? refused('not_found') : ok({ scope, record })
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createAttachmentService(dependencies: AttachmentServiceDependencies): AttachmentService {
  return {
    list: (caller, workspaceSlug, recordId) => listForRecord(dependencies, caller, workspaceSlug, recordId),
    checkUpload: async (caller, workspaceSlug, recordId) => {
      const reached = await uploadTarget(dependencies, caller, { workspaceSlug, recordId })

      return reached.kind === 'refused' ? reached : ok(null)
    },
    upload: (caller, workspaceSlug, recordId, input) => upload(dependencies, caller, { workspaceSlug, recordId }, input),
    download: (caller, workspaceSlug, recordId, attachmentId) => download(dependencies, caller, { workspaceSlug, recordId }, attachmentId),
    remove: (caller, workspaceSlug, recordId, attachmentId) => remove(dependencies, caller, { workspaceSlug, recordId }, attachmentId),
  }
}

interface OnRecord {
  readonly workspaceSlug: string
  readonly recordId: string
}

async function listForRecord(dependencies: AttachmentServiceDependencies, caller: RecordCaller, workspaceSlug: string, recordId: string): Promise<AttachmentOutcome<RecordAttachments>> {
  const { db, registry } = dependencies

  // One snapshot, so the record, its attachments and the caller's scope agree.
  return db.transaction(
    async (tx): Promise<AttachmentOutcome<RecordAttachments>> => {
      const reached = await reachRecord(tx, registry, caller, { workspaceSlug, recordId }, 'read')

      if (reached.kind === 'refused') {
        return reached
      }

      // One more than shown says whether the list was cut short.
      const rows = await listAttachments(tx, reached.value.scope, reached.value.record, ATTACHMENTS_LIST_MAX + 1)

      return ok({
        attachments: rows.slice(0, ATTACHMENTS_LIST_MAX).map((row) => viewOf(row.attachment, row.uploaderName)),
        truncated: rows.length > ATTACHMENTS_LIST_MAX,
      })
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

/** What an upload will store, after its checks. Pure. */
interface PreparedUpload {
  readonly fileName: string
  readonly contentType: string
  readonly bytes: Uint8Array
  readonly sha256: string
}

function prepareUpload(input: UploadAttachmentInput, maxBytes: number): AttachmentOutcome<PreparedUpload> {
  if (input.bytes.byteLength > maxBytes) {
    return refused('too_large', [{ path: 'file', message: `Attach a file of at most ${maxBytes} bytes` }])
  }

  const issues: RecordIssue[] = []
  const fileName = checkFileName(input.fileName)
  const contentType = checkContentType(input.contentType)

  if (fileName.kind === 'refused') {
    issues.push(fileName.issue)
  }

  if (contentType.kind === 'refused') {
    issues.push(contentType.issue)
  }

  if (input.bytes.byteLength === 0) {
    issues.push({ path: 'file', message: 'Attach a file that is not empty' })
  }

  if (fileName.kind === 'refused' || contentType.kind === 'refused' || issues.length > 0) {
    return refused('invalid_input', issues)
  }

  return ok({ fileName: fileName.value, contentType: contentType.value, bytes: input.bytes, sha256: createHash('sha256').update(input.bytes).digest('hex') })
}

/** The audit entry for an attachment: its record, and the file's size and type. Never its name (ADR-0023). */
function auditEntryFor(caller: RecordCaller, action: 'attachment.uploaded' | 'attachment.deleted', row: AttachmentRow) {
  return {
    action,
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: row.workspaceId,
    targetId: row.id,
    details: { recordId: row.recordId, sizeBytes: row.sizeBytes, contentType: row.contentType },
  }
}

/** What the log stream gets about an attachment write: ids and the size. Never the file name. */
function logFields(caller: RecordCaller, row: AttachmentRow): Readonly<Record<string, string | number>> {
  return { workspaceId: row.workspaceId, recordId: row.recordId, attachmentId: row.id, sizeBytes: row.sizeBytes, by: actorId(caller.actor) }
}

/**
 * Checks, inside a write's transaction, that the caller may still write in
 * the record's workspace and that the record is there and not archived. The
 * membership and the record are locked for share until commit, so a demotion
 * or an archive waits for the write, and one that committed first stops it.
 * Null when the write may go ahead.
 */
async function writeRefusal(tx: DatabaseExecutor, caller: RecordCaller, reached: Reached): Promise<AttachmentRefusal | null> {
  const role = await lockActorForShare(tx, reached.record.workspaceId, caller.actor)

  if (role === null) {
    return 'not_found'
  }

  if (!canWrite(role)) {
    return 'forbidden'
  }

  const locked = await lockAttachmentRecordForShare(tx, reached.scope, reached.record.workspaceId, reached.record.id)

  if (locked === null) {
    return 'not_found'
  }

  return locked.archivedAt === null ? null : 'archived'
}

/** Deletes an object the database no longer names, logging a failure for the sweep to finish. Never throws. */
async function deleteObjectOrLeaveToSweep(dependencies: AttachmentServiceDependencies, key: string, ids: Readonly<Record<string, string>>): Promise<void> {
  try {
    await dependencies.store.delete(key)
  } catch (error: unknown) {
    // Any failure of the store lands here: its errors have no common type. The object is harmless
    // without a row, since nothing serves it, and the orphan sweep deletes it later.
    dependencies.logger.error('attachments: object not deleted; the orphan sweep will remove it', { ...ids, error: safeErrorMessage(error) })
  }
}

type Committed = { readonly kind: 'written'; readonly row: AttachmentRow } | { readonly kind: 'refused'; readonly refusal: AttachmentRefusal }

/** The row an upload will insert, before its transaction. */
type NewAttachment = Parameters<typeof insertAttachment>[1]

/**
 * The upload's transaction: the write checks again with locks, then the row
 * and its audit entry. A refusal writes nothing.
 */
async function commitUpload(dependencies: AttachmentServiceDependencies, caller: RecordCaller, reached: Reached, values: NewAttachment): Promise<Committed> {
  return dependencies.db.transaction(async (tx): Promise<Committed> => {
    const denied = await writeRefusal(tx, caller, reached)

    if (denied !== null) {
      return { kind: 'refused', refusal: denied }
    }

    const row = await insertAttachment(tx, values)

    await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, 'attachment.uploaded', row))
    return { kind: 'written', row }
  })
}

/**
 * Removes the object of an upload whose transaction threw. A throw can come
 * after the commit reached the database, such as a dropped connection, so
 * the object is deleted only once a read shows no row names it. If that read
 * fails too, the object stays for the orphan sweep, which makes the same check.
 */
async function cleanUpAfterFailedCommit(dependencies: AttachmentServiceDependencies, storageKey: string, ids: Readonly<Record<string, string>>): Promise<void> {
  let named: ReadonlySet<string>

  try {
    named = await listNamedStorageKeys(dependencies.db, [storageKey])
  } catch (error: unknown) {
    // Any database failure lands here: the commit's outcome stays unknown, so the object is left for the sweep.
    dependencies.logger.error('attachments: could not check an upload that failed; the orphan sweep will decide', { ...ids, error: safeErrorMessage(error) })
    return
  }

  if (!named.has(storageKey)) {
    await deleteObjectOrLeaveToSweep(dependencies, storageKey, ids)
  }
}

/**
 * The record an upload goes to, if the caller may add a file to it now. The
 * write checks run again inside the transaction.
 */
async function uploadTarget(dependencies: AttachmentServiceDependencies, caller: RecordCaller, target: OnRecord): Promise<AttachmentOutcome<Reached>> {
  const reached = await reachRecord(dependencies.db, dependencies.registry, caller, target, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const { record } = reached.value
  const type = dependencies.registry.find(record.type)

  // A record of a type the registry no longer holds takes nothing new, like a type that says no.
  if (type === null || !acceptsAttachments(type)) {
    return refused('attachments_not_accepted')
  }

  if (record.archivedAt !== null) {
    return refused('archived')
  }

  if (writeRoute(caller, record.type) !== 'direct') {
    throw new Error(`Only direct writes exist until proposals (VEL-569); an attachment on record ${record.id} was routed elsewhere`)
  }

  return reached
}

async function upload(dependencies: AttachmentServiceDependencies, caller: RecordCaller, target: OnRecord, input: UploadAttachmentInput): Promise<AttachmentOutcome<AttachmentView>> {
  const { db, store, logger } = dependencies
  const prepared = prepareUpload(input, dependencies.maxBytes)

  if (prepared.kind === 'refused') {
    return prepared
  }

  const reached = await uploadTarget(dependencies, caller, target)

  if (reached.kind === 'refused') {
    return reached
  }

  const { record } = reached.value
  const id = randomUUID()
  const storageKey = attachmentStorageKey(record.workspaceId, record.id, id)
  const ids = { workspaceId: record.workspaceId, recordId: record.id, attachmentId: id }
  const file = prepared.value

  // The object first: a row must never name an object that is not there.
  await store.put(storageKey, { body: file.bytes, contentLength: file.bytes.byteLength, contentType: file.contentType })

  let committed: Committed

  try {
    committed = await commitUpload(dependencies, caller, reached.value, {
      id,
      workspaceId: record.workspaceId,
      recordId: record.id,
      fileName: file.fileName,
      contentType: file.contentType,
      sizeBytes: file.bytes.byteLength,
      sha256: file.sha256,
      storageKey,
      actorKind: caller.actor.kind,
      actorAccountId: accountIdOf(caller.actor),
      actorCredentialId: credentialIdOf(caller.actor),
      surface: caller.surface,
      createdAt: dependencies.now(),
    })
  } catch (error: unknown) {
    // Rethrown below: this only tidies up the object before the caller hears of the failure.
    await cleanUpAfterFailedCommit(dependencies, storageKey, ids)
    throw error
  }

  if (committed.kind === 'refused') {
    // Nothing committed, so no row names the object.
    await deleteObjectOrLeaveToSweep(dependencies, storageKey, ids)
    return refused(committed.refusal)
  }

  logger.info('attachments: uploaded', logFields(caller, committed.row))
  return ok(viewOf(committed.row, await findUploaderName(db, committed.row.actorAccountId)))
}

/** The attachment's row, read in one snapshot with the caller's reach, or why not. */
async function findReachableAttachment(dependencies: AttachmentServiceDependencies, caller: RecordCaller, target: OnRecord, attachmentId: string): Promise<AttachmentOutcome<AttachmentRow>> {
  return dependencies.db.transaction(
    async (tx): Promise<AttachmentOutcome<AttachmentRow>> => {
      const reached = await reachRecord(tx, dependencies.registry, caller, target, 'read')

      if (reached.kind === 'refused') {
        return reached
      }

      const row = await findAttachment(tx, reached.value.scope, reached.value.record, attachmentId)

      return row === null ? refused('not_found') : ok(row)
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  )
}

async function download(dependencies: AttachmentServiceDependencies, caller: RecordCaller, target: OnRecord, attachmentId: string): Promise<AttachmentOutcome<AttachmentDownload>> {
  const { db, store } = dependencies

  if (!isStorableId(attachmentId)) {
    return refused('not_found')
  }

  const found = await findReachableAttachment(dependencies, caller, target, attachmentId)

  if (found.kind === 'refused') {
    return found
  }

  const row = found.value
  const object = await store.get(row.storageKey)

  if (object === null) {
    // A remove that committed after the read above deletes the object next: the file is gone, not lost.
    const again = await findReachableAttachment(dependencies, caller, target, attachmentId)

    if (again.kind === 'refused') {
      return again
    }

    throw new AttachmentObjectMissingError(`Attachment ${row.id} on record ${row.recordId} has no object in the store`)
  }

  return ok({ attachment: viewOf(row, await findUploaderName(db, row.actorAccountId)), object })
}

async function remove(dependencies: AttachmentServiceDependencies, caller: RecordCaller, target: OnRecord, attachmentId: string): Promise<AttachmentOutcome<null>> {
  const { db, registry, logger } = dependencies

  if (!isStorableId(attachmentId)) {
    return refused('not_found')
  }

  const reached = await reachRecord(db, registry, caller, target, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, record } = reached.value

  // An archived record cannot be changed, its attachments included. Restore it first.
  if (record.archivedAt !== null) {
    return refused('archived')
  }

  if (writeRoute(caller, record.type) !== 'direct') {
    throw new Error(`Only direct writes exist until proposals (VEL-569); an attachment delete on record ${record.id} was routed elsewhere`)
  }

  const committed = await db.transaction(async (tx): Promise<Committed> => {
    const denied = await writeRefusal(tx, caller, reached.value)

    if (denied !== null) {
      return { kind: 'refused', refusal: denied }
    }

    const row = await deleteAttachmentFromRecord(tx, scope, { workspaceId: record.workspaceId, recordId: record.id, attachmentId })

    if (row === null) {
      return { kind: 'refused', refusal: 'not_found' }
    }

    await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, 'attachment.deleted', row))
    return { kind: 'written', row }
  })

  if (committed.kind === 'refused') {
    return refused(committed.refusal)
  }

  logger.info('attachments: deleted', logFields(caller, committed.row))
  // After the commit: a failure here leaves an object no row names, which the sweep removes.
  await deleteObjectOrLeaveToSweep(dependencies, committed.row.storageKey, { workspaceId: committed.row.workspaceId, recordId: committed.row.recordId, attachmentId: committed.row.id })
  return ok(null)
}
