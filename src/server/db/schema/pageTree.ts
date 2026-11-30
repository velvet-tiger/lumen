import { sql } from 'drizzle-orm'
import { check, foreignKey, index, pgTable, text, unique } from 'drizzle-orm/pg-core'

import { SORT_KEY_MAX_CHARACTERS, SORT_KEY_PATTERN } from '../../records/sortKeys.ts'

import { record } from './records.ts'

/**
 * The handbook tree (plan §5.3, ADR-0012): where each Page sits. One row per
 * Page, written in the same transaction as the Page itself, so every Page has
 * exactly one. The service checks that the record and its parent are Pages.
 *
 * Both keys name the pair (id, workspace_id), like `record_tag`, so a Page's
 * parent is always in the Page's own workspace, whatever the code does.
 *
 * `sort_key` orders a Page among its siblings. Keys are compared byte by
 * byte and leave room between them, so a move rewrites the moved row only
 * (`records/sortKeys.ts`). A key is at most 64 characters; past that the
 * parent's pages get fresh keys. Siblings never share a key.
 *
 * A hard delete of a Page takes its row with it. A Page that is still a
 * parent cannot be deleted: the parent key restricts it.
 */

export const pageTree = pgTable(
  'page_tree',
  {
    recordId: text().primaryKey(),
    // The Page's workspace, which is also its parent's: both keys below include it.
    workspaceId: text().notNull(),
    // Null: the Page is at the top of its workspace's handbook.
    parentId: text(),
    sortKey: text().notNull(),
  },
  (table) => [
    foreignKey({
      name: 'page_tree_record_fk',
      columns: [table.recordId, table.workspaceId],
      foreignColumns: [record.id, record.workspaceId],
    }).onDelete('cascade'),
    // A parent is never null-matched: Postgres checks a composite key only when every column has a value.
    foreignKey({
      name: 'page_tree_parent_fk',
      columns: [table.parentId, table.workspaceId],
      foreignColumns: [record.id, record.workspaceId],
    }).onDelete('restrict'),
    // Serves reading one Page's children, and the check before a hard delete.
    index('page_tree_parent_id_idx').on(table.parentId),
    index('page_tree_workspace_id_idx').on(table.workspaceId),
    check('page_tree_not_own_parent_check', sql`parent_id is null or parent_id <> record_id`),
    check('page_tree_sort_key_check', sql.raw(`sort_key ~ '${SORT_KEY_PATTERN}' and length(sort_key) <= ${SORT_KEY_MAX_CHARACTERS}`)),
    // Siblings never share a key. Nulls count as one group, so the top of a workspace is one set of siblings.
    // Migration 0014 makes it deferrable to the end of each statement, so one statement can give a parent's pages fresh keys.
    unique('page_tree_sibling_sort_key_unique').on(table.workspaceId, table.parentId, table.sortKey).nullsNotDistinct(),
  ],
)
