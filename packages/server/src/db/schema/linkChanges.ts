import { sql } from 'drizzle-orm'
import { check, foreignKey, index, jsonb, pgTable, text, timestamp } from 'drizzle-orm/pg-core'

import { AUDIT_ACTOR_KINDS, AUDIT_SURFACES } from './audit.ts'
import { record } from './records.ts'
import { REVISION_SUMMARY_MAX_CHARACTERS } from './revisions.ts'

/**
 * Link changes (VEL-545, ADR-0018): who made or removed a link, where from,
 * why and from what. Links are not part of a record's revisions (ADR-0013),
 * so this table keeps their provenance, as `record_revision` does for
 * records. One row for each link made or removed, written in the same
 * transaction as the change.
 *
 * A row belongs to the link's source record, in its workspace, like the link
 * itself. The key is the pair (record_id, workspace_id), so a hard delete of
 * the source record takes its link changes with it. `link_id` and
 * `target_id` have no key: a removed link is gone, and a target may be
 * deleted while its history stays.
 *
 * The migration adds a trigger that keeps rows as written, as for revisions:
 * no UPDATE, no TRUNCATE, and no DELETE except the cascade from the source
 * record's delete.
 */

/** What happened to the link. */
export const LINK_CHANGE_ACTIONS = ['created', 'deleted'] as const

/** Who changed it: the audit log's kinds, less `anonymous`, which never changes a link. */
export const LINK_CHANGE_ACTOR_KINDS = AUDIT_ACTOR_KINDS.filter((kind) => kind !== 'anonymous')

const oneOf = (column: string, values: readonly string[]) => sql.raw(`${column} in (${values.map((value) => `'${value}'`).join(', ')})`)

export const recordLinkChange = pgTable(
  'record_link_change',
  {
    id: text().primaryKey(),
    linkId: text().notNull(),
    // The link's source record, and its workspace: the key below includes it.
    recordId: text().notNull(),
    workspaceId: text().notNull(),
    targetId: text().notNull(),
    kind: text().notNull(),
    action: text().notNull(),
    actorKind: text().notNull(),
    actorAccountId: text(),
    // An API key or OAuth client id.
    actorCredentialId: text(),
    surface: text().notNull(),
    summary: text(),
    // An array of strings: URLs, file paths or ticket ids.
    sources: jsonb().notNull().default(sql`'[]'::jsonb`),
    createdAt: timestamp({ withTimezone: true }).notNull(),
  },
  (table) => [
    foreignKey({
      name: 'record_link_change_record_fk',
      columns: [table.recordId, table.workspaceId],
      foreignColumns: [record.id, record.workspaceId],
    }).onDelete('cascade'),
    index('record_link_change_record_idx').on(table.recordId, table.workspaceId),
    // A record's link history reads the changes made to it as well as from it, newest first (VEL-581).
    index('record_link_change_target_idx').on(table.targetId, table.createdAt.desc(), table.id.desc()),
    check('record_link_change_action_check', oneOf('action', LINK_CHANGE_ACTIONS)),
    check('record_link_change_actor_kind_check', oneOf('actor_kind', LINK_CHANGE_ACTOR_KINDS)),
    check('record_link_change_surface_check', oneOf('surface', AUDIT_SURFACES)),
    check('record_link_change_summary_check', sql.raw(`summary is null or length(summary) between 1 and ${REVISION_SUMMARY_MAX_CHARACTERS}`)),
    check('record_link_change_sources_check', sql`jsonb_typeof(sources) = 'array'`),
  ],
)
