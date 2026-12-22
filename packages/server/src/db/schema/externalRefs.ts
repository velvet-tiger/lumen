import { sql } from 'drizzle-orm'
import { check, foreignKey, index, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core'

import { record } from './records.ts'

/**
 * External references (VEL-557, ADR-0026): a record points at an item in an
 * outside system, such as a company in Kelpie, through a provider. Lumen
 * keeps the provider, the object type and the outside id, and a small
 * snapshot to show without calling the outside system: a name, a summary and
 * a link. Nothing else from the outside system is stored.
 *
 * The record key is the pair (record_id, workspace_id), like `record_tag`, so
 * a reference is always in its record's workspace. A hard delete of the
 * record takes its references with it.
 *
 * `source` is where in the provider the item lives, such as the Kelpie
 * workspace the connection reached. `gone_at` is set when the provider says
 * the item no longer exists: the reference is kept and marked, not removed.
 * `refreshed_at` is when the snapshot was last read from the provider.
 *
 * `created_by` is the account the reference was added for. It has no key, so
 * an account can be deleted while history names it, as revisions do.
 */

/** The longest name a snapshot keeps. Longer names are cut. */
export const EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS = 200

/** The longest summary a snapshot keeps. Longer summaries are cut. */
export const EXTERNAL_REF_SUMMARY_MAX_CHARACTERS = 500

/** The longest stage or status a snapshot keeps, such as a Kelpie pipeline stage label (VEL-560). Longer ones are cut. */
export const EXTERNAL_REF_STATUS_MAX_CHARACTERS = 100

/** The longest outside id Lumen stores. */
export const EXTERNAL_REF_ID_MAX_CHARACTERS = 200

/** The longest link to the outside item. */
export const EXTERNAL_REF_URL_MAX_CHARACTERS = 2_000

/** The longest provider-scoped source, such as a Kelpie workspace id. */
export const EXTERNAL_REF_SOURCE_MAX_CHARACTERS = 200

/** A provider's or an object type's name: lower-case letters and underscores. */
export const EXTERNAL_REF_NAME_PATTERN = '^[a-z][a-z_]{0,49}$'

export const externalRef = pgTable(
  'external_ref',
  {
    id: text().primaryKey(),
    recordId: text().notNull(),
    // The record's workspace: the key below includes it.
    workspaceId: text().notNull(),
    provider: text().notNull(),
    objectType: text().notNull(),
    externalId: text().notNull(),
    source: text(),
    displayName: text().notNull(),
    summary: text(),
    // Cached like the summary, and not kept in revisions (VEL-560).
    status: text(),
    url: text().notNull(),
    goneAt: timestamp({ withTimezone: true }),
    refreshedAt: timestamp({ withTimezone: true }).notNull(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    createdBy: text(),
  },
  (table) => [
    foreignKey({
      name: 'external_ref_record_fk',
      columns: [table.recordId, table.workspaceId],
      foreignColumns: [record.id, record.workspaceId],
    }).onDelete('cascade'),
    // One reference to an outside item per record. The service answers a repeat as `duplicate`.
    unique('external_ref_record_item_unique').on(table.recordId, table.provider, table.objectType, table.externalId),
    // A record's references, oldest first, and the list rows' names.
    index('external_ref_record_idx').on(table.recordId, table.workspaceId, table.createdAt),
    check('external_ref_provider_check', sql.raw(`provider ~ '${EXTERNAL_REF_NAME_PATTERN}'`)),
    check('external_ref_object_type_check', sql.raw(`object_type ~ '${EXTERNAL_REF_NAME_PATTERN}'`)),
    check('external_ref_external_id_check', sql.raw(`length(external_id) between 1 and ${EXTERNAL_REF_ID_MAX_CHARACTERS}`)),
    check('external_ref_source_check', sql.raw(`source is null or length(source) between 1 and ${EXTERNAL_REF_SOURCE_MAX_CHARACTERS}`)),
    check('external_ref_display_name_check', sql.raw(`length(display_name) between 1 and ${EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS}`)),
    check('external_ref_summary_check', sql.raw(`summary is null or length(summary) between 1 and ${EXTERNAL_REF_SUMMARY_MAX_CHARACTERS}`)),
    check('external_ref_status_check', sql.raw(`status is null or length(status) between 1 and ${EXTERNAL_REF_STATUS_MAX_CHARACTERS}`)),
    check('external_ref_url_check', sql.raw(`url ~ '^https?://' and length(url) <= ${EXTERNAL_REF_URL_MAX_CHARACTERS}`)),
  ],
)
