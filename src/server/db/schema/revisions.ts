import { sql } from 'drizzle-orm'
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from 'drizzle-orm/pg-core'

import { AUDIT_ACTOR_KINDS, AUDIT_SURFACES } from './audit.ts'
import { record } from './records.ts'

/**
 * Revisions (plan §9.1, ADR-0013): every saved change to a record, kept as a
 * full copy of the record after the change, with who made it, where from, a
 * short summary and the sources it was based on.
 *
 * A record's revision `n` is its row here with `revision = n`. Every write
 * that raises `record.revision` inserts exactly one row, in the same
 * transaction (`db/revisionWrites.ts`), so the primary key holds the history
 * in step with the record.
 *
 * The record key is the pair (record_id, workspace_id), like `record_tag`, so
 * a revision is always in its record's workspace. A hard delete of the record
 * takes its revisions with it; the audit entry of the delete stays.
 *
 * `owner_id` has no key: a Person named as owner only in an old revision must
 * not stop that Person being deleted. Tags are copied with their names at the
 * time, so a later rename does not change history.
 *
 * Migration 0015 adds the trigger that keeps rows as written (hardened by
 * 0016 with a fixed search path): no UPDATE, and
 * no DELETE except the cascade from the record's own delete. It also gives
 * every record that existed before it one revision, at its current number.
 *
 * Migration 0029 lets one function remove a revision's content, and only
 * that. It sets `redacted_at` and `redacted_by_account_id` (ADR-0021).
 *
 * Migration 0034 adds `external_refs` (ADR-0026): the record's external
 * references at that revision, by the name each had, as tags are kept.
 * Revisions made before it hold none. Removing a revision's content keeps
 * them, as it keeps the tags.
 */

/**
 * Who made a revision. The audit log's kinds, less `anonymous`, which never
 * writes a record, plus `system`: Lumen itself, for the revisions migration
 * 0015 made for records that existed before history was kept.
 */
export const REVISION_ACTOR_KINDS = [...AUDIT_ACTOR_KINDS.filter((kind) => kind !== 'anonymous'), 'system'] as const

/** Where a revision came from: the audit log's surfaces, plus `migration` for the revisions migration 0015 made. */
export const REVISION_SURFACES = [...AUDIT_SURFACES, 'migration'] as const

/** The longest change summary. */
export const REVISION_SUMMARY_MAX_CHARACTERS = 500

/** The most sources one revision may cite. */
export const REVISION_SOURCES_MAX = 20

/** The longest source: a URL, a file path or a ticket id. */
export const REVISION_SOURCE_MAX_CHARACTERS = 2_000

const oneOf = (column: string, values: readonly string[]) => sql.raw(`${column} in (${values.map((value) => `'${value}'`).join(', ')})`)

export const recordRevision = pgTable(
  'record_revision',
  {
    recordId: text().notNull(),
    // The record's workspace: the key below includes it.
    workspaceId: text().notNull(),
    revision: integer().notNull(),
    title: text().notNull(),
    slug: text().notNull(),
    status: text().notNull(),
    ownerId: text(),
    body: text().notNull(),
    fields: jsonb().notNull(),
    classification: text(),
    reviewBy: date({ mode: 'string' }),
    archived: boolean().notNull(),
    // An array of { id, name }, the record's tags after the change, by name.
    tags: jsonb().notNull(),
    // An array of { provider, objectType, externalId, displayName }: the record's external references after the change (ADR-0026).
    externalRefs: jsonb().notNull().default(sql`'[]'::jsonb`),
    actorKind: text().notNull(),
    actorAccountId: text(),
    // An API key or OAuth client id, once those exist (VEL-542, L2).
    actorCredentialId: text(),
    surface: text().notNull(),
    summary: text(),
    // An array of strings: URLs, file paths or ticket ids.
    sources: jsonb().notNull().default(sql`'[]'::jsonb`),
    // For a revert: the revision whose content this one restored.
    revertedFrom: integer(),
    // Set once a platform admin removed this revision's content (ADR-0021). The
    // content columns then hold the placeholders migration 0029's function writes.
    redactedAt: timestamp({ withTimezone: true }),
    redactedByAccountId: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    primaryKey({ name: 'record_revision_pkey', columns: [table.recordId, table.revision] }),
    foreignKey({
      name: 'record_revision_record_fk',
      columns: [table.recordId, table.workspaceId],
      foreignColumns: [record.id, record.workspaceId],
    }).onDelete('cascade'),
    check('record_revision_revision_check', sql`revision >= 1`),
    check('record_revision_actor_kind_check', oneOf('actor_kind', REVISION_ACTOR_KINDS)),
    check('record_revision_surface_check', oneOf('surface', REVISION_SURFACES)),
    check('record_revision_summary_check', sql.raw(`summary is null or length(summary) between 1 and ${REVISION_SUMMARY_MAX_CHARACTERS}`)),
    check('record_revision_sources_check', sql`jsonb_typeof(sources) = 'array'`),
    check('record_revision_tags_check', sql`jsonb_typeof(tags) = 'array'`),
    check('record_revision_external_refs_check', sql`jsonb_typeof(external_refs) = 'array'`),
    check('record_revision_fields_check', sql`jsonb_typeof(fields) = 'object'`),
    check('record_revision_reverted_from_check', sql`reverted_from is null or (reverted_from >= 1 and reverted_from < revision)`),
    check('record_revision_redacted_check', sql`(redacted_at is null) = (redacted_by_account_id is null)`),
    // The activity feed reads one workspace's revisions newest first, in the order of this index (VEL-551).
    index('record_revision_workspace_feed_idx').on(table.workspaceId, table.createdAt.desc(), table.recordId.desc(), table.revision.desc()),
  ],
)
