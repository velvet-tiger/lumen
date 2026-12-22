import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'

import type { Database } from '../db/connection.ts'
import { fixtureBooking } from './fixtureInstance/schema.ts'

/** Rows of the fixture instance's own table, for tests of extensions. */

export type StoredBooking = typeof fixtureBooking.$inferSelect

export async function addBooking(db: Database, workspaceId: string, label: string, places = 1): Promise<StoredBooking> {
  const [row] = await db.insert(fixtureBooking).values({ id: randomUUID(), workspaceId, label, places, sources: [] }).returning()

  if (row === undefined) {
    throw new Error('The booking was not stored')
  }

  return row
}

/** A workspace's bookings, by label. */
export function bookingsIn(db: Database, workspaceId: string): Promise<StoredBooking[]> {
  return db.select().from(fixtureBooking).where(eq(fixtureBooking.workspaceId, workspaceId)).orderBy(fixtureBooking.label)
}
