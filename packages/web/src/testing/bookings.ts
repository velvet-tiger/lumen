import { z } from 'zod'

/** What the fixture instance's bookings extension answers, for its screen and panel. */
export const bookingSchema = z.object({ id: z.string(), label: z.string(), places: z.number(), record_id: z.string().nullable() })
export const bookingListSchema = z.object({ bookings: z.array(bookingSchema), total: z.number() })

export const BOOKING_MESSAGES = { label_taken: 'Another booking has that label.' } as const
