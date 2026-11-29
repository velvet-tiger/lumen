import { sql } from 'drizzle-orm'
import { check, foreignKey, index, pgTable, text, timestamp, unique } from 'drizzle-orm/pg-core'

import { user } from './auth.ts'
import { record } from './records.ts'
import { workspace } from './workspaces.ts'

/**
 * Links between records (plan §5.4, ADR-0008): a named relation from a
 * source record to a target record, in any workspace. Foreign keys, not ids
 * inside JSON, so the database keeps both ends real.
 *
 * `workspace_id` is the source record's workspace: a link belongs to the
 * record that makes it, and the person who made it needed edit rights there.
 * The source key is the pair (source_id, workspace_id) against the record's
 * (id, workspace_id), so the two can never disagree. A record never moves
 * workspace, and if one did the update would be refused while it had links.
 *
 * Deleting a record (a platform admin's hard delete of an archived record)
 * removes every link that touches it, both ways. Archiving removes nothing.
 */

/** The longest note a link may carry. */
export const RECORD_LINK_NOTE_MAX_CHARACTERS = 500

/** A link kind follows the type registry's naming rule: lower-case letters and underscores. */
export const RECORD_LINK_KIND_PATTERN = '^[a-z][a-z_]*$'

export const recordLink = pgTable(
  'record_link',
  {
    id: text().primaryKey(),
    // Restrict, like records: a workspace delete made by hand must not take links with it.
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: 'restrict' }),
    sourceId: text().notNull(),
    targetId: text()
      .notNull()
      .references(() => record.id, { onDelete: 'cascade' }),
    // Checked against the source type's declared links in code (`records/recordTypes.ts`).
    kind: text().notNull(),
    note: text(),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    // The account that made the link. Kept when the account goes: the audit log names it too.
    createdBy: text().references(() => user.id, { onDelete: 'set null' }),
  },
  (table) => [
    foreignKey({
      name: 'record_link_source_fk',
      columns: [table.sourceId, table.workspaceId],
      foreignColumns: [record.id, record.workspaceId],
    }).onDelete('cascade'),
    // The service maps a clash on this to `link_exists` (db/linkConstraints.ts). It also serves reads by source.
    unique('record_link_source_id_target_id_kind_unique').on(table.sourceId, table.targetId, table.kind),
    index('record_link_target_id_idx').on(table.targetId),
    check('record_link_not_self_check', sql`source_id <> target_id`),
    check('record_link_kind_check', sql.raw(`kind ~ '${RECORD_LINK_KIND_PATTERN}'`)),
    check('record_link_note_check', sql.raw(`note is null or length(note) between 1 and ${RECORD_LINK_NOTE_MAX_CHARACTERS}`)),
  ],
)
