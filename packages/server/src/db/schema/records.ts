import { sql } from 'drizzle-orm'
import { check, customType, date, index, integer, jsonb, pgTable, text, timestamp, unique, uniqueIndex } from 'drizzle-orm/pg-core'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'

import { WORKSPACE_SLUG_PATTERN, workspace } from './workspaces.ts'

/**
 * Records (plan §4, §5.1, ADR-0006): one table for every type. The envelope
 * columns have real types and CHECK constraints. The typed fields sit in
 * `fields` and are checked in code against the type registry
 * (`packages/server/src/records/`), so `type` and `status` have no CHECK here: adding
 * a type or a status is a code change, not a migration.
 *
 * Tags (`tags.ts`, VEL-529), revisions (`revisions.ts`, VEL-527) and links
 * (`links.ts`, VEL-528) get their own tables. `revision` is the
 * optimistic-concurrency counter, and the number of the record's newest row
 * in `record_revision`.
 */

/**
 * The one classification scale, shared by every type that has one (plan
 * §5.6, ISO 27001 A.5.12). A record of a type without a classification
 * stores null.
 */
export const RECORD_CLASSIFICATIONS = ['none', 'internal', 'personal_information', 'health_information'] as const

/**
 * A record's slug appears in URLs, so it follows the workspace slug rule:
 * lower-case letters, digits and single hyphens.
 */
export const RECORD_SLUG_PATTERN = WORKSPACE_SLUG_PATTERN

/**
 * How much of a record's body the search index reads (ADR-0022). A tsvector
 * holds at most 1 MiB. A body of up to 1,000,000 characters of distinct words
 * would pass that and make the write fail, so only the start of the body is
 * indexed. With fields at their 256 KiB limit, this keeps the worst case under
 * the cap. `db/migrations.test.ts` writes that worst case.
 */
export const RECORD_SEARCH_BODY_CHARACTERS = 50_000

/** Postgres's `tsvector`, for the generated search column. Only the search index reads it. */
const tsvector = customType<{ data: string }>({
  dataType: () => 'tsvector',
})

export const record = pgTable(
  'record',
  {
    id: text().primaryKey(),
    // Restrict, unlike the membership tables, which cascade. A membership
    // means nothing without its workspace, but records are the content.
    // Lumen has no way to delete a workspace, and a delete made by hand
    // must not take every record with it.
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: 'restrict' }),
    type: text().notNull(),
    title: text().notNull(),
    slug: text().notNull(),
    status: text().notNull(),
    // A record of type `person`. The service checks the type. Links show it
    // as a derived `owned_by` link (ADR-0008); it stays stored here. Restrict: deleting a Person must not silently clear
    // the owner of records in any workspace, with no audit entry or revision.
    ownerId: text().references((): AnyPgColumn => record.id, { onDelete: 'restrict' }),
    // Markdown. May be empty.
    body: text().notNull(),
    fields: jsonb().notNull(),
    classification: text(),
    // A calendar date, read and written as `YYYY-MM-DD`.
    reviewBy: date({ mode: 'string' }),
    revision: integer().notNull(),
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    // Generated and stored by Postgres (ADR-0022): the title weighs most, then
    // every string value in the fields, then the start of the body. Never
    // written, and left out of `recordColumns` (db/recordReads.ts), so no
    // ordinary read carries it.
    searchVector: tsvector()
      .notNull()
      .generatedAlwaysAs(
        sql.raw(
          `setweight(to_tsvector('english'::regconfig, title), 'A') || setweight(jsonb_to_tsvector('english'::regconfig, fields, '["string"]'::jsonb), 'B') || setweight(to_tsvector('english'::regconfig, left(body, ${RECORD_SEARCH_BODY_CHARACTERS})), 'C')`,
        ),
      ),
  },
  (table) => [
    // The service maps a clash on this to `slug_taken` (db/recordConstraints.ts).
    unique('record_workspace_id_type_slug_unique').on(table.workspaceId, table.type, table.slug),
    // The id is unique alone. This pair is what a link's source key names, so a link's workspace is always its source's.
    unique('record_id_workspace_id_unique').on(table.id, table.workspaceId),
    index('record_workspace_id_type_idx').on(table.workspaceId, table.type),
    index('record_owner_id_idx').on(table.ownerId),
    index('record_review_by_idx').on(table.reviewBy),
    index('record_status_idx').on(table.status),
    index('record_search_vector_idx').using('gin', table.searchVector),
    // One work email, one Person, within a workspace (plan §5.3, ADR-0031). Only Persons: other types may repeat an address.
    uniqueIndex('record_person_workspace_email_unique').on(table.workspaceId, sql`lower(${table.fields} ->> 'email')`).where(sql`${table.type} = 'person'`),
    check('record_title_check', sql`length(btrim(title)) > 0`),
    check('record_slug_check', sql.raw(`slug ~ '${RECORD_SLUG_PATTERN}'`)),
    check(
      'record_classification_check',
      sql.raw(`classification is null or classification in (${RECORD_CLASSIFICATIONS.map((value) => `'${value}'`).join(', ')})`),
    ),
    check('record_fields_check', sql`jsonb_typeof(fields) = 'object'`),
    check('record_revision_check', sql`revision >= 1`),
  ],
)
