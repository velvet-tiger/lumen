import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { actorId, auditActorOf, credentialIdOf } from '../actor.ts'
import type { Caller } from '../actor.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { isPlatformAdmin, lockPlatformAdminForShare } from '../auth/platformAdmins.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import { findIdempotencyKey } from '../db/idempotencyKeyReads.ts'
import { claimIdempotencyKey } from '../db/idempotencyKeyWrites.ts'
import { insertLinkChange } from '../db/linkChangeWrites.ts'
import { countLinksForPlatformAdmin, listLinksFromOthersForPlatformAdmin } from '../db/linkReads.ts'
import { hasChildPagesForPlatformAdmin } from '../db/pageTreeReads.ts'
import { insertPagePlacement } from '../db/pageTreeWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { findContractingEntitiesByKey } from '../db/contractingEntityReads.ts'
import { classifyRecordConstraint } from '../db/recordConstraints.ts'
import type { RecordConstraintContext } from '../db/recordConstraints.ts'
import {
  findOwnerCandidate,
  findRecord,
  findRecordForPlatformAdmin,
  isFieldPosition,
  listRecords,
  listRecordSummaries,
  ownsOtherRecords,
  RECORD_POSITION_TIME_PATTERN,
} from '../db/recordReads.ts'
import type { RecordFieldEquals, RecordPosition, RecordRow, RecordSort } from '../db/recordReads.ts'
import { deleteArchivedRecordAtRevision, insertRecord, lockRecordForUpdateForPlatformAdmin, updateRecordAtRevision } from '../db/recordWrites.ts'
import type { NewRecordRow, RecordChanges, RecordState } from '../db/recordWrites.ts'
import { findRevision } from '../db/revisionReads.ts'
import type { RevisionRow } from '../db/revisionReads.ts'
import { insertRevision } from '../db/revisionWrites.ts'
import { externalRefsForRevision, listExternalRefsOnRecords } from '../db/externalRefReads.ts'
import {
  findPersonIdByEmail,
  hasAccountWithEmail,
  listDirectoryPersonLinks,
  listDirectoryPersonNames,
  listDirectoryPersonNamesById,
  listOwnedRecords,
  namesPersonAsManager,
  namesPersonInFields,
} from '../db/personReads.ts'
import type { PersonFieldReference } from '../db/personReads.ts'
import { lockPersonDirectory } from '../db/personWrites.ts'
import { TAG_NAME_MAX_CHARACTERS } from '../db/schema/index.ts'
import { classifyTagConstraint } from '../db/tagConstraints.ts'
import { findTagByName, listTagsOnRecords } from '../db/tagReads.ts'
import { lockTagsForShare, replaceRecordTags } from '../db/tagWrites.ts'
import { lockActorForShare } from '../db/workspaceWrites.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import type { Logger } from '../logger.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { classificationSchema } from '../records/classification.ts'
import type { Classification } from '../records/classification.ts'
import { PERSON_PICKER_KEYWORD } from '../records/fieldWidgets.ts'
import { managerChainReaches } from '../records/personRules.ts'
import { serverInstance } from '../../instance/server/settings.ts'
import { PAGE_RECORD_TYPE } from '../records/pageType.ts'
import { missingProvenanceIssues, provenanceShape } from '../records/provenance.ts'
import type { Provenance } from '../records/provenance.ts'
import { bodyMissing, checkFields, defaultReviewDate, envelopeRefusal, RECORD_BODY_MAX_CHARACTERS, recordCheckIssues, toRecordIssues } from '../records/recordRules.ts'
import type { EnvelopeRefusal, RecordIssue } from '../records/recordRules.ts'
import { fieldSort, fieldSortKey, isRecordSort } from '../records/recordSorts.ts'
import { contractingEntityFields, editorOnlyStatusesOf, PERSON_RECORD_TYPE } from '../records/recordTypes.ts'
import type { RecordFields, RecordTypeDefinition, RecordTypeRegistry } from '../records/recordTypes.ts'
import { calendarDate } from '../records/reviewDate.ts'
import { recordSlugSchema, slugFromTitle } from '../records/slug.ts'
import { findTextProblem, isStorableId, multilineText, storableDateSchema, visibleNameSchema, visibleText } from '../records/textRules.ts'
import { isRealTime } from './audit.ts'
import { argumentsHash, idempotencyKeyCounts, idempotencyKeyExpiredBy, idempotencyKeySchema } from './idempotency.ts'
import { linkChangeRow } from './linkChangeRows.ts'
import { placePage } from './pagePlacement.ts'
import type { PlacementRefusal } from './pagePlacement.ts'
import {
  decodeRevisionCursor,
  readRevision,
  readRevisionPage,
  REVISION_CURSOR_MAX_CHARACTERS,
  REVISION_PAGE_LIMIT_DEFAULT,
  REVISION_NUMBER_MAX,
  REVISION_PAGE_LIMIT_MAX,
  revisionProvenance,
} from './revisionHistory.ts'
import type { ListRevisionsInput, RevisionPage, RevisionView } from './revisionHistory.ts'
import { runCancellable, throwIfCancelled } from './writeCancellation.ts'
import type { WriteOptions } from './writeCancellation.ts'
import { writeRoute } from './writeRoute.ts'

/**
 * The record engine (VEL-526): create, read, list, update, archive, restore
 * and hard-delete records of any type in the registry. Knows nothing about
 * HTTP: the REST routes (VEL-531) and the MCP tools (L2) call it.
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
 * Lists filter by type, status, owner, one tag and typed text or yes/no
 * fields, and sort by last update, title, review date or one of the type's
 * sortable date fields (ADR-0010), each with its own cursor.
 *
 * A field a type marks as holding a Person's id, such as a Vendor's
 * reviewer, must name a current Person in the person directory when it is set or
 * changed, as an owner must.
 *
 * A field a type marks as holding contracting entity keys, such as a
 * Vendor's contracting entities, must name current entries when a key is
 * added (ADR-0025). A key the record already held may be archived since.
 *
 * Tags are part of the envelope (ADR-0009): they change through create and
 * update, so a change of tags makes a revision, needs the expected revision,
 * and records `record.updated`. A record carries tags from its own
 * workspace only. A tag being added must not be archived; one the record
 * already has stays when it is archived. The workspace's tag list is its own
 * service (`services/tags.ts`).
 *
 * A Page is placed in its workspace's handbook tree in the same transaction
 * as its create: under `parentId`, last among its siblings, or last at the
 * top. Moves are the handbook service's (`services/handbook.ts`); an update
 * cannot change where a Page sits. A Page that is still a parent cannot be
 * hard-deleted.
 *
 * A record in a status its type keeps for editors, such as a draft Page, is
 * out of a viewer's reach on every read, through the workspace scope
 * (ADR-0011).
 *
 * Links are their own service (`services/links.ts`). A hard delete removes
 * every link touching the record and counts them in its audit entry. It
 * takes the record's tags off too.
 *
 * Every write that changes a record's revision keeps a full copy of the
 * record as it left it, in the same transaction (ADR-0013): create, update,
 * archive, restore, revert, and the handbook's move. Each write may say what
 * it did (`summary`) and what it was based on (`sources`); a write from MCP
 * must say both, or it is refused as `provenance_required`. History reads
 * follow the record's own reach, and a viewer does not see revisions made
 * while the record was in an editor-only status, such as a draft.
 *
 * A revert copies an earlier revision's content back as a new revision:
 * title, slug, status, owner, body, fields, classification, review date and
 * tags. It runs through the same checks as an update. It leaves the archive
 * state, links and a Page's place in the tree as they are.
 *
 * Create, update and archive take an abort signal. One that has aborted by
 * the time the write is about to commit rolls it back, and the write answers
 * `cancelled` (`writeCancellation.ts`). `createIdempotent` takes an
 * idempotency key from an API key: the same create sent again within 24 hours
 * answers with the record it made, and makes nothing (ADR-0018).
 */

/**
 * Who is acting, and from which surface. A signed-in person, or a workspace API
 * key (VEL-542). A key reaches only its own workspace, through the scope.
 */
export type RecordCaller = Caller

export type RecordRefusal =
  /** No such workspace or record, or one the caller cannot reach. Hard delete: also a caller who is not a platform admin. */
  | 'not_found'
  /** The caller is a viewer in the workspace. */
  | 'forbidden'
  /** The input has the wrong shape. `issues` says where. */
  | 'invalid_input'
  /** A revert to a revision whose content a platform admin removed (VEL-578). */
  | 'revision_redacted'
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
  /** A Person is written outside the person directory workspace. */
  | 'person_outside_company'
  /** Another Person has this work email. */
  | 'email_taken'
  /** The manager is not a current Person in the person directory. */
  | 'manager_invalid'
  /** The manager chain would loop back to this Person, or a Person would manage themselves. */
  | 'manager_cycle'
  /** Hard delete: another Person still names this one as manager. */
  | 'manager_in_use'
  /** Hard delete: a record of another type names this Person in a Person field, such as a Vendor's reviewer. */
  | 'person_field_in_use'
  /** The type needs a body, and the body is empty. */
  | 'body_required'
  /** A Page's parent is not a current Page in the same workspace. */
  | 'invalid_parent'
  /** Hard delete: other Pages sit under this one. Move them first. */
  | 'page_has_children'
  /** The body or the fields are over their size limit. `issues` says which. */
  | 'too_large'
  /** The fields break the type's schema. `issues` says where. */
  | 'invalid_fields'
  /** Not a `YYYY-MM-DD` date. */
  | 'invalid_review_by'
  /** A tag is not one of the workspace's, or one being added is archived. A list: no tag has the name asked for. */
  | 'tag_invalid'
  /** An archived record cannot be changed. Restore it first. */
  | 'archived'
  | 'already_archived'
  /** Restore and hard delete need an archived record. */
  | 'not_archived'
  | 'invalid_cursor'
  /** A write from a surface that needs a summary and sources (MCP) left one out (decision 63). */
  | 'provenance_required'
  /** A revert to the revision the record is at now: there is nothing to restore. */
  | 'no_change'
  /** The write's signal aborted before it committed. Nothing was written. */
  | 'cancelled'
  /** The idempotency key was used in the last 24 hours for another create, or with other arguments. */
  | 'idempotency_key_reused'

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
  /** By name, ignoring case. */
  readonly tags: readonly RecordTagView[]
}

/** A tag on a record. An archived tag stays on the records that have it. */
export interface RecordTagView {
  readonly id: string
  readonly name: string
  readonly archived: boolean
}

/** The most tags one record may carry. */
export const RECORD_TAGS_MAX = 20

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
  /**
   * The external references on each record whose type declares any, by
   * record id, from the stored snapshot (ADR-0026). A record of such a type
   * with none has an empty list. A record of another type is not here.
   */
  readonly externalRefs: ReadonlyMap<string, readonly ExternalRefBadge[]>
}

/** What a list row shows of one external reference: its kind, the item's name, and whether it is gone. */
export interface ExternalRefBadge {
  readonly provider: string
  readonly objectType: string
  readonly displayName: string
  readonly gone: boolean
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
  /** Current tags of the record's workspace, at most RECORD_TAGS_MAX, each once. None when left out. */
  readonly tagIds?: readonly string[]
  /** Pages only: the current Page in the same workspace it sits under. Null or left out: the top of the handbook. */
  readonly parentId?: string | null
  /** What the change does, for its revision. Needed from MCP. */
  readonly summary?: string
  /** What the change was based on: URLs, file paths or ticket ids. At least one needed from MCP. */
  readonly sources?: readonly string[]
}

/** Only what is given changes. `fields` and `tagIds` each replace the whole. */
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
  /** Tags of the record's workspace. A tag being added must not be archived; one the record has may stay. */
  readonly tagIds?: readonly string[]
}

export interface UpdateRecordInput extends Provenance {
  readonly expectedRevision: number
  readonly changes: RecordChangeInput
}

export interface RevisionInput extends Provenance {
  readonly expectedRevision: number
}

/** A revert: the revision to restore, based on the record's current revision. */
export interface RevertRecordInput extends Provenance {
  readonly expectedRevision: number
  readonly toRevision: number
}

export interface ListRecordsInput {
  readonly type?: string
  /**
   * Only records whose title holds this text, ignoring case. Trimmed first,
   * and refused when nothing is left. `%`, `_` and `\` match themselves.
   */
  readonly title?: string
  readonly status?: string
  /** Only records this Person owns. */
  readonly ownerId?: string
  /** Only records with this tag, by id. A tag the workspace does not have matches nothing, like an unknown owner. */
  readonly tag?: string
  /**
   * Only records with this tag, by name, ignoring case, archived tags
   * included. Not with `tag`. A name the workspace has no tag for is refused
   * as `tag_invalid`, since an agent that guessed a name needs to know it
   * guessed wrong (decision 84).
   */
  readonly tagName?: string
  /**
   * Typed fields that must equal these values, compared as text. Needs
   * `type`, and each key must be a top-level string or boolean field of it.
   */
  readonly fields?: Readonly<Record<string, string>>
  /**
   * Left out: the type's default sort when `type` is given, else `updated`.
   * A field sort, `field:<key>`, needs `type`, and the key must be one of the
   * type's sortable date fields. A cursor must come from a page in the same
   * order, the default included.
   */
  readonly sort?: RecordSort
  readonly includeArchived?: boolean
  /**
   * With `type` and no `status`, the type's hidden statuses are left out
   * (decision 46). True brings them back, and is refused without `type`.
   */
  readonly includeHidden?: boolean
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
 * over. Past this, the picker needs search (VEL-538).
 */
export const OWNER_CANDIDATES_MAX = 1_000

/** The most owner ids one `ownerNames` call takes: one page of records. */
export const OWNER_NAMES_MAX = 100

/** The most owned records a Person's page lists. Past this, the page says the list is cut short. */
export const OWNED_RECORDS_MAX = 500

/** A record a Person owns, as their page lists it. Only what the viewer may see. */
export interface OwnedRecordView {
  readonly id: string
  readonly workspace: { readonly id: string; readonly slug: string; readonly name: string }
  readonly type: string
  readonly title: string
  readonly status: string
  readonly reviewBy: string | null
}

/** A Person's page: the Person, the current records they own in every workspace the viewer reaches, and whether a platform account signs in with their address. */
export interface PersonPage {
  readonly person: RecordView
  readonly owned: readonly OwnedRecordView[]
  /** True when more records are owned than `owned` holds. */
  readonly ownedTruncated: boolean
  readonly hasAccount: boolean
}

/** The most records one page holds. */
export const RECORD_PAGE_LIMIT_MAX = 100

/** A page's size when the caller names none. */
export const RECORD_PAGE_LIMIT_DEFAULT = 50

/** A create with an idempotency key (ADR-0018). */
export interface IdempotentCreateOptions extends WriteOptions {
  /** 1 to 200 characters, chosen by the caller. Matched exactly, for the caller's own credential. */
  readonly idempotencyKey: string
}

/** What a create with an idempotency key answers: the record, and whether an earlier create with the key made it. */
export interface CreatedRecord {
  readonly record: RecordView
  /** True when the key had been used: nothing was written, and `record` is the record that create made, as it is now. */
  readonly replayed: boolean
}

export interface RecordServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly logger: Logger
  readonly now: () => Date
}

export interface RecordService {
  readonly create: (caller: RecordCaller, workspaceSlug: string, input: CreateRecordInput, options?: WriteOptions) => Promise<RecordOutcome<RecordView>>
  /**
   * A create keyed by the caller: the same key with the same arguments within
   * 24 hours answers with the record it made, as the caller can see it now,
   * and writes nothing. The same key with other arguments is refused as
   * `idempotency_key_reused`. API keys only, for now (VEL-531).
   */
  readonly createIdempotent: (
    caller: RecordCaller,
    workspaceSlug: string,
    input: CreateRecordInput,
    options: IdempotentCreateOptions,
  ) => Promise<RecordOutcome<CreatedRecord>>
  readonly get: (caller: RecordCaller, workspaceSlug: string, recordId: string) => Promise<RecordOutcome<RecordView>>
  /** In the type's default order, or most recently updated first with no type, unless `sort` says otherwise. Archived records only with `includeArchived`. */
  readonly list: (caller: RecordCaller, workspaceSlug: string, input: ListRecordsInput) => Promise<RecordOutcome<RecordPage>>
  /**
   * Every current Person in the person directory, by name, for a caller who reaches any
   * workspace. For choosing an owner. Names only: a full Person record needs
   * membership of the person directory (`getPerson`).
   */
  readonly listOwnerCandidates: (caller: RecordCaller) => Promise<readonly OwnerCandidateView[]>
  /**
   * The names of these owners, by id, as the record page shows them: the
   * title of a Person the caller can read, archived or not, and otherwise a
   * current Person's name, which every member may see (decision 31). An id
   * with neither is left out. At most OWNER_NAMES_MAX ids.
   */
  readonly ownerNames: (caller: RecordCaller, ownerIds: readonly string[]) => Promise<ReadonlyMap<string, string>>
  /** A Person's record with what they own and whether they have an account. Members of the person directory only; anyone else gets `not_found`. */
  readonly getPerson: (caller: RecordCaller, recordId: string) => Promise<RecordOutcome<PersonPage>>
  readonly update: (
    caller: RecordCaller,
    workspaceSlug: string,
    recordId: string,
    input: UpdateRecordInput,
    options?: WriteOptions,
  ) => Promise<RecordWriteOutcome<RecordView>>
  readonly archive: (
    caller: RecordCaller,
    workspaceSlug: string,
    recordId: string,
    input: RevisionInput,
    options?: WriteOptions,
  ) => Promise<RecordWriteOutcome<RecordView>>
  readonly restore: (
    caller: RecordCaller,
    workspaceSlug: string,
    recordId: string,
    input: RevisionInput,
  ) => Promise<RecordWriteOutcome<RecordView>>
  /** Editors and owners only, and not on an archived record. Makes a new revision with an earlier one's content. */
  readonly revert: (
    caller: RecordCaller,
    workspaceSlug: string,
    recordId: string,
    input: RevertRecordInput,
  ) => Promise<RecordWriteOutcome<RecordView>>
  /** The record's revisions the caller may see, newest first, with a count of those they may not. Reach as for reading the record. */
  readonly listRevisions: (caller: RecordCaller, workspaceSlug: string, recordId: string, input: ListRevisionsInput) => Promise<RecordOutcome<RevisionPage>>
  /** One revision in full. One the caller may not see is `not_found`, like one that does not exist. */
  readonly getRevision: (caller: RecordCaller, workspaceSlug: string, recordId: string, revision: number) => Promise<RecordOutcome<RevisionView>>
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
const titleSchema = visibleText(z.string().trim().min(1).max(RECORD_TITLE_MAX_CHARACTERS))
const idSchema = z.string().min(1).max(ID_MAX_CHARACTERS)
const reviewBySchema = storableDateSchema.nullable()
const revisionSchema = z.number().int().min(1).max(REVISION_NUMBER_MAX)
const bodySchema = multilineText(z.string().max(RECORD_BODY_MAX_CHARACTERS))
const tagIdsSchema = z
  .array(idSchema)
  .max(RECORD_TAGS_MAX, { message: `A record can have at most ${RECORD_TAGS_MAX} tags` })
  .refine((ids) => new Set(ids).size === ids.length, { message: 'Name each tag once' })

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
    tagIds: tagIdsSchema.optional(),
    parentId: idSchema.nullable().optional(),
    ...provenanceShape,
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
    tagIds: tagIdsSchema.optional(),
  })
  .strict()
  .refine((changes) => Object.values(changes).some((value) => value !== undefined), { message: 'Name at least one change' })

const updateInputSchema = z.object({ expectedRevision: revisionSchema, changes: changesSchema, ...provenanceShape }).strict()
const revisionInputSchema = z.object({ expectedRevision: revisionSchema, ...provenanceShape }).strict()
const revertInputSchema = z.object({ expectedRevision: revisionSchema, toRevision: revisionSchema, ...provenanceShape }).strict()
const listRevisionsInputSchema = z
  .object({
    cursor: z.string().min(1).max(REVISION_CURSOR_MAX_CHARACTERS).optional(),
    limit: z.number().int().min(1).max(REVISION_PAGE_LIMIT_MAX).optional(),
  })
  .strict()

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
    title: z.string().trim().min(1).max(RECORD_TITLE_MAX_CHARACTERS).optional(),
    status: z.string().min(1).max(100).optional(),
    ownerId: idSchema.optional(),
    tag: idSchema.optional(),
    tagName: visibleNameSchema(TAG_NAME_MAX_CHARACTERS).optional(),
    fields: z
      .record(fieldKeySchema, z.string().max(500))
      .refine((fields) => Object.keys(fields).length <= FIELD_FILTERS_MAX, { message: `Filter on at most ${FIELD_FILTERS_MAX} fields` })
      .optional(),
    sort: z.string().max(120).refine(isRecordSort, { message: 'Use a built-in sort or field:<name>' }).optional(),
    includeArchived: z.boolean().optional(),
    includeHidden: z.boolean().optional(),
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

/**
 * Refuses a write from a surface that needs a summary and sources, such as
 * MCP, when it left either out (decision 63). Null when it may go ahead. Pure.
 */
function provenanceRefusal(caller: RecordCaller, provenance: Provenance): Refused | null {
  const issues = missingProvenanceIssues(caller.surface, provenance)

  return issues.length === 0 ? null : refused('provenance_required', issues)
}

function canWrite(role: WorkspaceRole): boolean {
  return role === 'owner' || role === 'editor'
}

interface Reached {
  readonly scope: WorkspaceScope
  readonly workspace: ScopedWorkspace
}

/** The workspace, if the caller can reach it, or why not. Writes need editor or owner. */
async function reach(
  dependencies: Pick<RecordServiceDependencies, 'db' | 'registry'>,
  caller: RecordCaller,
  workspaceSlug: string,
  access: 'read' | 'write',
): Promise<RecordOutcome<Reached>> {
  const scope = await loadWorkspaceScope(dependencies.db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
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
function toView(registry: RecordTypeRegistry, row: RecordRow, tags: readonly RecordTagView[]): RecordView {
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

  return { ...row, fields: fields.data, classification, tags }
}

/** The tags on each of these records, through the caller's scope. A record with none is missing from the map. */
async function tagsOnRecords(db: DatabaseExecutor, scope: WorkspaceScope, recordIds: readonly string[]): Promise<ReadonlyMap<string, readonly RecordTagView[]>> {
  const byRecord = new Map<string, RecordTagView[]>()

  for (const row of await listTagsOnRecords(db, scope, recordIds)) {
    byRecord.set(row.recordId, [...(byRecord.get(row.recordId) ?? []), { id: row.id, name: row.name, archived: row.archivedAt !== null }])
  }

  return byRecord
}

/** Stored rows as callers see them, with their tags read through the caller's scope. */
async function toViews(db: DatabaseExecutor, registry: RecordTypeRegistry, scope: WorkspaceScope, rows: readonly RecordRow[]): Promise<readonly RecordView[]> {
  const tags = await tagsOnRecords(db, scope, rows.map((row) => row.id))

  return rows.map((row) => toView(registry, row, tags.get(row.id) ?? []))
}

/** One stored row as the caller sees it. */
async function toViewOf(db: DatabaseExecutor, registry: RecordTypeRegistry, scope: WorkspaceScope, row: RecordRow): Promise<RecordView> {
  const [view] = await toViews(db, registry, scope, [row])

  if (view === undefined) {
    throw new Error(`Record ${row.id} gave no view`)
  }

  return view
}

/**
 * Checks, inside a record write's transaction, the tags it will set. Each
 * must be a tag of the record's workspace; one being added must not be
 * archived, while one in `kept` (the record has it now) may be. Each is
 * locked for share until commit, so an archive or delete of one waits for
 * the write, and one that committed first stops it. Null when they may be set.
 */
async function tagsRefusal(
  tx: DatabaseExecutor,
  scope: WorkspaceScope,
  workspaceId: string,
  tagIds: readonly string[],
  kept: ReadonlySet<string>,
): Promise<RecordRefusal | null> {
  const locked = await lockTagsForShare(tx, scope, workspaceId, tagIds)

  if (locked.length !== tagIds.length) {
    return 'tag_invalid'
  }

  return locked.some((tag) => tag.archivedAt !== null && !kept.has(tag.id)) ? 'tag_invalid' : null
}

/** Why the owner may not own a record, or null when it may. Only a current Person in the person directory can own (plan §3, §4). */
async function ownerRefusal(db: Database, ownerId: string | null): Promise<RecordRefusal | null> {
  if (ownerId === null) {
    return null
  }

  const candidate = await findOwnerCandidate(db, ownerId)

  const isCurrentPerson = candidate?.type === PERSON_RECORD_TYPE && candidate.archivedAt === null

  return isCurrentPerson && candidate.workspaceSlug === serverInstance.personDirectory.slug ? null : 'invalid_owner'
}

const propertySchema = z.object({ type: z.string().optional() })
const fieldsObjectSchema = z.object({ properties: z.record(z.string(), z.unknown()) })
const personPickerSchema = z.object({ type: z.literal('string'), [PERSON_PICKER_KEYWORD]: z.literal(true) })

/**
 * The top-level fields a type marks as holding a Person's id, such as a
 * Vendor's reviewer. The Person type's own manager is left out: it has a
 * stricter rule, checked under the directory's lock (`managerRefusal`).
 */
function personFieldKeys(definition: RecordTypeDefinition): readonly string[] {
  const cached = personFieldKeysByType.get(definition)

  if (cached !== undefined) {
    return cached
  }

  const keys = definition.name === PERSON_RECORD_TYPE ? [] : readPersonFieldKeys(definition)

  personFieldKeysByType.set(definition, keys)
  return keys
}

/** Definitions are fixed once declared, so their Person fields are worked out once each. */
const personFieldKeysByType = new WeakMap<RecordTypeDefinition, readonly string[]>()

function readPersonFieldKeys(definition: RecordTypeDefinition): readonly string[] {
  const schema = fieldsObjectSchema.parse(z.toJSONSchema(definition.fields, { io: 'input', unrepresentable: 'throw' }))

  return Object.entries(schema.properties)
    .filter(([, property]) => personPickerSchema.safeParse(property).success)
    .map(([key]) => key)
}

/** Every type's Person fields, for a Person's hard delete. */
function personFieldReferences(registry: RecordTypeRegistry): readonly PersonFieldReference[] {
  return registry.types.flatMap((definition) => personFieldKeys(definition).map((key) => ({ type: definition.name, key })))
}

/**
 * Issues with the Person fields of `fields`: each must name a current Person
 * in the person directory, as an owner must. A value the record already held is not
 * checked again, so editing other fields never fails on a Person who has
 * since left. Reads only.
 */
async function personFieldIssues(
  db: Database,
  definition: RecordTypeDefinition,
  fields: RecordFields,
  before: RecordFields | null,
): Promise<readonly RecordIssue[]> {
  const issues: RecordIssue[] = []

  for (const key of personFieldKeys(definition)) {
    const value = stringValue(fields[key])

    if (value !== null && value !== stringValue(before?.[key]) && (await ownerRefusal(db, value)) !== null) {
      issues.push({ path: `fields.${key}`, message: `Choose a current Person in the ${serverInstance.personDirectory.name} workspace` })
    }
  }

  return issues
}

/**
 * The keys a contracting entity field holds, with the path of each under
 * `fields`: each item of a list, or the one key of a single field (VEL-608).
 * Anything that is not text is left out. Pure.
 */
function contractingEntityValues(fields: RecordFields | null, key: string): readonly { readonly path: string; readonly value: string }[] {
  const value = fields?.[key]

  if (typeof value === 'string') {
    return [{ path: `fields.${key}`, value }]
  }

  return Array.isArray(value) ? value.flatMap((item, index) => (typeof item === 'string' ? [{ path: `fields.${key}.${index}`, value: item }] : [])) : []
}

/**
 * Issues with the contracting entity fields of `fields` (ADR-0025): a key
 * new to the field must name a current entry. A key the field already held
 * may name an archived one, so editing other fields never fails on an entry
 * archived since. Reads only.
 */
async function contractingEntityFieldIssues(
  db: Database,
  definition: RecordTypeDefinition,
  fields: RecordFields,
  before: RecordFields | null,
): Promise<readonly RecordIssue[]> {
  const added = contractingEntityFields(definition).flatMap(({ key }) => {
    const held = new Set(contractingEntityValues(before, key).map((entry) => entry.value))

    return contractingEntityValues(fields, key).filter((entry) => !held.has(entry.value))
  })

  if (added.length === 0) {
    return []
  }

  const rows = await findContractingEntitiesByKey(db, [...new Set(added.map((entry) => entry.value))])
  const current = new Set(rows.filter((row) => row.archivedAt === null).map((row) => row.key))

  return added.filter((entry) => !current.has(entry.value)).map((entry) => ({ path: entry.path, message: 'Choose a current contracting entity' }))
}

/** Issues with the fields that name a Person or a contracting entity. Reads only. */
async function referenceFieldIssues(
  db: Database,
  definition: RecordTypeDefinition,
  fields: RecordFields,
  before: RecordFields | null,
): Promise<readonly RecordIssue[]> {
  return [...(await personFieldIssues(db, definition, fields, before)), ...(await contractingEntityFieldIssues(db, definition, fields, before))]
}

/** What a Person write sets, for the database rules. `before` is what the Person held, or null for a new one. */
interface PersonWrite {
  readonly workspaceSlug: string
  readonly recordId: string
  readonly fields: RecordFields
  readonly before: PersonValues | null
}

interface PersonValues {
  readonly email: string | null
  readonly manager: string | null
}

function stringValue(value: RecordFields[string]): string | null {
  return typeof value === 'string' ? value : null
}

function personValuesOf(fields: RecordFields): PersonValues {
  return { email: stringValue(fields.email), manager: stringValue(fields.manager) }
}

/** The Person write a create makes, or null for any other type. */
function personWriteForCreate(workspaceSlug: string, definition: RecordTypeDefinition, created: { readonly row: NewRecordRow; readonly fields: RecordFields }): PersonWrite | null {
  if (definition.name !== PERSON_RECORD_TYPE) {
    return null
  }

  return { workspaceSlug, recordId: created.row.id, fields: created.fields, before: null }
}

/** The Person write a change makes, or null for a record of any other type. `fields` are the record's fields after the change. */
function personWriteFor(target: ChangeTarget, fields: RecordFields): PersonWrite | null {
  if (target.view.type !== PERSON_RECORD_TYPE) {
    return null
  }

  return { workspaceSlug: target.reached.workspace.slug, recordId: target.view.id, fields, before: personValuesOf(target.view.fields) }
}

/**
 * The Person rules that read the database (plan §3, §5.3), checked under the
 * directory's lock. Null for any other type. A Person's address and manager
 * are checked only when they change, so editing other fields never fails on
 * an old value.
 */
async function personWriteRefusal(tx: DatabaseExecutor, write: PersonWrite | 'lock' | null): Promise<RecordRefusal | null> {
  if (write === null) {
    return null
  }

  await lockPersonDirectory(tx)
  return write === 'lock' ? null : personRefusal(tx, write)
}

async function personRefusal(db: DatabaseExecutor, write: PersonWrite): Promise<RecordRefusal | null> {
  if (write.workspaceSlug !== serverInstance.personDirectory.slug) {
    return 'person_outside_company'
  }

  // The schema requires a work email, so every Person has one. A value that is not text is left to the schema.
  const email = stringValue(write.fields.email)

  if (email !== null && email !== write.before?.email && (await findPersonIdByEmail(db, email, write.recordId)) !== null) {
    return 'email_taken'
  }

  const manager = stringValue(write.fields.manager)

  if (manager !== null && manager !== write.before?.manager) {
    return managerRefusal(db, manager, write.recordId)
  }

  return null
}

/** Why `manager` may not manage `personId`, or null when it may: a current Person in the person directory, and no loop back. */
async function managerRefusal(db: DatabaseExecutor, manager: string, personId: string): Promise<RecordRefusal | null> {
  if (manager === personId) {
    return 'manager_cycle'
  }

  const links = await listDirectoryPersonLinks(db)
  const current = links.find((link) => link.id === manager)

  if (current === undefined || current.archived) {
    return 'manager_invalid'
  }

  const managers = new Map(links.map((link) => [link.id, link.manager]))

  return managerChainReaches(managers, manager, personId) ? 'manager_cycle' : null
}

/** What a write transaction gives back: what it wrote, or why it wrote nothing. */
type Committed<Value> = { readonly kind: 'written'; readonly value: Value } | { readonly kind: 'refused'; readonly refusal: RecordRefusal }

/** A record write's tag key violation: a tag went between the check and the insert. Null for anything else, which the write rethrows. Exported for its test. */
export function tagRefusalOf(error: unknown): 'tag_invalid' | null {
  return classifyTagConstraint(error, 'record') === 'tag_invalid' ? 'tag_invalid' : null
}

/** Runs a write, turning a known record or record-tag constraint violation into its refusal. Anything else is thrown. */
async function refusingOnConstraint<Value>(context: RecordConstraintContext, write: () => Promise<Committed<Value>>): Promise<Committed<Value>> {
  try {
    return await write()
  } catch (error: unknown) {
    const refusal = classifyRecordConstraint(error, context) ?? (context === 'write' ? tagRefusalOf(error) : null)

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
  const role = await lockActorForShare(tx, workspaceId, caller.actor)

  if (role === null) {
    return 'not_found'
  }

  return canWrite(role) ? null : 'forbidden'
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createRecordService(dependencies: RecordServiceDependencies): RecordService {
  return {
    create: (caller, workspaceSlug, input, options = {}) => createRecordWithoutKey(dependencies, caller, workspaceSlug, input, options),
    createIdempotent: (caller, workspaceSlug, input, options) => createRecordOnce(dependencies, caller, workspaceSlug, input, options),
    get: (caller, workspaceSlug, recordId) => getRecord(dependencies, caller, workspaceSlug, recordId),
    list: (caller, workspaceSlug, input) => listRecordPage(dependencies, caller, workspaceSlug, input),
    listOwnerCandidates: (caller) => listOwnerCandidates(dependencies, caller),
    getPerson: (caller, recordId) => getPerson(dependencies, caller, recordId),
    ownerNames: (caller, ownerIds) => ownerNames(dependencies, caller, ownerIds),
    update: (caller, workspaceSlug, recordId, input, options = {}) => updateRecord(dependencies, caller, workspaceSlug, recordId, input, options),
    revert: (caller, workspaceSlug, recordId, input) => revertRecord(dependencies, caller, workspaceSlug, recordId, input),
    listRevisions: (caller, workspaceSlug, recordId, input) => listRecordRevisions(dependencies, caller, workspaceSlug, recordId, input),
    getRevision: (caller, workspaceSlug, recordId, revision) => getRecordRevision(dependencies, caller, workspaceSlug, recordId, revision),
    archive: (caller, workspaceSlug, recordId, input, options = {}) =>
      moveRecord(dependencies, caller, { workspaceSlug, recordId, to: 'archived' }, input, options),
    restore: (caller, workspaceSlug, recordId, input) => moveRecord(dependencies, caller, { workspaceSlug, recordId, to: 'active' }, input, {}),
    hardDelete: (caller, recordId, input) => hardDeleteRecord(dependencies, caller, recordId, input),
  }
}

type CreateInput = z.infer<typeof createInputSchema>

/** What a new Page's create refuses for each placement problem. A new Page cannot be its own ancestor or need a sibling. */
const CREATE_PLACEMENT_REFUSALS: Readonly<Record<PlacementRefusal, RecordRefusal>> = {
  invalid_parent: 'invalid_parent',
  // Only a current Page can be a parent.
  archived_parent: 'invalid_parent',
  page_cycle: 'invalid_parent',
  not_a_sibling: 'invalid_input',
}

/** A new Page's key, last under `parentId`, or why it may not go there. Inside the create's transaction, under the tree lock. */
async function newPagePlacement(
  tx: DatabaseExecutor,
  scope: WorkspaceScope,
  row: NewRecordRow,
  parentId: string | null,
): Promise<{ readonly kind: 'placed'; readonly sortKey: string } | { readonly kind: 'refused'; readonly refusal: RecordRefusal }> {
  const placed = await placePage(tx, scope, { workspaceId: row.workspaceId, pageId: row.id, parentId, beforeId: null })

  return placed.kind === 'placed' ? placed : { kind: 'refused', refusal: CREATE_PLACEMENT_REFUSALS[placed.refusal] }
}

/** The row a create would insert, or why it may not. Reads only: the owner's type. */
async function prepareCreate(
  dependencies: RecordServiceDependencies,
  workspaceId: string,
  definition: RecordTypeDefinition,
  input: CreateInput,
): Promise<RecordOutcome<{ readonly row: NewRecordRow; readonly fields: RecordFields }>> {
  const slug = input.slug ?? slugFromTitle(input.title)

  if (slug === null) {
    return refused('slug_required')
  }

  const envelope = { status: input.status, classification: input.classification ?? null, ownerId: input.ownerId ?? null }
  const envelopeProblem = envelopeRefusal(definition, envelope)

  if (envelopeProblem !== null) {
    return refused(envelopeProblem)
  }

  if (bodyMissing(definition, input.body)) {
    return refused('body_required', [{ path: 'body', message: 'Write the page’s text' }])
  }

  const fields = checkFields(definition, input.fields)

  if (fields.kind === 'too_large') {
    return refused('too_large', [fields.issue])
  }

  if (fields.kind === 'invalid') {
    return refused('invalid_fields', fields.issues)
  }

  const now = dependencies.now()
  const recordIssues = recordCheckIssues(definition, { status: envelope.status, fields: fields.fields }, calendarDate(now))

  if (recordIssues.length > 0) {
    return refused('invalid_fields', recordIssues)
  }

  const ownerProblem = await ownerRefusal(dependencies.db, envelope.ownerId)

  if (ownerProblem !== null) {
    return refused(ownerProblem)
  }

  const referenceIssues = await referenceFieldIssues(dependencies.db, definition, fields.fields, null)

  if (referenceIssues.length > 0) {
    return refused('invalid_fields', referenceIssues)
  }

  const row: NewRecordRow = {
    id: randomUUID(),
    workspaceId,
    type: definition.name,
    title: input.title,
    slug,
    ...envelope,
    body: input.body,
    fields: fields.fields,
    reviewBy: input.reviewBy === undefined ? defaultReviewDate(definition, fields.fields, now) : input.reviewBy,
    revision: 1,
    createdAt: now,
    updatedAt: now,
  }

  return ok({ row, fields: fields.fields })
}

/** The idempotency key a create takes, for the credential that sent it. */
interface IdempotencyClaim {
  readonly credentialId: string
  readonly key: string
}

/** The one operation that takes a key now. */
const CREATE_OPERATION = 'record.create'

const IDEMPOTENCY_KEY_PATH = 'idempotencyKey'

/** What a create's key is matched on: the operation, the workspace and the arguments as parsed. Never the key itself. Pure. */
function createArgumentsHash(workspaceId: string, input: CreateInput): string {
  return argumentsHash({ operation: CREATE_OPERATION, workspaceId, input })
}

/** Another create took the key between this one's check and its claim. Rolls the create back; `createRecordOnce` then answers from the key. */
class IdempotencyKeyTakenError extends Error {
  override readonly name = 'IdempotencyKeyTakenError'
}

/** A create's answer, or `key_taken` when another create holds its key. */
type CreateAttempt = RecordOutcome<RecordView> | { readonly kind: 'key_taken' }

async function createRecordWithoutKey(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  input: CreateRecordInput,
  options: WriteOptions,
): Promise<RecordOutcome<RecordView>> {
  const attempt = await createRecord(dependencies, caller, workspaceSlug, input, { signal: options.signal, claim: null })

  // Only a create with a key can find its key taken.
  if (attempt.kind === 'key_taken') {
    throw new Error('A create without an idempotency key found its key taken')
  }

  return attempt
}

/**
 * A create with an idempotency key (ADR-0018). Answers from the key when it
 * counts; otherwise creates, taking the key in the same transaction. When a
 * concurrent create took the key first, answers from the key it took.
 */
async function createRecordOnce(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  input: CreateRecordInput,
  options: IdempotentCreateOptions,
): Promise<RecordOutcome<CreatedRecord>> {
  const key = idempotencyKeySchema.safeParse(options.idempotencyKey)

  if (!key.success) {
    return refused('invalid_input', toRecordIssues(key.error, IDEMPOTENCY_KEY_PATH))
  }

  // TODO(VEL-531): REST will take an Idempotency-Key header. A session has no credential id to key it by, so it needs one first.
  // An API key keys by its id; an OAuth grant by its connection's (ADR-0019).
  const credentialId = credentialIdOf(caller.actor)

  if (credentialId === null) {
    return refused('invalid_input', [{ path: IDEMPOTENCY_KEY_PATH, message: 'Only an API key or an MCP client can send an idempotency key for now' }])
  }

  // As in `createRecord`: a blank summary or source is refused as missing before the input's own checks.
  const unexplained = provenanceRefusal(caller, input)

  if (unexplained !== null) {
    return unexplained
  }

  const parsed = parseInput(createInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const claim: IdempotencyClaim = { credentialId, key: key.data }
  const earlier = await answerFromKey(dependencies, caller, workspaceSlug, claim, parsed.value)

  if (earlier !== null) {
    return earlier
  }

  const attempt = await createRecord(dependencies, caller, workspaceSlug, input, { signal: options.signal, claim })

  if (attempt.kind === 'ok') {
    return ok({ record: attempt.value, replayed: false })
  }

  if (attempt.kind === 'refused') {
    return attempt
  }

  // A concurrent create committed the key first. It counts now, so it answers.
  const taken = await answerFromKey(dependencies, caller, workspaceSlug, claim, parsed.value)

  if (taken === null) {
    throw new Error(`Idempotency key of credential ${claim.credentialId} was taken, then not found`)
  }

  return taken
}

/**
 * The answer an idempotency key gives, or null when it is unused or no longer
 * counts. The same create answers with the record it made, read now through
 * the caller's scope, so a record they can no longer reach is `not_found`.
 * Anything else with the key is `idempotency_key_reused`. Reads only.
 */
async function answerFromKey(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  claim: IdempotencyClaim,
  input: CreateInput,
): Promise<RecordOutcome<CreatedRecord> | null> {
  const row = await findIdempotencyKey(dependencies.db, claim.credentialId, claim.key)

  if (row === null || !idempotencyKeyCounts(row.createdAt, dependencies.now())) {
    return null
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  if (row.operation !== CREATE_OPERATION || row.argumentsHash !== createArgumentsHash(reached.value.workspace.id, input)) {
    return refused('idempotency_key_reused', [
      { path: IDEMPOTENCY_KEY_PATH, message: 'This key was used in the last 24 hours for a different create. Use a new key for a new create.' },
    ])
  }

  const record = await getRecord(dependencies, caller, workspaceSlug, row.recordId)

  return record.kind === 'ok' ? ok({ record: record.value, replayed: true }) : record
}

/** Takes the create's idempotency key inside its transaction, or throws `IdempotencyKeyTakenError` when another create holds it. */
async function claimCreateKey(tx: DatabaseExecutor, claim: IdempotencyClaim, row: NewRecordRow, input: CreateInput, now: Date): Promise<void> {
  const claimed = await claimIdempotencyKey(
    tx,
    {
      credentialId: claim.credentialId,
      key: claim.key,
      operation: CREATE_OPERATION,
      argumentsHash: createArgumentsHash(row.workspaceId, input),
      recordId: row.id,
      workspaceId: row.workspaceId,
      createdAt: now,
    },
    idempotencyKeyExpiredBy(now),
  )

  if (!claimed) {
    throw new IdempotencyKeyTakenError(`Idempotency key of credential ${claim.credentialId} is held by another create`)
  }
}

async function createRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  input: CreateRecordInput,
  options: { readonly signal: AbortSignal | undefined; readonly claim: IdempotencyClaim | null },
): Promise<CreateAttempt> {
  const { db, registry, logger } = dependencies
  // Before the input's own checks, so a blank summary or source from a surface that needs them is refused as missing, not as malformed.
  const unexplained = provenanceRefusal(caller, input)

  if (unexplained !== null) {
    return unexplained
  }

  const parsed = parseInput(createInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const definition = registry.find(parsed.value.type)

  if (definition === null) {
    return refused('unknown_type')
  }

  if (writeRoute(caller, definition.name) !== 'direct') {
    throw new Error(`Only direct writes exist until proposals (VEL-569); a create of ${definition.name} was routed elsewhere`)
  }

  if (parsed.value.parentId !== undefined && definition.name !== PAGE_RECORD_TYPE) {
    return refused('invalid_input', [{ path: 'parentId', message: 'Only a page sits in the handbook tree' }])
  }

  const prepared = await prepareCreate(dependencies, reached.value.workspace.id, definition, parsed.value)

  if (prepared.kind === 'refused') {
    return prepared
  }

  const { scope } = reached.value
  const tagIds = parsed.value.tagIds ?? []
  const write = (): Promise<Committed<RecordView>> =>
    refusingOnConstraint('write', () =>
      db.transaction(async (tx): Promise<Committed<RecordView>> => {
        const denied = await writeAccessRefusal(tx, caller, prepared.value.row.workspaceId)

        if (denied !== null) {
          return { kind: 'refused', refusal: denied }
        }

        const personProblem = await personWriteRefusal(tx, personWriteForCreate(reached.value.workspace.slug, definition, prepared.value))

        if (personProblem !== null) {
          return { kind: 'refused', refusal: personProblem }
        }

        const tagProblem = await tagsRefusal(tx, scope, prepared.value.row.workspaceId, tagIds, new Set())

        if (tagProblem !== null) {
          return { kind: 'refused', refusal: tagProblem }
        }

        const placement = definition.name === PAGE_RECORD_TYPE ? await newPagePlacement(tx, scope, prepared.value.row, parsed.value.parentId ?? null) : null

        if (placement?.kind === 'refused') {
          return placement
        }

        // After every check that answers a refusal, since a refusal commits, so a refused create never keeps its key.
        // Before the record's insert, so a concurrent create with the same key waits here rather than on the slug.
        if (options.claim !== null) {
          await claimCreateKey(tx, options.claim, prepared.value.row, parsed.value, dependencies.now())
        }

        const row = await insertRecord(tx, prepared.value.row)

        if (placement !== null) {
          await insertPagePlacement(tx, { workspaceId: row.workspaceId, pageId: row.id, parentId: parsed.value.parentId ?? null, sortKey: placement.sortKey })
        }

        await replaceRecordTags(tx, scope, { workspaceId: row.workspaceId, recordId: row.id }, tagIds)
        const view = await toViewOf(tx, registry, scope, row)

        // A new record has no external references yet.
        await insertRevision(tx, row, { tags: view.tags, externalRefs: [] }, revisionProvenance(caller, parsed.value))
        await recordAuditEntry(drizzleAuditWriter(tx), auditEntryFor(caller, 'record.created', row))
        throwIfCancelled(options.signal)
        return { kind: 'written', value: view }
      }),
    )

  let written: Committed<RecordView>

  try {
    written = await runCancellable(write, () => ({ kind: 'refused', refusal: 'cancelled' }))
  } catch (error: unknown) {
    if (!(error instanceof IdempotencyKeyTakenError)) {
      throw error
    }

    return { kind: 'key_taken' }
  }

  if (written.kind === 'refused') {
    return refused(written.refusal)
  }

  logger.info('records: created', logFields(caller, written.value))
  return ok(written.value)
}

/** The record writes that share one shape of details. A hard delete also counts its links (`deleteAuditEntryFor`). */
type RecordAction = 'record.created' | 'record.updated' | 'record.archived' | 'record.restored'

/**
 * The audit entry for a write: the type and the revision. Never the title,
 * the slug, the fields or the body. A slug is usually made from the title,
 * which can be a person's name, and the log is kept after a hard delete.
 * The target id names the record.
 */
function auditEntryFor(caller: RecordCaller, action: RecordAction, row: RecordRow) {
  return {
    action,
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: row.workspaceId,
    targetId: row.id,
    details: { type: row.type, revision: row.revision },
  }
}

/** The audit entry for a revert: as `auditEntryFor`, with the revision whose content it restored. */
function revertAuditEntryFor(caller: RecordCaller, row: RecordRow, revertedFrom: number) {
  return {
    action: 'record.reverted' as const,
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: row.workspaceId,
    targetId: row.id,
    details: { type: row.type, revision: row.revision, revertedFrom },
  }
}

/** The audit entry for a hard delete: as `auditEntryFor`, with the number of links the delete removed. */
function deleteAuditEntryFor(caller: RecordCaller, row: RecordRow, links: number) {
  return {
    action: 'record.deleted' as const,
    actor: auditActorOf(caller.actor),
    surface: caller.surface,
    workspaceId: row.workspaceId,
    targetId: row.id,
    details: { type: row.type, revision: row.revision, links },
  }
}

/** What the log stream gets about a write: ids, the type and the revision. */
function logFields(caller: RecordCaller, row: Pick<RecordRow, 'workspaceId' | 'id' | 'type' | 'revision'>): Readonly<Record<string, string | number>> {
  return { workspaceId: row.workspaceId, recordId: row.id, type: row.type, revision: row.revision, by: actorId(caller.actor) }
}

async function getRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  recordId: string,
): Promise<RecordOutcome<RecordView>> {
  if (!isStorableId(recordId)) {
    return refused('not_found')
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const row = await findRecord(dependencies.db, reached.value.scope, reached.value.workspace.id, recordId)

  return row === null ? refused('not_found') : ok(await toViewOf(dependencies.db, dependencies.registry, reached.value.scope, row))
}

const cursorSchema = z.discriminatedUnion('s', [
  z.object({ s: z.literal('updated'), t: z.string().regex(RECORD_POSITION_TIME_PATTERN), id: idSchema }).strict(),
  z.object({ s: z.literal('title'), v: z.string().min(1).max(RECORD_TITLE_MAX_CHARACTERS), id: idSchema }).strict(),
  z.object({ s: z.literal('review_by'), d: storableDateSchema.nullable(), id: idSchema }).strict(),
  // A field sort: `k` is the field, `d` its date on the last record.
  z.object({ s: z.literal('field'), k: fieldKeySchema, d: storableDateSchema.nullable(), id: idSchema }).strict(),
])

/**
 * An opaque cursor for a position. It holds the last record's sort value,
 * which for `title` is its title: the caller has just read that record. Pure.
 */
export function encodeRecordCursor(position: RecordPosition): string {
  return Buffer.from(JSON.stringify(cursorPayload(position))).toString('base64url')
}

function cursorPayload(position: RecordPosition): z.input<typeof cursorSchema> {
  if (isFieldPosition(position)) {
    const key = fieldSortKey(position.sort)

    // isFieldPosition has checked the sort names a field.
    if (key === null) {
      throw new Error(`encodeRecordCursor: "${position.sort}" names no field`)
    }

    return { s: 'field', k: key, d: position.value, id: position.id }
  }

  switch (position.sort) {
    case 'updated':
      return { s: position.sort, t: position.updatedAt, id: position.id }
    case 'title':
      return { s: position.sort, v: position.title, id: position.id }
    case 'review_by':
      return { s: position.sort, d: position.reviewBy, id: position.id }
  }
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
    case 'field':
      return { sort: fieldSort(parsed.data.k), value: parsed.data.d, id: parsed.data.id }
  }
}

/** JSON Schema types a field may have to be filtered on by equality. */
const FILTERABLE_FIELD_TYPES: ReadonlySet<string> = new Set(['string', 'boolean'])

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
): RecordOutcome<{ readonly fieldEquals: readonly RecordFieldEquals[]; readonly excludedStatuses: readonly string[] }> {
  const definition = input.type === undefined ? null : registry.find(input.type)

  if (input.type !== undefined && definition === null) {
    return refused('unknown_type')
  }

  if (definition !== null && input.status !== undefined && !definition.statuses.includes(input.status)) {
    return refused('invalid_status')
  }

  const sortField = input.sort === undefined ? null : fieldSortKey(input.sort)

  if (sortField !== null && !(definition?.sortableDateFields ?? []).includes(sortField)) {
    return refused('invalid_input', [
      {
        path: 'sort',
        message: definition === null ? 'Name a type to sort on one of its fields' : `"${sortField}" is not a sortable date field of ${definition.name}`,
      },
    ])
  }

  // Only true asks for anything: false with no type changes nothing, so it is accepted.
  if (input.includeHidden === true && definition === null) {
    return refused('invalid_input', [{ path: 'includeHidden', message: 'Name a type to show its hidden statuses' }])
  }

  // A status named in the filter is shown, hidden or not.
  const excludedStatuses = definition === null || input.status !== undefined || input.includeHidden === true ? [] : (definition.hiddenStatuses ?? [])

  if (input.fields === undefined || Object.keys(input.fields).length === 0) {
    return ok({ fieldEquals: [], excludedStatuses })
  }

  if (definition === null) {
    return refused('invalid_input', [{ path: 'fields', message: 'Name a type to filter on its fields' }])
  }

  const filters = fieldFilters(definition, input.fields)

  return filters.kind === 'ok' ? ok({ fieldEquals: filters.value, excludedStatuses }) : filters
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
  // With no sort named, a list of one type opens in that type's own order, as the UI does (ADR-0010).
  // An unknown type is refused below; until then it has the built-in default.
  const sort = parsed.value.sort ?? (type === undefined ? null : registry.find(type))?.defaultSort ?? 'updated'
  const limit = parsed.value.limit ?? RECORD_PAGE_LIMIT_DEFAULT
  const after = cursor === undefined ? null : decodeRecordCursor(cursor)

  // A cursor from a page in another order would start this one in the wrong place.
  if (cursor !== undefined && (after === null || after.sort !== sort)) {
    return refused('invalid_cursor')
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const filters = listFilters(registry, { ...parsed.value, sort })

  if (filters.kind === 'refused') {
    return filters
  }

  const tagId = await tagFilterOf(db, reached.value, parsed.value)

  if (tagId.kind === 'refused') {
    return tagId
  }

  // One more than asked for says whether there is a next page.
  const rows = await listRecords(db, reached.value.scope, reached.value.workspace.id, {
    type: type ?? null,
    titleContains: parsed.value.title ?? null,
    status: parsed.value.status ?? null,
    excludedStatuses: filters.value.excludedStatuses,
    ownerId: parsed.value.ownerId ?? null,
    tagId: tagId.value,
    fieldEquals: filters.value.fieldEquals,
    includeArchived: includeArchived ?? false,
    sort,
    after,
    limit: limit + 1,
  })
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  const records = await toViews(db, registry, reached.value.scope, page.map(({ row }) => row))

  return ok({
    records,
    nextCursor: rows.length > limit && last !== undefined ? encodeRecordCursor(last.position) : null,
    externalRefs: await externalRefBadges(db, registry, reached.value, records),
  })
}

/** The external references on the records whose type declares any, from the stored snapshot. Never calls a provider. */
async function externalRefBadges(
  db: DatabaseExecutor,
  registry: RecordTypeRegistry,
  reached: Reached,
  records: readonly RecordView[],
): Promise<ReadonlyMap<string, readonly ExternalRefBadge[]>> {
  const ids = records.filter((view) => (registry.find(view.type)?.externalRefs ?? []).length > 0).map((view) => view.id)
  const badges = new Map<string, ExternalRefBadge[]>(ids.map((id) => [id, []]))

  for (const row of await listExternalRefsOnRecords(db, reached.scope, reached.workspace.id, ids)) {
    badges.get(row.recordId)?.push({ provider: row.provider, objectType: row.objectType, displayName: row.displayName, gone: row.goneAt !== null })
  }

  return badges
}

/** The tag a list filters on, by id or by name, or null for none. A name must be one of the workspace's tags. */
async function tagFilterOf(
  db: Database,
  reached: Reached,
  input: { readonly tag?: string | undefined; readonly tagName?: string | undefined },
): Promise<RecordOutcome<string | null>> {
  if (input.tagName === undefined) {
    return ok(input.tag ?? null)
  }

  if (input.tag !== undefined) {
    return refused('invalid_input', [{ path: 'tagName', message: 'Name the tag by id or by name, not both' }])
  }

  const found = await findTagByName(db, reached.scope, reached.workspace.id, input.tagName)

  return found === null ? refused('tag_invalid', [{ path: 'tagName', message: `No tag named "${input.tagName}" in this workspace` }]) : ok(found.id)
}

async function ownerNames(dependencies: RecordServiceDependencies, caller: RecordCaller, ownerIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
  const ids = [...new Set(ownerIds)].filter(isStorableId)

  // A caller passes one page's owners. More is a bug in the caller, not a request to refuse.
  if (ids.length > OWNER_NAMES_MAX) {
    throw new Error(`ownerNames: ${ids.length} ids, more than ${OWNER_NAMES_MAX}`)
  }

  if (ids.length === 0) {
    return new Map()
  }

  const scope = await loadWorkspaceScope(dependencies.db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
  // Like a link's far end: what the scope reaches by its title, then a current Person's name for the rest.
  const readable = (await listRecordSummaries(dependencies.db, scope, ids)).filter((row) => row.type === PERSON_RECORD_TYPE)
  const names = new Map(readable.map((row) => [row.id, row.title]))
  const rest = ids.filter((id) => !names.has(id))

  for (const person of await listDirectoryPersonNamesById(dependencies.db, scope, rest)) {
    names.set(person.id, person.title)
  }

  return names
}

async function listOwnerCandidates(dependencies: RecordServiceDependencies, caller: RecordCaller): Promise<readonly OwnerCandidateView[]> {
  const scope = await loadWorkspaceScope(dependencies.db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
  const persons = await listDirectoryPersonNames(dependencies.db, scope, OWNER_CANDIDATES_MAX)

  return persons.map((person) => ({
    id: person.id,
    title: person.title,
    workspace: { id: person.workspaceId, slug: person.workspaceSlug, name: person.workspaceName },
  }))
}

/** A Person's record, what they own in the workspaces the caller reaches, and whether an account signs in with their address. */
async function getPerson(dependencies: RecordServiceDependencies, caller: RecordCaller, recordId: string): Promise<RecordOutcome<PersonPage>> {
  const { db, registry } = dependencies

  if (!isStorableId(recordId)) {
    return refused('not_found')
  }

  const reached = await reach(dependencies, caller, serverInstance.personDirectory.slug, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const row = await findRecord(db, reached.value.scope, reached.value.workspace.id, recordId)

  if (row === null || row.type !== PERSON_RECORD_TYPE) {
    return refused('not_found')
  }

  const person = await toViewOf(db, registry, reached.value.scope, row)
  const owned = await listOwnedRecords(db, reached.value.scope, person.id, OWNED_RECORDS_MAX + 1)
  const email = stringValue(person.fields.email)
  const hasAccount = email !== null && (await hasAccountWithEmail(db, email))

  return ok({
    person,
    owned: owned.slice(0, OWNED_RECORDS_MAX).map((record) => ({
      id: record.id,
      workspace: { id: record.workspaceId, slug: record.workspaceSlug, name: record.workspaceName },
      type: record.type,
      title: record.title,
      status: record.status,
      reviewBy: record.reviewBy,
    })),
    ownedTruncated: owned.length > OWNED_RECORDS_MAX,
    hasAccount,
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
  if (!isStorableId(recordId)) {
    return refused('not_found')
  }

  const reached = await reach(dependencies, caller, workspaceSlug, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const row = await findRecord(dependencies.db, reached.value.scope, reached.value.workspace.id, recordId)

  if (row === null) {
    return refused('not_found')
  }

  const view = await toViewOf(dependencies.db, dependencies.registry, reached.value.scope, row)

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
  change: {
    readonly target: ChangeTarget
    readonly state: RecordState
    readonly action: ChangeAction
    readonly changes: RecordChanges
    /** What the caller said about the change, for its revision. */
    readonly provenance: Provenance
    /** The Person rules for this change; `lock` to take the directory lock only; null for a record of another type. */
    readonly person: PersonWrite | 'lock' | null
    /** The tags the record will carry, replacing those it has; null to leave them. */
    readonly tagIds: readonly string[] | null
    /** Checked before the commit; an aborted one rolls the change back as `cancelled`. */
    readonly signal: AbortSignal | undefined
  },
): Promise<RecordWriteOutcome<RecordView>> {
  const { db, registry, logger } = dependencies
  const { reached, row, view } = change.target
  const revisionTarget = { workspaceId: reached.workspace.id, recordId: row.id, revision: row.revision, state: change.state }
  const recordTags = { workspaceId: reached.workspace.id, recordId: row.id }
  // The tags at the revision the change is based on. If the record is still at it when the update runs, they are its tags now:
  // every change of tags makes a revision.
  const kept = new Set(view.tags.map((tag) => tag.id))

  if (writeRoute(caller, row.type) !== 'direct') {
    throw new Error(`Only direct writes exist until proposals (VEL-569); a change to record ${row.id} was routed elsewhere`)
  }

  const write = (): Promise<Committed<RecordView | null>> =>
    refusingOnConstraint('write', () =>
      db.transaction(async (tx): Promise<Committed<RecordView | null>> => {
        const denied = await writeAccessRefusal(tx, caller, reached.workspace.id)

        if (denied !== null) {
          return { kind: 'refused', refusal: denied }
        }

        const personProblem = await personWriteRefusal(tx, change.person)

        if (personProblem !== null) {
          return { kind: 'refused', refusal: personProblem }
        }

        const tagProblem = change.tagIds === null ? null : await tagsRefusal(tx, reached.scope, reached.workspace.id, change.tagIds, kept)

        if (tagProblem !== null) {
          return { kind: 'refused', refusal: tagProblem }
        }

        const updated = await updateRecordAtRevision(tx, reached.scope, revisionTarget, change.changes)

        if (updated === null) {
          return { kind: 'written', value: null }
        }

        if (change.tagIds !== null) {
          await replaceRecordTags(tx, reached.scope, recordTags, change.tagIds)
        }

        const view = await toViewOf(tx, registry, reached.scope, updated)
        const revertedFrom = change.action.kind === 'record.reverted' ? change.action.revertedFrom : null

        // External references change only through their own service, so the revision copies them as they are (ADR-0026).
        const externalRefs = await externalRefsForRevision(tx, updated.id)

        await insertRevision(tx, updated, { tags: view.tags, externalRefs }, revisionProvenance(caller, change.provenance, revertedFrom))
        await recordAuditEntry(
          drizzleAuditWriter(tx),
          change.action.kind === 'record.reverted' ? revertAuditEntryFor(caller, updated, change.action.revertedFrom) : auditEntryFor(caller, change.action.kind, updated),
        )
        throwIfCancelled(change.signal)
        return { kind: 'written', value: view }
      }),
    )

  const written = await runCancellable(write, (): Committed<RecordView | null> => ({ kind: 'refused', refusal: 'cancelled' }))

  if (written.kind === 'refused') {
    return refused(written.refusal)
  }

  if (written.value === null) {
    const current = await findRecord(db, reached.scope, reached.workspace.id, row.id)

    return current === null ? refused('not_found') : { kind: 'stale', current: await toViewOf(db, registry, reached.scope, current) }
  }

  logger.info(`records: ${change.action.kind.slice('record.'.length)}`, logFields(caller, written.value))
  return ok(written.value)
}

/** What a change records in the audit log. A revert also names the revision it restored. */
type ChangeAction =
  | { readonly kind: Exclude<RecordAction, 'record.created'> }
  | { readonly kind: 'record.reverted'; readonly revertedFrom: number }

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
): Promise<RecordOutcome<{ readonly changes: RecordChanges; readonly fields: RecordFields; readonly tagIds: readonly string[] | null }>> {
  const definition = dependencies.registry.find(view.type)

  // toView has already read this record through its type.
  if (definition === null) {
    throw new StoredRecordMismatchError(`Stored record ${view.id} has a type the registry does not know`)
  }

  const envelopeProblem = envelopeRefusal(definition, nextEnvelope(view, changes))

  if (envelopeProblem !== null) {
    return refused(envelopeProblem)
  }

  // Only a body being changed is checked, so editing other fields never fails on an old value.
  if (changes.body !== undefined && bodyMissing(definition, changes.body)) {
    return refused('body_required', [{ path: 'body', message: 'Write the page’s text' }])
  }

  const fields = changes.fields === undefined ? null : checkFields(definition, changes.fields)

  if (fields?.kind === 'too_large') {
    return refused('too_large', [fields.issue])
  }

  if (fields?.kind === 'invalid') {
    return refused('invalid_fields', fields.issues)
  }

  // Every change, not only one to the fields: a change of status alone can break a rule on the two together.
  const nextFields = fields === null ? view.fields : fields.fields
  const recordIssues = recordCheckIssues(definition, { status: nextEnvelope(view, changes).status, fields: nextFields }, calendarDate(dependencies.now()))

  if (recordIssues.length > 0) {
    return refused('invalid_fields', recordIssues)
  }

  if (changes.ownerId !== undefined && changes.ownerId !== view.ownerId) {
    const ownerProblem = await ownerRefusal(dependencies.db, changes.ownerId)

    if (ownerProblem !== null) {
      return refused(ownerProblem)
    }
  }

  const referenceIssues = fields === null ? [] : await referenceFieldIssues(dependencies.db, definition, fields.fields, view.fields)

  if (referenceIssues.length > 0) {
    return refused('invalid_fields', referenceIssues)
  }

  // Tags live in their own table, so they are not a column change.
  const { fields: _replaced, tagIds, ...envelopeChanges } = changes

  return ok({
    changes: { ...envelopeChanges, ...(fields === null ? {} : { fields: fields.fields }), updatedAt: dependencies.now() },
    fields: nextFields,
    tagIds: tagIds ?? null,
  })
}

async function updateRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  recordId: string,
  input: UpdateRecordInput,
  options: WriteOptions,
): Promise<RecordWriteOutcome<RecordView>> {
  // Before the input's own checks, so a blank summary or source from a surface that needs them is refused as missing, not as malformed.
  const unexplained = provenanceRefusal(caller, input)

  if (unexplained !== null) {
    return unexplained
  }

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

  return applyChange(dependencies, caller, {
    target: target.value,
    state: 'active',
    action: { kind: 'record.updated' },
    changes: changes.value.changes,
    provenance: parsed.value,
    person: personWriteFor(target.value, changes.value.fields),
    tagIds: changes.value.tagIds,
    signal: options.signal,
  })
}

/** Archives a record (`to: 'archived'`) or restores it (`to: 'active'`). */
async function moveRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  move: { readonly workspaceSlug: string; readonly recordId: string; readonly to: RecordState },
  input: RevisionInput,
  options: WriteOptions,
): Promise<RecordWriteOutcome<RecordView>> {
  // Before the input's own checks, so a blank summary or source from a surface that needs them is refused as missing, not as malformed.
  const unexplained = provenanceRefusal(caller, input)

  if (unexplained !== null) {
    return unexplained
  }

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
    action: { kind: archiving ? 'record.archived' : 'record.restored' },
    changes: { archivedAt: archiving ? now : null, updatedAt: now },
    provenance: parsed.value,
    // Lock only: an archive must not slip between a write's manager check and its commit. No directory
    // check, so a Person left outside the directory can still be archived, and then deleted.
    person: target.value.view.type === PERSON_RECORD_TYPE ? 'lock' : null,
    tagIds: null,
    signal: options.signal,
  })
}

/**
 * The refusals that say an old revision's content no longer fits its type,
 * as it is declared now. A revert answers each as `invalid_input`, with an
 * issue naming what no longer fits: the caller cannot fix it by changing
 * their input, only by editing the record.
 */
const OLD_COPY_REFUSALS: ReadonlySet<RecordRefusal> = new Set<RecordRefusal>([
  'invalid_input',
  'invalid_title',
  'invalid_slug',
  'invalid_classification',
  'invalid_review_by',
  'invalid_status',
  'classification_required',
  'classification_not_allowed',
  'classification_fixed',
  'owner_required',
  'body_required',
  'too_large',
  'invalid_fields',
])

/** A revert's refusal: one about the old copy's content becomes `invalid_input`, with an issue that says so. Pure. */
function revertRefusal(outcome: Refused, toRevision: number): Refused {
  if (!OLD_COPY_REFUSALS.has(outcome.refusal)) {
    return outcome
  }

  // The issues that follow say what no longer fits; the refusal's own code stays out of a message people read.
  const issue = { path: 'toRevision', message: `Revision ${toRevision} no longer fits this kind of record` }

  return refused('invalid_input', [issue, ...outcome.issues])
}

const storedRevisionTagsSchema = z.array(z.object({ id: z.string().min(1), name: z.string().min(1) }))

/**
 * An old revision's content as the changes a revert makes: everything but
 * the archive state, which a revert leaves alone. Checked as any change's
 * input is. Pure.
 */
function revertChanges(old: RevisionRow): RecordOutcome<ParsedChanges> {
  const tags = storedRevisionTagsSchema.safeParse(old.tags)

  // The database checks tags is an array, and Lumen writes only these.
  if (!tags.success) {
    throw new Error(`Revision ${old.revision} of record ${old.recordId} has tags Lumen never writes`)
  }

  return parseInput(changesSchema, {
    title: old.title,
    slug: old.slug,
    status: old.status,
    ownerId: old.ownerId,
    body: old.body,
    fields: old.fields,
    classification: old.classification,
    reviewBy: old.reviewBy,
    tagIds: tags.data.map((tag) => tag.id),
  })
}

/**
 * Restores an earlier revision's content as a new revision, based on the
 * record's current one. Runs through the same checks as an update: a slug
 * another record has taken, a tag archived or gone since, an owner who is no
 * longer a current Person, or content the type no longer allows, each
 * refuse it.
 */
async function revertRecord(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  recordId: string,
  input: RevertRecordInput,
): Promise<RecordWriteOutcome<RecordView>> {
  // Before the input's own checks, so a blank summary or source from a surface that needs them is refused as missing, not as malformed.
  const unexplained = provenanceRefusal(caller, input)

  if (unexplained !== null) {
    return unexplained
  }

  const parsed = parseInput(revertInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const target = await reachForChange(dependencies, caller, workspaceSlug, recordId, parsed.value.expectedRevision)

  if (target.kind !== 'ok') {
    return target
  }

  const { reached, row } = target.value

  if (row.archivedAt !== null) {
    return refused('archived')
  }

  const { toRevision } = parsed.value

  if (toRevision === row.revision) {
    return refused('no_change', [{ path: 'toRevision', message: `The record is at revision ${toRevision} now` }])
  }

  const old = await findRevision(dependencies.db, reached.scope, { workspaceId: reached.workspace.id, recordId: row.id, revision: toRevision })

  if (old === null) {
    return refused('not_found', [{ path: 'toRevision', message: `This record has no revision ${toRevision}` }])
  }

  // A removed revision has placeholders for its content, which a revert would copy into the record.
  if (old.revision.redactedAt !== null) {
    return refused('revision_redacted', [{ path: 'toRevision', message: `Revision ${toRevision} had its content removed, so it cannot be restored` }])
  }

  const oldChanges = revertChanges(old.revision)

  if (oldChanges.kind === 'refused') {
    return revertRefusal(oldChanges, toRevision)
  }

  const changes = await prepareChanges(dependencies, target.value.view, oldChanges.value)

  if (changes.kind === 'refused') {
    return revertRefusal(changes, toRevision)
  }

  return applyChange(dependencies, caller, {
    target: target.value,
    state: 'active',
    action: { kind: 'record.reverted', revertedFrom: toRevision },
    changes: changes.value.changes,
    provenance: parsed.value,
    person: personWriteFor(target.value, changes.value.fields),
    tagIds: changes.value.tagIds,
    signal: undefined,
  })
}

/** The record, reached for reading its history, or why not. Reads only. */
async function reachHistory(
  dependencies: RecordServiceDependencies,
  db: DatabaseExecutor,
  caller: RecordCaller,
  location: { readonly workspaceSlug: string; readonly recordId: string },
): Promise<RecordOutcome<{ readonly scope: WorkspaceScope; readonly workspaceId: string; readonly recordId: string }>> {
  if (!isStorableId(location.recordId)) {
    return refused('not_found')
  }

  const reached = await reach({ db, registry: dependencies.registry }, caller, location.workspaceSlug, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const row = await findRecord(db, reached.value.scope, reached.value.workspace.id, location.recordId)

  return row === null ? refused('not_found') : ok({ scope: reached.value.scope, workspaceId: row.workspaceId, recordId: row.id })
}

/** Reads one history answer in one snapshot, so a page and its hidden count agree. */
function inHistorySnapshot<Value>(db: Database, read: (tx: DatabaseExecutor) => Promise<Value>): Promise<Value> {
  return db.transaction(read, { isolationLevel: 'repeatable read', accessMode: 'read only' })
}

async function listRecordRevisions(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  recordId: string,
  input: ListRevisionsInput,
): Promise<RecordOutcome<RevisionPage>> {
  const parsed = parseInput(listRevisionsInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const before = parsed.value.cursor === undefined ? null : decodeRevisionCursor(parsed.value.cursor)

  if (parsed.value.cursor !== undefined && before === null) {
    return refused('invalid_cursor')
  }

  return inHistorySnapshot(dependencies.db, async (tx): Promise<RecordOutcome<RevisionPage>> => {
    const target = await reachHistory(dependencies, tx, caller, { workspaceSlug, recordId })

    if (target.kind === 'refused') {
      return target
    }

    return ok(await readRevisionPage(tx, target.value, { before, limit: parsed.value.limit ?? REVISION_PAGE_LIMIT_DEFAULT }))
  })
}

async function getRecordRevision(
  dependencies: RecordServiceDependencies,
  caller: RecordCaller,
  workspaceSlug: string,
  recordId: string,
  revision: number,
): Promise<RecordOutcome<RevisionView>> {
  const parsed = parseInput(revisionSchema, revision)

  if (parsed.kind === 'refused') {
    return refused('not_found')
  }

  return inHistorySnapshot(dependencies.db, async (tx): Promise<RecordOutcome<RevisionView>> => {
    const target = await reachHistory(dependencies, tx, caller, { workspaceSlug, recordId })

    if (target.kind === 'refused') {
      return target
    }

    const view = await readRevision(tx, target.value, parsed.value)

    return view === null ? refused('not_found') : ok(view)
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
  const { db, registry, logger } = dependencies
  // Only a platform admin's account can delete. A key has no platform role.
  const adminId = caller.actor.kind === 'account' ? caller.actor.account.id : null

  if (adminId === null || !(await isPlatformAdmin(db, adminId))) {
    return refused('not_found')
  }

  const parsed = parseInput(revisionInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const expectedRevision = parsed.value.expectedRevision

  if (!isStorableId(recordId)) {
    return refused('not_found')
  }

  const refusal = deleteRefusal(await findRecordForPlatformAdmin(db, recordId), expectedRevision)

  if (refusal !== null) {
    return refusal
  }

  const deleted = await refusingOnConstraint('delete', () =>
    db.transaction(async (tx): Promise<Committed<RecordRow | null>> => {
      // The check above may be stale. An admin removed since then gets the
      // same answer as anyone else.
      if (!(await lockPlatformAdminForShare(tx, adminId))) {
        return { kind: 'refused', refusal: 'not_found' }
      }

      // The owner foreign key would refuse anyway. Checking first gives the
      // clear answer; a record made owner after this check still fails the
      // delete on the key, which answers the same.
      if (await ownsOtherRecords(tx, recordId)) {
        return { kind: 'refused', refusal: 'owner_in_use' }
      }

      // Locks the directory, so a Person write naming this one as manager cannot commit between the check and the delete.
      await lockPersonDirectory(tx)

      if (await namesPersonAsManager(tx, recordId)) {
        return { kind: 'refused', refusal: 'manager_in_use' }
      }

      // Not under a lock those writes take: a record could name this Person between this check and the delete.
      // Only an archived Person can be deleted, and a new Person field refuses an archived Person, so that needs
      // the field set while the Person was current, in the moment before both the archive and the delete.
      if (await namesPersonInFields(tx, personFieldReferences(registry), recordId)) {
        return { kind: 'refused', refusal: 'person_field_in_use' }
      }

      // Counted before the delete, whose cascade removes them. The record is locked first, so
      // no link to or from it can be made or removed between the count and the delete.
      await lockRecordForUpdateForPlatformAdmin(tx, recordId)

      // An archived Page can gain no child (`services/pagePlacement.ts`), so this holds until the delete. The parent key refuses anyway.
      if (await hasChildPagesForPlatformAdmin(tx, recordId)) {
        return { kind: 'refused', refusal: 'page_has_children' }
      }

      const links = await countLinksForPlatformAdmin(tx, recordId)
      // Read before the delete, whose cascade removes them. Links from this record go with its own
      // history; a link from another record is recorded as removed, so that record's history stays whole.
      const fromOthers = await listLinksFromOthersForPlatformAdmin(tx, recordId)
      const row = await deleteArchivedRecordAtRevision(tx, recordId, expectedRevision)

      if (row !== null) {
        await recordAuditEntry(drizzleAuditWriter(tx), deleteAuditEntryFor(caller, row, links))
        const at = dependencies.now()

        // No summary or sources: the admin's text is about this record, and the source may be in a
        // workspace that cannot see it (ADR-0008, decision 31). The row says who removed the link, and when.
        for (const link of fromOthers) {
          await insertLinkChange(tx, linkChangeRow(caller, 'deleted', link, {}, at))
        }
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
