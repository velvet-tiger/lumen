import { and, asc, count, eq, ne, or } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'

import type { DatabaseExecutor } from './connection.ts'
import { record, recordLink, workspace } from './schema/index.ts'
import { farEndNotHiddenInScope, linksTouching, ownedBy, ownerOf } from './workspaceScope.ts'
import type { VisibleRecord, WorkspaceScope } from './workspaceScope.ts'

/**
 * Reads of links and of the records at their far ends (plan §5.4, ADR-0008).
 * They read under the scope module's link-end exception: the far end's id,
 * type and workspace only, in any workspace. The far end's title, status and
 * fields are read with `withinScope` (`db/recordReads.ts`), never here.
 * Changes nothing.
 */

export type LinkRow = typeof recordLink.$inferSelect

/** What a link change row needs of a link: never its note. */
export type LinkChangeSubject = Pick<LinkRow, 'id' | 'workspaceId' | 'sourceId' | 'targetId' | 'kind'>

/** Which way a link points, seen from the record being read. */
export type LinkDirection = 'outgoing' | 'incoming'

/** The record at the far end of a link: never its title, status or fields. */
export interface LinkFarEnd {
  readonly id: string
  /** For the link's label. A caller who cannot see the record is never shown it. */
  readonly type: string
  readonly workspaceId: string
  readonly workspaceSlug: string
  readonly workspaceName: string
}

export interface LinkEndRow {
  readonly link: LinkRow
  readonly far: LinkFarEnd
}

const farEndColumns = {
  id: record.id,
  type: record.type,
  workspaceId: workspace.id,
  workspaceSlug: workspace.slug,
  workspaceName: workspace.name,
}

/**
 * The links from `seen` (outgoing) or to it (incoming), oldest first, with
 * the record at the other end. At most `limit` rows.
 */
export async function listLinkEnds(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  seen: VisibleRecord,
  direction: LinkDirection,
  limit: number,
): Promise<readonly LinkEndRow[]> {
  const nearColumn = direction === 'outgoing' ? recordLink.sourceId : recordLink.targetId
  const farColumn = direction === 'outgoing' ? recordLink.targetId : recordLink.sourceId

  return db
    .select({ link: recordLink, far: farEndColumns })
    .from(recordLink)
    .innerJoin(record, eq(record.id, farColumn))
    .innerJoin(workspace, eq(workspace.id, record.workspaceId))
    .where(and(linksTouching(scope, seen), eq(nearColumn, seen.id), farEndNotHiddenInScope(scope)))
    .orderBy(asc(recordLink.createdAt), asc(recordLink.id))
    .limit(limit)
}

/** `seen`'s owner as a far end, or null when it has none. */
export async function findOwnerEnd(db: DatabaseExecutor, scope: WorkspaceScope, seen: VisibleRecord): Promise<LinkFarEnd | null> {
  const [row] = await db
    .select(farEndColumns)
    .from(record)
    .innerJoin(workspace, eq(workspace.id, record.workspaceId))
    .where(and(ownerOf(scope, seen), farEndNotHiddenInScope(scope)))
    .limit(1)

  return row ?? null
}

/** The records that name `seen` as owner, archived ones too, oldest first. At most `limit` rows. */
export async function listOwnedEnds(db: DatabaseExecutor, scope: WorkspaceScope, seen: VisibleRecord, limit: number): Promise<readonly LinkFarEnd[]> {
  return db
    .select(farEndColumns)
    .from(record)
    .innerJoin(workspace, eq(workspace.id, record.workspaceId))
    .where(and(ownedBy(scope, seen), farEndNotHiddenInScope(scope)))
    .orderBy(asc(record.createdAt), asc(record.id))
    .limit(limit)
}

function touching(recordId: string): SQL | undefined {
  return or(eq(recordLink.sourceId, recordId), eq(recordLink.targetId, recordId))
}

/**
 * The links to the record from other records, in any workspace. For a
 * platform admin's hard delete only, which records each one's removal for
 * the source that keeps its history (ADR-0018).
 */
export async function listLinksFromOthersForPlatformAdmin(db: DatabaseExecutor, recordId: string): Promise<readonly LinkChangeSubject[]> {
  return db
    .select({ id: recordLink.id, workspaceId: recordLink.workspaceId, sourceId: recordLink.sourceId, targetId: recordLink.targetId, kind: recordLink.kind })
    .from(recordLink)
    .where(and(eq(recordLink.targetId, recordId), ne(recordLink.sourceId, recordId)))
}

/**
 * How many links touch the record, either way, in any workspace. For a
 * platform admin's hard delete only, which removes them all and records the
 * number (ADR-0005, ADR-0008). Gives back no content.
 */
export async function countLinksForPlatformAdmin(db: DatabaseExecutor, recordId: string): Promise<number> {
  const [row] = await db.select({ links: count() }).from(recordLink).where(touching(recordId))

  return row?.links ?? 0
}

/**
 * The targets of the links of `kind` from `seen` to records of `targetType`,
 * in any workspace, archived far ends and far ends hidden from the caller
 * included (VEL-608). The link service reads them for a link a type allows
 * only once. Gives back ids only, which the caller compares and never shows.
 */
export async function listLinkTargetsFromOfKind(
  db: DatabaseExecutor,
  scope: WorkspaceScope,
  seen: VisibleRecord,
  link: { readonly kind: string; readonly targetType: string },
): Promise<readonly string[]> {
  const rows = await db
    .select({ targetId: recordLink.targetId })
    .from(recordLink)
    .innerJoin(record, eq(record.id, recordLink.targetId))
    .where(and(linksTouching(scope, seen), eq(recordLink.sourceId, seen.id), eq(recordLink.kind, link.kind), eq(record.type, link.targetType)))

  return rows.map((row) => row.targetId)
}
