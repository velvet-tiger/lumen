import type { DatabaseExecutor } from './connection.ts'
import type { RecordRow } from './recordReads.ts'
import { recordRevision } from './schema/index.ts'
import type { REVISION_ACTOR_KINDS, REVISION_SURFACES } from './schema/index.ts'

/**
 * Writes to the `record_revision` table (ADR-0013). Pass the transaction
 * that changed the record, so the revision commits with the change or not at
 * all. Rows are never changed or deleted after this: the database refuses it
 * (migration 0015).
 */

export type RevisionActorKind = (typeof REVISION_ACTOR_KINDS)[number]
export type RevisionSurface = (typeof REVISION_SURFACES)[number]

/** A tag as a revision keeps it: the name it had when the revision was made. */
export interface RevisionTag {
  readonly id: string
  readonly name: string
}

/**
 * An external reference as a revision keeps it (ADR-0026): which item, and the
 * name its snapshot had when the revision was made.
 */
export interface RevisionExternalRef {
  readonly provider: string
  readonly objectType: string
  readonly externalId: string
  readonly displayName: string
}

/** Who made a revision, where from, and what they said about it. */
export interface RevisionProvenance {
  readonly actorKind: RevisionActorKind
  /** Null for an actor with no account. */
  readonly actorAccountId: string | null
  /** An API key or OAuth client, once those exist (VEL-542). */
  readonly actorCredentialId: string | null
  readonly surface: RevisionSurface
  readonly summary: string | null
  readonly sources: readonly string[]
  /** For a revert: the revision whose content it restored. */
  readonly revertedFrom: number | null
}

/** What a record carries besides its own columns, as a revision keeps it. */
export interface RevisionCarried {
  readonly tags: readonly RevisionTag[]
  readonly externalRefs: readonly RevisionExternalRef[]
}

/**
 * Inserts the revision for `row`, the record as the write left it, with the
 * tags and external references it carries after the write. The primary key
 * is (record, revision), so a second insert for one write fails: every write
 * makes exactly one.
 */
export async function insertRevision(tx: DatabaseExecutor, row: RecordRow, carried: RevisionCarried, provenance: RevisionProvenance): Promise<void> {
  await tx.insert(recordRevision).values({
    recordId: row.id,
    workspaceId: row.workspaceId,
    revision: row.revision,
    title: row.title,
    slug: row.slug,
    status: row.status,
    ownerId: row.ownerId,
    body: row.body,
    fields: row.fields,
    classification: row.classification,
    reviewBy: row.reviewBy,
    archived: row.archivedAt !== null,
    tags: carried.tags.map((tag) => ({ id: tag.id, name: tag.name })),
    externalRefs: carried.externalRefs.map((reference) => ({
      provider: reference.provider,
      objectType: reference.objectType,
      externalId: reference.externalId,
      displayName: reference.displayName,
    })),
    actorKind: provenance.actorKind,
    actorAccountId: provenance.actorAccountId,
    actorCredentialId: provenance.actorCredentialId,
    surface: provenance.surface,
    summary: provenance.summary,
    sources: [...provenance.sources],
    revertedFrom: provenance.revertedFrom,
    createdAt: row.updatedAt,
  })
}
