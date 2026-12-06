import { randomUUID } from 'node:crypto'

import { z } from 'zod'

import { accountIdOf, actorId, auditActorOf } from '../actor.ts'
import type { Caller } from '../actor.ts'
import { recordAuditEntry } from '../audit/record.ts'
import { drizzleAuditWriter } from '../db/auditWrites.ts'
import type { Database, DatabaseExecutor } from '../db/connection.ts'
import { externalRefsForRevision, findExternalRef, listExternalRefs } from '../db/externalRefReads.ts'
import type { ExternalRefRow } from '../db/externalRefReads.ts'
import { countExternalRefsOfItem, deleteExternalRef, insertExternalRef, refreshExternalRef, refreshExternalRefsOfItem } from '../db/externalRefWrites.ts'
import type { ExternalItemInWorkspace, ExternalRefRefresh, NewExternalRefRow } from '../db/externalRefWrites.ts'
import { findRecord } from '../db/recordReads.ts'
import type { RecordRow } from '../db/recordReads.ts'
import { updateRecordAtRevision } from '../db/recordWrites.ts'
import { insertRevision } from '../db/revisionWrites.ts'
import { listTagsOnRecords } from '../db/tagReads.ts'
import { lockActorForShare } from '../db/workspaceWrites.ts'
import { findReachableWorkspace, loadWorkspaceScope } from '../db/workspaceScope.ts'
import type { ScopedWorkspace, WorkspaceScope } from '../db/workspaceScope.ts'
import type { ExternalContact, ExternalRefProvider, ExternalRefProviderRegistry, ExternalSearchItem, ExternalSnapshot } from '../externalRefs/provider.ts'
import type { Logger } from '../logger.ts'
import { missingProvenanceIssues, provenanceShape } from '../records/provenance.ts'
import type { Provenance } from '../records/provenance.ts'
import { toRecordIssues } from '../records/recordRules.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import { editorOnlyStatusesOf, EXTERNAL_REFS_PER_RECORD_MAX, externalRefSummaries } from '../records/recordTypes.ts'
import type { RecordExternalRefSummary, RecordTypeRegistry } from '../records/recordTypes.ts'
import { findTextProblem, isStorableId } from '../records/textRules.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { RecordService, RecordView } from './records.ts'
import { revisionProvenance } from './revisionHistory.ts'
import { writeRoute } from './writeRoute.ts'

/**
 * External references on records (VEL-557, ADR-0026): list, add, remove and
 * refresh. Knows nothing about HTTP: the REST routes call it, and the MCP
 * tools will (VEL-564).
 *
 * A reference points at an item in an outside system through a provider,
 * such as a Kelpie company. Lumen keeps a small snapshot of the item, so
 * lists and record pages never call the outside system. A record's type
 * declares which providers and object types it takes.
 *
 * Reach follows the record: any role reads a record's references, and a
 * record the caller cannot read, in a workspace they cannot reach or in a
 * status kept from them, is `not_found`. Adding, removing and refreshing
 * need editor or owner.
 *
 * Adding and removing are changes to the record. Each names the revision it
 * was based on, makes one revision holding the references after the change,
 * and writes one audit entry, in one transaction. A record that moved on
 * answers `stale` with the record as it is now. An archived record gains and
 * loses none, as with links. The provider's fetch runs before the
 * transaction opens, so no transaction waits on the outside system.
 *
 * A refresh is a cache update, not a change to the record: no revision and
 * no audit entry. A found item gets the new snapshot. An item the provider
 * says is gone is marked gone and kept. When the outside system cannot
 * answer, nothing changes and the caller is told why.
 *
 * A search (VEL-558) asks the provider for items of one object type by
 * name, so an editor can pick one instead of pasting its id. It needs editor
 * or owner on an active record whose type takes that kind of item. Results
 * are never stored, and each says whether the record already points at it.
 * Picking one adds it through `add`, like a paste.
 *
 * `refreshItem` (VEL-562, ADR-0028) is the one call with no caller. The
 * Kelpie webhook refresh job runs it when Kelpie says an item changed. It
 * fetches the item once and refreshes every reference to it in one
 * workspace, with the same snapshot rules as `refresh`. Kelpie's signed
 * delivery named the workspace, so the queries name it, and nothing else is
 * read. No revision and no audit entry, as for any refresh.
 */

export type ExternalRefRefusal =
  /** No such workspace, record or reference, or one the caller cannot reach. */
  | 'not_found'
  /** The caller is a viewer in the workspace. */
  | 'forbidden'
  /** The input has the wrong shape. `issues` says where. */
  | 'invalid_input'
  /** The pasted text is not an id or an address the provider can read. */
  | 'invalid_address'
  /** The record's type does not take references of this provider and object type. */
  | 'object_type_not_allowed'
  /** The workspace has no working connection to the provider. */
  | 'not_connected'
  /** The provider says the item does not exist. */
  | 'external_not_found'
  /** The provider could not answer. `unavailable` says why. Nothing changed. */
  | 'external_unavailable'
  /** The record already points at this item. */
  | 'duplicate'
  /** The record has EXTERNAL_REFS_PER_RECORD_MAX references. */
  | 'too_many'
  /** An archived record gains and loses no references. Restore it first. */
  | 'archived'
  /** A write from a surface that needs a summary and sources (MCP) left one out (decision 63). */
  | 'provenance_required'
  /** The provider cannot search, so its items are added by id or address only. */
  | 'search_not_supported'
  /** The record already holds as many references of this kind as its type allows. Remove one first. */
  | 'too_many_of_kind'
  /** The reference's kind has no contacts to list. */
  | 'contacts_not_supported'

/** Why a provider could not answer: its own code, and what to tell a person. */
export interface ExternalUnavailable {
  readonly reason: string
  readonly message: string
}

type Refused = {
  readonly kind: 'refused'
  readonly refusal: ExternalRefRefusal
  readonly issues: readonly RecordIssue[]
  /** Set for `external_unavailable` only. */
  readonly unavailable: ExternalUnavailable | null
}

export type ExternalRefOutcome<Value> = { readonly kind: 'ok'; readonly value: Value } | Refused

/** A change based on an old revision changes nothing and gives back the record as it is now. */
export type ExternalRefWriteOutcome<Value> = ExternalRefOutcome<Value> | { readonly kind: 'stale'; readonly current: RecordView }

/** A reference as callers see it: which item, the snapshot, and whether the item is gone. Never the provider's credentials. */
export interface ExternalRefView {
  readonly id: string
  readonly provider: string
  readonly providerDisplayName: string
  readonly objectType: string
  /** The label the record's type gives references of this kind, such as "Kelpie company". */
  readonly label: string
  readonly externalId: string
  readonly displayName: string
  readonly summary: string | null
  /** The item's stage or status, from the last snapshot. Null when it has none, or no snapshot since VEL-560 has read it. */
  readonly status: string | null
  readonly url: string
  /** When the provider first said the item no longer exists. Null while it exists. */
  readonly goneAt: Date | null
  readonly refreshedAt: Date
  readonly createdAt: Date
}

/** A record's references, and the kinds its type takes. */
export interface RecordExternalRefs {
  readonly refs: readonly ExternalRefView[]
  readonly declared: readonly RecordExternalRefSummary[]
}

/** What an add or a removal answers: the reference, and the revision the record is at now. */
export interface ExternalRefChange {
  readonly ref: ExternalRefView
  readonly revision: number
}

/** What a refresh came to: a new snapshot, or the item marked gone. */
export interface ExternalRefRefreshed {
  readonly ref: ExternalRefView
  readonly result: 'refreshed' | 'gone'
}

export interface AddExternalRefInput extends Provenance {
  readonly expectedRevision: number
  readonly provider: string
  /** One of the object types the record's type declares for the provider. Left out when the address names it, or the type declares one. */
  readonly objectType?: string
  /** An outside id, or an address the provider reads, such as a Kelpie web address. */
  readonly address: string
}

export interface RemoveExternalRefInput extends Provenance {
  readonly expectedRevision: number
}

/** What a search asks for: items of one object type from one provider, by part of their name. */
export interface SearchExternalRefsInput {
  readonly provider: string
  readonly objectType: string
  /** Trimmed before use. From EXTERNAL_SEARCH_QUERY_MIN_CHARACTERS to EXTERNAL_SEARCH_QUERY_MAX_CHARACTERS characters. */
  readonly query: string
}

/** One item a search found, and whether the record already points at it. */
export interface ExternalSearchHit extends ExternalSearchItem {
  readonly alreadyLinked: boolean
}

/** What a search found, and where a person can create a missing item in the outside system, if anywhere. */
export interface ExternalSearchResults {
  readonly items: readonly ExternalSearchHit[]
  readonly createUrl: string | null
}

/** The people at a reference's item, read live from the outside system. Lumen stores none of them. */
export interface ExternalRefContacts {
  readonly contacts: readonly ExternalContact[]
  /** True when the outside system holds more people than Lumen read. */
  readonly truncated: boolean
}

/** The fewest characters a search looks for. One character matches too much to help. */
export const EXTERNAL_SEARCH_QUERY_MIN_CHARACTERS = 2
/** The most characters a search looks for: Kelpie's own limit. */
export const EXTERNAL_SEARCH_QUERY_MAX_CHARACTERS = 200
/** The most results one search gives. A picker shows a short list; a better query finds the rest. */
export const EXTERNAL_SEARCH_RESULTS_MAX = 10

export type { ExternalItemInWorkspace } from '../db/externalRefWrites.ts'

/** What refreshing every reference to one outside item came to. */
export type ExternalItemRefreshed =
  /** The references now hold a new snapshot, or are marked gone. `count` is how many changed. */
  | { readonly kind: 'refreshed'; readonly result: 'refreshed' | 'gone'; readonly count: number }
  /** No reference in the workspace names the item, so the provider was not asked. */
  | { readonly kind: 'no_references' }
  /** No provider Lumen has knows this kind of item. Nothing was asked. */
  | { readonly kind: 'not_supported' }
  /** The workspace has no working connection to the provider. */
  | { readonly kind: 'not_connected' }
  /** The provider could not answer. Nothing changed. */
  | { readonly kind: 'unavailable'; readonly reason: string }

export interface ExternalRefService {
  readonly list: (caller: Caller, workspaceSlug: string, recordId: string) => Promise<ExternalRefOutcome<RecordExternalRefs>>
  readonly add: (caller: Caller, workspaceSlug: string, recordId: string, input: AddExternalRefInput) => Promise<ExternalRefWriteOutcome<ExternalRefChange>>
  readonly remove: (
    caller: Caller,
    workspaceSlug: string,
    recordId: string,
    refId: string,
    input: RemoveExternalRefInput,
  ) => Promise<ExternalRefWriteOutcome<ExternalRefChange>>
  readonly refresh: (caller: Caller, workspaceSlug: string, recordId: string, refId: string) => Promise<ExternalRefOutcome<ExternalRefRefreshed>>
  readonly search: (caller: Caller, workspaceSlug: string, recordId: string, input: SearchExternalRefsInput) => Promise<ExternalRefOutcome<ExternalSearchResults>>
  readonly contacts: (caller: Caller, workspaceSlug: string, recordId: string, refId: string) => Promise<ExternalRefOutcome<ExternalRefContacts>>
  /** Refreshes every reference in one workspace to one outside item, for the webhook refresh job. No caller: see the module comment. */
  readonly refreshItem: (item: ExternalItemInWorkspace) => Promise<ExternalItemRefreshed>
}

export interface ExternalRefServiceDependencies {
  readonly db: Database
  readonly registry: RecordTypeRegistry
  readonly providers: ExternalRefProviderRegistry
  /** Reads the record as it is now, for a `stale` answer. */
  readonly records: Pick<RecordService, 'get'>
  readonly logger: Logger
  readonly now: () => Date
}

const REVISION_MAX = 2_147_483_647
const ADDRESS_MAX_CHARACTERS = 2_000
const nameSchema = z.string().regex(/^[a-z][a-z_]{0,49}$/u)

const addInputSchema = z
  .object({
    expectedRevision: z.number().int().min(1).max(REVISION_MAX),
    provider: nameSchema,
    objectType: nameSchema.optional(),
    address: z.string().trim().min(1).max(ADDRESS_MAX_CHARACTERS),
    ...provenanceShape,
  })
  .strict()

const removeInputSchema = z.object({ expectedRevision: z.number().int().min(1).max(REVISION_MAX), ...provenanceShape }).strict()

const searchInputSchema = z
  .object({
    provider: nameSchema,
    objectType: nameSchema,
    query: z.string().trim().min(EXTERNAL_SEARCH_QUERY_MIN_CHARACTERS).max(EXTERNAL_SEARCH_QUERY_MAX_CHARACTERS),
  })
  .strict()

function refused(refusal: ExternalRefRefusal, issues: readonly RecordIssue[] = []): Refused {
  return { kind: 'refused', refusal, issues, unavailable: null }
}

function ok<Value>(value: Value): { readonly kind: 'ok'; readonly value: Value } {
  return { kind: 'ok', value }
}

/** Parses an input at the service boundary. */
function parseInput<Output>(schema: z.ZodType<Output>, input: unknown): ExternalRefOutcome<Output> {
  const problem = findTextProblem(input)

  if (problem !== null) {
    return refused('invalid_input', [problem])
  }

  const parsed = schema.safeParse(input)

  return parsed.success ? ok(parsed.data) : refused('invalid_input', toRecordIssues(parsed.error, null))
}

/** Refuses a write from a surface that needs a summary and sources, such as MCP, when it left either out. Null when it may go ahead. Pure. */
function provenanceRefusal(caller: Caller, provenance: Provenance): Refused | null {
  const issues = missingProvenanceIssues(caller.surface, provenance)

  return issues.length === 0 ? null : refused('provenance_required', issues)
}

function canWrite(role: WorkspaceRole): boolean {
  return role === 'owner' || role === 'editor'
}

/** The record, reached through the caller's scope. */
interface ReachedRecord {
  readonly scope: WorkspaceScope
  readonly workspace: ScopedWorkspace
  readonly row: RecordRow
}

/** The record, if the caller can read it, or why not. A write also needs editor or owner. Reads only. */
async function reachRecord(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  target: { readonly workspaceSlug: string; readonly recordId: string },
  access: 'read' | 'write',
): Promise<ExternalRefOutcome<ReachedRecord>> {
  if (!isStorableId(target.recordId)) {
    return refused('not_found')
  }

  const scope = await loadWorkspaceScope(dependencies.db, caller.actor, editorOnlyStatusesOf(dependencies.registry))
  const workspace = findReachableWorkspace(scope, target.workspaceSlug)

  if (workspace === null) {
    return refused('not_found')
  }

  const row = await findRecord(dependencies.db, scope, workspace.id, target.recordId)

  if (row === null) {
    return refused('not_found')
  }

  if (access === 'write' && !canWrite(workspace.role)) {
    return refused('forbidden')
  }

  return ok({ scope, workspace, row })
}

/** The kinds of reference the record's type takes. */
function declaredFor(registry: RecordTypeRegistry, row: RecordRow): readonly RecordExternalRefSummary[] {
  const definition = registry.find(row.type)

  // The record was read through its type already, so only a bug gets here.
  if (definition === null) {
    throw new Error(`Record ${row.id} has a type the registry does not know: "${row.type}"`)
  }

  return externalRefSummaries(registry, definition)
}

/** A stored reference as callers see it. A reference of a kind the type no longer declares keeps its provider's names. Pure. */
function toView(row: ExternalRefRow, declared: readonly RecordExternalRefSummary[], providers: ExternalRefProviderRegistry): ExternalRefView {
  const declaration = declared.find((candidate) => candidate.provider === row.provider && candidate.objectType === row.objectType)
  const provider = providers.find(row.provider)
  const objectTypeName = provider?.objectTypes.find((objectType) => objectType.name === row.objectType)?.displayName ?? row.objectType
  const providerDisplayName = declaration?.providerDisplayName ?? provider?.displayName ?? row.provider

  return {
    id: row.id,
    provider: row.provider,
    providerDisplayName,
    objectType: row.objectType,
    label: declaration?.label ?? `${providerDisplayName} ${objectTypeName.toLowerCase()}`,
    externalId: row.externalId,
    displayName: row.displayName,
    summary: row.summary,
    status: row.status,
    url: row.url,
    goneAt: row.goneAt,
    refreshedAt: row.refreshedAt,
    createdAt: row.createdAt,
  }
}

/** Builds the service. Everything it touches arrives in `dependencies`. */
export function createExternalRefService(dependencies: ExternalRefServiceDependencies): ExternalRefService {
  return {
    list: (caller, workspaceSlug, recordId) => listRefs(dependencies, caller, workspaceSlug, recordId),
    add: (caller, workspaceSlug, recordId, input) => addRef(dependencies, caller, { workspaceSlug, recordId }, input),
    remove: (caller, workspaceSlug, recordId, refId, input) => removeRef(dependencies, caller, { workspaceSlug, recordId, refId }, input),
    refresh: (caller, workspaceSlug, recordId, refId) => refreshRef(dependencies, caller, { workspaceSlug, recordId, refId }),
    search: (caller, workspaceSlug, recordId, input) => searchRefs(dependencies, caller, { workspaceSlug, recordId }, input),
    contacts: (caller, workspaceSlug, recordId, refId) => listContacts(dependencies, caller, { workspaceSlug, recordId, refId }),
    refreshItem: (item) => refreshItem(dependencies, item),
  }
}

async function listRefs(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  workspaceSlug: string,
  recordId: string,
): Promise<ExternalRefOutcome<RecordExternalRefs>> {
  const reached = await reachRecord(dependencies, caller, { workspaceSlug, recordId }, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace, row } = reached.value
  const declared = declaredFor(dependencies.registry, row)
  const rows = await listExternalRefs(dependencies.db, scope, workspace.id, row.id)

  return ok({ refs: rows.map((stored) => toView(stored, declared, dependencies.providers)), declared })
}

/** The item an add points at: the provider, the object type and the outside id. */
interface AddTarget {
  readonly provider: ExternalRefProvider
  readonly declaration: RecordExternalRefSummary
  readonly externalId: string
}

/**
 * Works out which item an add points at, from the provider, the object type
 * if given, and the pasted address. An address that names its object type
 * must agree with one given. Pure.
 */
function addTarget(
  providers: ExternalRefProviderRegistry,
  declared: readonly RecordExternalRefSummary[],
  input: z.infer<typeof addInputSchema>,
): ExternalRefOutcome<AddTarget> {
  const forProvider = declared.filter((declaration) => declaration.provider === input.provider)
  const provider = providers.find(input.provider)

  if (provider === null || forProvider.length === 0) {
    return refused('object_type_not_allowed', [{ path: 'provider', message: 'This kind of record takes no references from that provider' }])
  }

  const address = provider.parseAddress === undefined ? null : provider.parseAddress(input.address)

  if (address === null) {
    return refused('invalid_address', [{ path: 'address', message: `Paste an id or an address from ${provider.displayName}` }])
  }

  if (address.objectType !== null && input.objectType !== undefined && address.objectType !== input.objectType) {
    return refused('invalid_address', [{ path: 'address', message: 'The address is for another kind of item than the one chosen' }])
  }

  const onlyOne = forProvider.length === 1 ? forProvider[0]?.objectType : undefined
  const objectType = address.objectType ?? input.objectType ?? onlyOne

  if (objectType === undefined) {
    return refused('invalid_input', [{ path: 'objectType', message: 'Choose the kind of item' }])
  }

  const declaration = forProvider.find((candidate) => candidate.objectType === objectType)

  if (declaration === undefined) {
    return refused('object_type_not_allowed', [{ path: 'objectType', message: 'This kind of record takes no references to that kind of item' }])
  }

  return ok({ provider, declaration, externalId: address.externalId })
}

/** Refuses a fetch result that is not a snapshot. Pure. */
function snapshotOf(fetched: Awaited<ReturnType<ExternalRefProvider['fetch']>>): ExternalRefOutcome<ExternalSnapshot> {
  switch (fetched.kind) {
    case 'found':
      return ok(fetched.snapshot)
    case 'not_found':
      return refused('external_not_found')
    case 'not_connected':
    case 'unavailable':
      return refusalOfFetch(fetched)
  }
}

/** Thrown inside a write's transaction to roll it back with a refusal. Caught in `writeInTransaction`. */
class RefusedInTransaction extends Error {
  override readonly name = 'RefusedInTransaction'

  readonly refusal: ExternalRefRefusal

  constructor(refusal: ExternalRefRefusal) {
    super(`External reference write refused: ${refusal}`)
    this.refusal = refusal
  }
}

/** What a write's transaction came to. */
type Written<Value> = { readonly kind: 'written'; readonly value: Value } | { readonly kind: 'stale' } | { readonly kind: 'refused'; readonly refusal: ExternalRefRefusal }

/**
 * Runs a reference write in one transaction with the record's new revision.
 * The record must still be active and at `expectedRevision`, or the answer is
 * `stale`. `change` runs after the revision is raised, and may throw
 * `RefusedInTransaction`, which rolls everything back. The revision and the
 * audit entry follow it.
 */
async function writeInTransaction(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  reached: ReachedRecord,
  write: {
    readonly expectedRevision: number
    readonly provenance: Provenance
    readonly change: (tx: DatabaseExecutor) => Promise<ExternalRefRow>
    readonly action: 'external_ref.added' | 'external_ref.removed'
  },
): Promise<Written<ExternalRefChange & { readonly row: ExternalRefRow }>> {
  const { scope, workspace, row } = reached

  if (writeRoute(caller, row.type) !== 'direct') {
    throw new Error(`Only direct writes exist until proposals (VEL-569); a reference change to record ${row.id} was routed elsewhere`)
  }

  try {
    return await dependencies.db.transaction(async (tx) => {
      const role = await lockActorForShare(tx, workspace.id, caller.actor)

      if (role === null || !canWrite(role)) {
        return { kind: 'refused', refusal: role === null ? 'not_found' : 'forbidden' } as const
      }

      const target = { workspaceId: workspace.id, recordId: row.id, revision: write.expectedRevision, state: 'active' as const }
      const updated = await updateRecordAtRevision(tx, scope, target, { updatedAt: dependencies.now() })

      if (updated === null) {
        return { kind: 'stale' } as const
      }

      const changed = await write.change(tx)
      const tags = await listTagsOnRecords(tx, scope, [updated.id])

      await insertRevision(
        tx,
        updated,
        { tags: tags.map((tag) => ({ id: tag.id, name: tag.name })), externalRefs: await externalRefsForRevision(tx, updated.id) },
        revisionProvenance(caller, write.provenance),
      )
      await recordAuditEntry(drizzleAuditWriter(tx), {
        action: write.action,
        actor: auditActorOf(caller.actor),
        surface: caller.surface,
        workspaceId: workspace.id,
        targetId: changed.id,
        details: { recordId: updated.id, provider: changed.provider, objectType: changed.objectType, revision: updated.revision },
      })

      const declared = declaredFor(dependencies.registry, updated)

      return { kind: 'written', value: { row: changed, ref: toView(changed, declared, dependencies.providers), revision: updated.revision } } as const
    })
  } catch (error: unknown) {
    if (error instanceof RefusedInTransaction) {
      return { kind: 'refused', refusal: error.refusal }
    }

    throw error
  }
}

/** The answer to a write whose record moved on, or was archived, since it was read. */
async function afterLostWrite(dependencies: ExternalRefServiceDependencies, caller: Caller, target: { readonly workspaceSlug: string; readonly recordId: string }): Promise<ExternalRefWriteOutcome<ExternalRefChange>> {
  const current = await dependencies.records.get(caller, target.workspaceSlug, target.recordId)

  if (current.kind !== 'ok') {
    return refused('not_found')
  }

  return current.value.archivedAt === null ? { kind: 'stale', current: current.value } : refused('archived')
}

/** The answer when the record is not at the revision the caller named: archived beats stale, as an archived record takes no change. */
async function revisionRefusal(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  target: { readonly workspaceSlug: string; readonly recordId: string },
  row: RecordRow,
  expectedRevision: number,
): Promise<ExternalRefWriteOutcome<ExternalRefChange> | null> {
  if (row.archivedAt !== null) {
    return refused('archived')
  }

  return row.revision === expectedRevision ? null : afterLostWrite(dependencies, caller, target)
}

async function addRef(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  target: { readonly workspaceSlug: string; readonly recordId: string },
  input: AddExternalRefInput,
): Promise<ExternalRefWriteOutcome<ExternalRefChange>> {
  // Before the input's own checks, so a blank summary or source from a surface that needs them is refused as missing, not as malformed.
  const unexplained = provenanceRefusal(caller, input)

  if (unexplained !== null) {
    return unexplained
  }

  const parsed = parseInput(addInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reachRecord(dependencies, caller, target, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace, row } = reached.value
  const notNow = await revisionRefusal(dependencies, caller, target, row, parsed.value.expectedRevision)

  if (notNow !== null) {
    return notNow
  }

  const item = addTarget(dependencies.providers, declaredFor(dependencies.registry, row), parsed.value)

  if (item.kind === 'refused') {
    return item
  }

  const { provider, declaration, externalId } = item.value

  // Checked before the fetch so a repeat costs no outside call. Checked again under the record's lock below.
  const crowded = addRefusalFor(await listExternalRefs(dependencies.db, scope, workspace.id, row.id), item.value)

  if (crowded !== null) {
    return crowded
  }

  const snapshot = snapshotOf(await provider.fetch({ workspaceId: workspace.id, objectType: declaration.objectType, externalId, expectedSource: null }))

  if (snapshot.kind === 'refused') {
    return snapshot
  }

  const newRow = newRefRow({ caller, workspaceId: workspace.id, recordId: row.id, item: item.value, snapshot: snapshot.value, now: dependencies.now() })
  const written = await writeInTransaction(dependencies, caller, reached.value, {
    expectedRevision: parsed.value.expectedRevision,
    provenance: parsed.value,
    action: 'external_ref.added',
    change: async (tx) => {
      // Read under the record's lock, so two adds cannot both pass a limit the other one fills.
      const existing = await listExternalRefs(tx, scope, workspace.id, row.id)

      if (existing.length >= EXTERNAL_REFS_PER_RECORD_MAX) {
        throw new RefusedInTransaction('too_many')
      }

      if (kindIsFull(existing, item.value)) {
        throw new RefusedInTransaction('too_many_of_kind')
      }

      const inserted = await insertExternalRef(tx, newRow)

      if (inserted === null) {
        throw new RefusedInTransaction('duplicate')
      }

      return inserted
    },
  })

  return answerWrite(dependencies, caller, target, written, 'added')
}

/** `duplicate` when the record already points at the item, `too_many` or `too_many_of_kind` when it is at a limit, or null. Pure. */
function addRefusalFor(existing: readonly ExternalRefRow[], item: AddTarget): Refused | null {
  if (existing.some((stored) => stored.provider === item.provider.name && stored.objectType === item.declaration.objectType && stored.externalId === item.externalId)) {
    return refused('duplicate')
  }

  if (existing.length >= EXTERNAL_REFS_PER_RECORD_MAX) {
    return refused('too_many')
  }

  return kindIsFull(existing, item) ? refused('too_many_of_kind') : null
}

/** True when the record already holds as many references of the item's kind as its type allows. A kind with no limit is never full. Pure. */
function kindIsFull(existing: readonly ExternalRefRow[], item: AddTarget): boolean {
  const limit = item.declaration.limit

  if (limit === undefined) {
    return false
  }

  return existing.filter((stored) => stored.provider === item.provider.name && stored.objectType === item.declaration.objectType).length >= limit
}

/** The row a new reference is stored as, with a fresh id. Pure apart from the id. */
function newRefRow(parts: {
  readonly caller: Caller
  readonly workspaceId: string
  readonly recordId: string
  readonly item: AddTarget
  readonly snapshot: ExternalSnapshot
  readonly now: Date
}): NewExternalRefRow {
  return {
    id: randomUUID(),
    recordId: parts.recordId,
    workspaceId: parts.workspaceId,
    provider: parts.item.provider.name,
    objectType: parts.item.declaration.objectType,
    externalId: parts.item.externalId,
    source: parts.snapshot.source,
    displayName: parts.snapshot.displayName,
    summary: parts.snapshot.summary,
    status: parts.snapshot.status,
    url: parts.snapshot.url,
    goneAt: null,
    refreshedAt: parts.now,
    createdAt: parts.now,
    createdBy: accountIdOf(parts.caller.actor),
  }
}

async function removeRef(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  target: { readonly workspaceSlug: string; readonly recordId: string; readonly refId: string },
  input: RemoveExternalRefInput,
): Promise<ExternalRefWriteOutcome<ExternalRefChange>> {
  const unexplained = provenanceRefusal(caller, input)

  if (unexplained !== null) {
    return unexplained
  }

  const parsed = parseInput(removeInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  if (!isStorableId(target.refId)) {
    return refused('not_found')
  }

  const reached = await reachRecord(dependencies, caller, target, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace, row } = reached.value
  const located = { workspaceId: workspace.id, recordId: row.id, refId: target.refId }

  if ((await findExternalRef(dependencies.db, scope, located)) === null) {
    return refused('not_found')
  }

  const notNow = await revisionRefusal(dependencies, caller, target, row, parsed.value.expectedRevision)

  if (notNow !== null) {
    return notNow
  }

  const written = await writeInTransaction(dependencies, caller, reached.value, {
    expectedRevision: parsed.value.expectedRevision,
    provenance: parsed.value,
    action: 'external_ref.removed',
    change: async (tx) => {
      const deleted = await deleteExternalRef(tx, scope, located)

      if (deleted === null) {
        throw new RefusedInTransaction('not_found')
      }

      return deleted
    },
  })

  return answerWrite(dependencies, caller, target, written, 'removed')
}

/** The answer to an add or a removal, once its transaction is over. */
async function answerWrite(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  target: { readonly workspaceSlug: string; readonly recordId: string },
  written: Written<ExternalRefChange & { readonly row: ExternalRefRow }>,
  verb: 'added' | 'removed',
): Promise<ExternalRefWriteOutcome<ExternalRefChange>> {
  switch (written.kind) {
    case 'refused':
      return refused(written.refusal)
    case 'stale':
      return afterLostWrite(dependencies, caller, target)
    case 'written':
      dependencies.logger.info(`external refs: ${verb}`, {
        workspaceId: written.value.row.workspaceId,
        recordId: written.value.row.recordId,
        refId: written.value.row.id,
        provider: written.value.row.provider,
        revision: written.value.revision,
        by: actorId(caller.actor),
      })
      return ok({ ref: written.value.ref, revision: written.value.revision })
  }
}

async function refreshRef(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  target: { readonly workspaceSlug: string; readonly recordId: string; readonly refId: string },
): Promise<ExternalRefOutcome<ExternalRefRefreshed>> {
  if (!isStorableId(target.refId)) {
    return refused('not_found')
  }

  const reached = await reachRecord(dependencies, caller, target, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace, row } = reached.value
  const located = { workspaceId: workspace.id, recordId: row.id, refId: target.refId }
  const stored = await findExternalRef(dependencies.db, scope, located)

  if (stored === null) {
    return refused('not_found')
  }

  const provider = dependencies.providers.find(stored.provider)

  // A provider Lumen no longer has cannot be asked. Its references keep their last snapshot.
  if (provider === null || !provider.objectTypes.some((objectType) => objectType.name === stored.objectType)) {
    return refused('object_type_not_allowed')
  }

  const fetched = await provider.fetch({ workspaceId: workspace.id, objectType: stored.objectType, externalId: stored.externalId, expectedSource: stored.source })

  if (fetched.kind === 'unavailable' || fetched.kind === 'not_connected') {
    return refusalOfFetch(fetched)
  }

  const refreshed = await refreshExternalRef(dependencies.db, scope, located, refreshOf(fetched, dependencies.now()))

  // Removed while the provider answered.
  if (refreshed === null) {
    return refused('not_found')
  }

  const result = fetched.kind === 'found' ? 'refreshed' : 'gone'

  dependencies.logger.info('external refs: refreshed', { workspaceId: workspace.id, recordId: row.id, refId: refreshed.id, provider: refreshed.provider, result, by: actorId(caller.actor) })

  return ok({ ref: toView(refreshed, declaredFor(dependencies.registry, row), dependencies.providers), result })
}

/** What a fetch that answered means for a stored snapshot. Pure. */
function refreshOf(fetched: Extract<Awaited<ReturnType<ExternalRefProvider['fetch']>>, { readonly kind: 'found' | 'not_found' }>, at: Date): ExternalRefRefresh {
  return fetched.kind === 'found'
    ? { kind: 'found', displayName: fetched.snapshot.displayName, summary: fetched.snapshot.summary, status: fetched.snapshot.status, url: fetched.snapshot.url, at }
    : { kind: 'gone', at }
}

/**
 * Fetches one outside item once, and refreshes every reference to it in one
 * workspace. Asks the provider nothing when no reference names the item. The
 * fetch names the source the references came from, so a connection that now
 * reaches another source answers `unavailable`, and nothing is marked gone.
 */
async function refreshItem(dependencies: ExternalRefServiceDependencies, item: ExternalItemInWorkspace): Promise<ExternalItemRefreshed> {
  const provider = dependencies.providers.find(item.provider)

  if (provider === null || !provider.objectTypes.some((objectType) => objectType.name === item.objectType)) {
    return { kind: 'not_supported' }
  }

  if ((await countExternalRefsOfItem(dependencies.db, item)) === 0) {
    return { kind: 'no_references' }
  }

  const fetched = await provider.fetch({ workspaceId: item.workspaceId, objectType: item.objectType, externalId: item.externalId, expectedSource: item.source })

  if (fetched.kind === 'not_connected') {
    return { kind: 'not_connected' }
  }

  if (fetched.kind === 'unavailable') {
    return { kind: 'unavailable', reason: fetched.reason }
  }

  const rows = await refreshExternalRefsOfItem(dependencies.db, item, refreshOf(fetched, dependencies.now()))
  const result = fetched.kind === 'found' ? 'refreshed' : 'gone'

  dependencies.logger.info('external refs: item refreshed', { workspaceId: item.workspaceId, provider: item.provider, objectType: item.objectType, result, count: rows.length })

  return { kind: 'refreshed', result, count: rows.length }
}

/** The refusal for a fetch that could not reach the provider. */
function refusalOfFetch(fetched: { readonly kind: 'unavailable'; readonly reason: string; readonly message: string } | { readonly kind: 'not_connected' }): Refused {
  return fetched.kind === 'not_connected' ? refused('not_connected') : { ...refused('external_unavailable'), unavailable: { reason: fetched.reason, message: fetched.message } }
}

/**
 * Reads the people at a reference's item, live from the provider (VEL-559).
 * Reads only: nothing is stored, and no transaction is open while the provider
 * answers. Any role that reads the record may read its contacts.
 */
async function listContacts(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  target: { readonly workspaceSlug: string; readonly recordId: string; readonly refId: string },
): Promise<ExternalRefOutcome<ExternalRefContacts>> {
  if (!isStorableId(target.refId)) {
    return refused('not_found')
  }

  const reached = await reachRecord(dependencies, caller, target, 'read')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace, row } = reached.value
  const located = { workspaceId: workspace.id, recordId: row.id, refId: target.refId }
  const stored = await findExternalRef(dependencies.db, scope, located)

  if (stored === null) {
    return refused('not_found')
  }

  const provider = dependencies.providers.find(stored.provider)

  if (provider === null || provider.contacts === undefined || !provider.objectTypes.some((objectType) => objectType.name === stored.objectType && objectType.contacts === true)) {
    return refused('contacts_not_supported')
  }

  const read = await provider.contacts({ workspaceId: workspace.id, objectType: stored.objectType, externalId: stored.externalId, expectedSource: stored.source })

  switch (read.kind) {
    case 'found':
      return ok({ contacts: read.contacts, truncated: read.truncated })
    case 'not_found':
      return refused('external_not_found')
    case 'not_connected':
    case 'unavailable':
      return refusalOfFetch(read)
  }
}

/**
 * Searches the provider for items the record may point at. Reads only: the
 * results are not stored, and no transaction is open while the provider
 * answers.
 */
async function searchRefs(
  dependencies: ExternalRefServiceDependencies,
  caller: Caller,
  target: { readonly workspaceSlug: string; readonly recordId: string },
  input: SearchExternalRefsInput,
): Promise<ExternalRefOutcome<ExternalSearchResults>> {
  const parsed = parseInput(searchInputSchema, input)

  if (parsed.kind === 'refused') {
    return parsed
  }

  const reached = await reachRecord(dependencies, caller, target, 'write')

  if (reached.kind === 'refused') {
    return reached
  }

  const { scope, workspace, row } = reached.value

  // An archived record takes no new references, so there is nothing to pick for.
  if (row.archivedAt !== null) {
    return refused('archived')
  }

  const { provider, objectType, query } = parsed.value
  const declared = declaredFor(dependencies.registry, row).some((declaration) => declaration.provider === provider && declaration.objectType === objectType)
  const found = dependencies.providers.find(provider)

  if (!declared || found === null) {
    return refused('object_type_not_allowed', [{ path: 'objectType', message: 'This kind of record takes no references to that kind of item' }])
  }

  if (found.search === undefined) {
    return refused('search_not_supported')
  }

  // The person who searches. Every credential they hold, session, API key or OAuth connection, draws on one share, so more keys never buy more searches.
  const callerKey = accountIdOf(caller.actor)
  const searched = await found.search({ workspaceId: workspace.id, objectType, query, limit: EXTERNAL_SEARCH_RESULTS_MAX, callerKey })

  if (searched.kind !== 'found') {
    return refusalOfFetch(searched)
  }

  // Read after the search, so a reference added meanwhile shows as linked.
  const linked = new Set(
    (await listExternalRefs(dependencies.db, scope, workspace.id, row.id))
      .filter((stored) => stored.provider === provider && stored.objectType === objectType)
      .map((stored) => stored.externalId),
  )

  return ok({
    items: searched.items.slice(0, EXTERNAL_SEARCH_RESULTS_MAX).map((item) => ({ ...item, alreadyLinked: linked.has(item.externalId) })),
    createUrl: searched.createUrl,
  })
}
