import { sql } from 'drizzle-orm'
import { check, foreignKey, integer, jsonb, pgTable, text, unique } from 'drizzle-orm/pg-core'

import { record, workspace } from '../../schema.ts'

/**
 * The fixture instance's own table: places booked in a workspace. Written as an
 * instance would write one, with the entry it would import from.
 *
 * To change it, edit this file and generate a migration from `packages/server`:
 *
 *   npx drizzle-kit generate --dialect=postgresql --casing=snake_case \
 *     --schema=./src/testing/fixtureInstance/schema.ts --out=./src/testing/fixtureInstance/migrations
 */
export const fixtureBooking = pgTable(
  'fixture_booking',
  {
    id: text().primaryKey(),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id),
    label: text().notNull(),
    places: integer().notNull(),
    // What the booking is for. A record of the same workspace, which the two-column key below makes sure of.
    recordId: text(),
    summary: text(),
    sources: jsonb().$type<readonly string[]>().notNull(),
  },
  (table) => [
    unique('fixture_booking_label_unique').on(table.workspaceId, table.label),
    foreignKey({ name: 'fixture_booking_record_fk', columns: [table.recordId, table.workspaceId], foreignColumns: [record.id, record.workspaceId] }).onDelete('cascade'),
    check('fixture_booking_places_check', sql`${table.places} > 0`),
  ],
)
