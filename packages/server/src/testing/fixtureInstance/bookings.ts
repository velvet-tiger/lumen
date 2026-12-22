import { randomUUID } from 'node:crypto'

import { eq, gte } from 'drizzle-orm'
import { z } from 'zod'

import { defineExtension, defineOperation } from '../../extensions/extension.ts'
import type { ExtensionContext, ExtensionOutcome, ExtensionRow, ExtensionWriteContext } from '../../extensions/extension.ts'
import type { ExtensionCore } from '../../extensions/extensionCore.ts'
import { visibleText } from '../../records/textRules.ts'
import { fixtureBooking } from './schema.ts'

/**
 * The fixture instance's extension: bookings of places in a workspace. Core's
 * tests of extensions call it through the real app and `/mcp`.
 */

type Booking = ExtensionRow<typeof fixtureBooking>

export interface BookingView {
  readonly id: string
  readonly label: string
  readonly places: number
  readonly record_id: string | null
}

const PLACES_MAX = 20

function toView({ id, label, places, recordId }: Booking): BookingView {
  return { id, label, places, record_id: recordId }
}

/** The one row a statement on an id gives back. */
function oneBooking([row]: readonly Booking[]): ExtensionOutcome<BookingView> {
  return row === undefined ? { kind: 'refused', refusal: 'not_found' } : { kind: 'ok', value: toView(row) }
}

function createBookingServices(core: ExtensionCore) {
  return {
    list: async ({ data }: ExtensionContext, { min_places: minPlaces, limit }: { readonly min_places?: number | undefined; readonly limit: number }) => {
      const where = minPlaces === undefined ? undefined : gte(fixtureBooking.places, minPlaces)
      const bookings = await data.select(fixtureBooking, { where, orderBy: fixtureBooking.label, limit })

      return { kind: 'ok' as const, value: { bookings: bookings.map(toView), total: await data.count(fixtureBooking, where) } }
    },

    get: async ({ data }: ExtensionContext, { id }: { readonly id: string }) => oneBooking(await data.select(fixtureBooking, { where: eq(fixtureBooking.id, id) })),

    add: ({ data, provenance }: ExtensionWriteContext, input: { readonly label: string; readonly places: number; readonly record_id?: string | undefined }) =>
      data.write(
        {
          action: 'booking_added',
          targetId: (booking: BookingView) => booking.id,
          constraints: { fixture_booking_label_unique: 'label_taken', fixture_booking_record_fk: 'record_missing' },
        },
        async (tx) =>
          oneBooking(
            await tx.insert(fixtureBooking, {
              id: randomUUID(),
              label: input.label,
              places: input.places,
              recordId: input.record_id ?? null,
              summary: provenance.summary ?? null,
              sources: provenance.sources ?? [],
            }),
          ),
      ),

    change: ({ data }: ExtensionWriteContext, { id, places }: { readonly id: string; readonly places: number }) =>
      data.write({ action: 'booking_changed', targetId: id }, async (tx) => {
        const [current] = await tx.selectForUpdate(fixtureBooking, { where: eq(fixtureBooking.id, id) })

        if (current !== undefined && places > PLACES_MAX) {
          return { kind: 'refused', refusal: 'too_many_places', issues: [{ path: 'places', message: `At most ${PLACES_MAX}` }] }
        }

        return oneBooking(await tx.update(fixtureBooking, { places }, eq(fixtureBooking.id, id)))
      }),

    remove: async ({ data, workspace }: ExtensionWriteContext, { id }: { readonly id: string }) => {
      const removed = await data.write({ action: 'booking_removed', targetId: id }, async (tx) => oneBooking(await tx.delete(fixtureBooking, eq(fixtureBooking.id, id))))
      core.logger.debug('bookings: remove finished', { workspaceId: workspace.id, outcome: removed.kind })

      return removed
    },
  }
}

const bookingId = z.string().min(1).max(200)
const placesInput = z.number().int().min(1)

export const bookingsExtension = defineExtension({
  namespace: 'bookings',
  tables: [fixtureBooking],
  createServices: createBookingServices,
  operations: (services) => [
    defineOperation({
      name: 'list',
      access: 'read',
      route: { method: 'GET', path: '/bookings' },
      input: { min_places: placesInput.optional(), limit: z.number().int().min(1).max(100).default(50) },
      tool: { title: 'List bookings', description: 'Lists a workspace’s bookings by label, with how many there are.' },
      run: services.list,
    }),
    // A route with no tool.
    defineOperation({ name: 'get', access: 'read', route: { method: 'GET', path: '/bookings/:id' }, input: { id: bookingId }, run: services.get }),
    defineOperation({
      name: 'add',
      access: 'write',
      route: { method: 'POST', path: '/bookings' },
      input: { label: visibleText(z.string().trim().min(1).max(100)), places: placesInput, record_id: bookingId.optional() },
      refusals: { label_taken: 409, record_missing: 422 },
      tool: { title: 'Add a booking', description: 'Books places in a workspace. record_id may name a record there that the booking is for.' },
      run: services.add,
    }),
    defineOperation({
      name: 'change',
      access: 'write',
      route: { method: 'PATCH', path: '/bookings/:id' },
      input: { id: bookingId, places: placesInput },
      refusals: { too_many_places: 422 },
      tool: { title: 'Change a booking', description: 'Changes how many places one booking holds, by its id.' },
      run: services.change,
    }),
    defineOperation({
      name: 'remove',
      access: 'write',
      route: { method: 'DELETE', path: '/bookings/:id' },
      input: { id: bookingId },
      tool: { title: 'Remove a booking', description: 'Removes one booking for good, by its id. There is no undo.' },
      run: services.remove,
    }),
  ],
})
