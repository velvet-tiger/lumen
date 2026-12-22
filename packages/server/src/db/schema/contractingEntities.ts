import { sql } from 'drizzle-orm'
import { check, pgTable, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core'

/**
 * Contracting entities (VEL-601, ADR-0025): the legal entities a Vendor's
 * contract or a policy Page names. A platform admin keeps the list, so a new
 * company needs no deploy.
 *
 * The list is organisation-wide, so the table has no workspace id. It is not
 * workspace-owned data and sits outside the workspace scope
 * (`db/workspaceScope.ts`): every caller reads the same list.
 *
 * Record fields store the `key`, which never changes after create, so a
 * rename changes no record. An entry is archived, never deleted: records keep
 * naming it.
 */

/** The longest key and the longest name. */
export const CONTRACTING_ENTITY_KEY_MAX_CHARACTERS = 100
export const CONTRACTING_ENTITY_NAME_MAX_CHARACTERS = 100

/** Lower-case letters, digits and single underscores, as record field values are written. */
export const CONTRACTING_ENTITY_KEY_PATTERN = '^[a-z0-9]+(?:_[a-z0-9]+)*$'

export const contractingEntity = pgTable(
  'contracting_entity',
  {
    id: uuid().primaryKey(),
    key: text().notNull(),
    name: text().notNull(),
    archivedAt: timestamp({ withTimezone: true }),
    createdAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp({ withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // The service maps a clash on these to `contracting_entity_key_taken` and `contracting_entity_name_taken`.
    uniqueIndex('contracting_entity_key_unique').on(table.key),
    uniqueIndex('contracting_entity_name_unique').on(sql`lower(${table.name})`),
    check(
      'contracting_entity_key_check',
      sql.raw(`key ~ '${CONTRACTING_ENTITY_KEY_PATTERN}' and length(key) <= ${CONTRACTING_ENTITY_KEY_MAX_CHARACTERS}`),
    ),
    check('contracting_entity_name_check', sql.raw(`name = btrim(name) and length(name) between 1 and ${CONTRACTING_ENTITY_NAME_MAX_CHARACTERS}`)),
  ],
)
