import { sql } from 'drizzle-orm'
import { check, foreignKey, index, pgTable, primaryKey, text, timestamp, unique, uniqueIndex } from 'drizzle-orm/pg-core'

import { record } from './records.ts'
import { workspace } from './workspaces.ts'

/**
 * Tags (plan §5.2, ADR-0009): the areas of the business a record belongs to,
 * such as HR or IT. Each workspace has its own list. Flat for now: a parent
 * column can be added later by migration.
 *
 * A record's tags sit in `record_tag`. Both of its foreign keys name the pair
 * (id, workspace_id), so a record can only carry a tag from its own
 * workspace, and the database keeps that true whatever the code does.
 *
 * A tag in use cannot be deleted: the tag key restricts it. Archiving hides
 * a tag from pickers and leaves it on the records that have it.
 */

/** The longest tag name, after trimming. */
export const TAG_NAME_MAX_CHARACTERS = 80

export const tag = pgTable(
  'tag',
  {
    id: text().primaryKey(),
    // Restrict, like records: a workspace delete made by hand must not take its tags with it.
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: 'restrict' }),
    name: text().notNull(),
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // The service maps a clash on this to `tag_name_taken` (db/tagConstraints.ts). "HR" and "hr" are one tag.
    uniqueIndex('tag_workspace_id_name_unique').on(table.workspaceId, sql`lower(${table.name})`),
    // The id is unique alone. This pair is what `record_tag` names, so a record's tag is always from its workspace.
    unique('tag_id_workspace_id_unique').on(table.id, table.workspaceId),
    check('tag_name_check', sql.raw(`name = btrim(name) and length(name) between 1 and ${TAG_NAME_MAX_CHARACTERS}`)),
  ],
)

export const recordTag = pgTable(
  'record_tag',
  {
    recordId: text().notNull(),
    tagId: text().notNull(),
    // The record's workspace, which is also the tag's: both keys below include it.
    workspaceId: text().notNull(),
  },
  (table) => [
    primaryKey({ name: 'record_tag_pkey', columns: [table.recordId, table.tagId] }),
    // Deleting a record (a platform admin's hard delete) takes its tags off with it.
    foreignKey({
      name: 'record_tag_record_fk',
      columns: [table.recordId, table.workspaceId],
      foreignColumns: [record.id, record.workspaceId],
    }).onDelete('cascade'),
    // A tag still on a record cannot be deleted. Archive it instead.
    foreignKey({
      name: 'record_tag_tag_fk',
      columns: [table.tagId, table.workspaceId],
      foreignColumns: [tag.id, tag.workspaceId],
    }).onDelete('restrict'),
    // Serves the list filter, and the in-use check before a delete.
    index('record_tag_tag_id_idx').on(table.tagId),
  ],
)
