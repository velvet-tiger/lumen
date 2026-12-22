import { useState } from 'react'

import { callLumen, extensionPath, Panel, ReadStatus, refusalMessage, useLumenRead } from '../index.ts'
import type { PanelProps } from '../index.ts'
import { BOOKING_MESSAGES, bookingListSchema } from './bookings.ts'

/** The fixture instance's own record panel (ADR-0034): the bookings for the record, and a button that adds one. */
export function RecordBookingsPanel({ workspace, record, reloadRecord }: PanelProps) {
  const bookings = extensionPath('bookings', workspace.slug, '/bookings')
  const { state, reload } = useLumenRead(bookings, bookingListSchema.parse)
  const [problem, setProblem] = useState<string | null>(null)

  const add = async (): Promise<void> => {
    const result = await callLumen({ method: 'POST', path: bookings, body: { label: record.title, places: 1, record_id: record.id } }, () => undefined)

    setProblem(result.kind === 'refused' ? refusalMessage(result.error, BOOKING_MESSAGES) : null)
    reload()
    reloadRecord()
  }

  return (
    <Panel title="Bookings">
      <ReadStatus state={state} what="the bookings" />
      {state.kind === 'loaded' ? (
        <ul aria-label="Bookings for this record">
          {state.value.bookings
            .filter((booking) => booking.record_id === record.id)
            .map((booking) => (
              <li key={booking.id}>{booking.label}</li>
            ))}
        </ul>
      ) : null}
      {workspace.role === 'viewer' || record.archived ? null : (
        <button type="button" onClick={() => void add()}>
          Book for {record.title}
        </button>
      )}
      {problem === null ? null : <p role="alert">{problem}</p>}
    </Panel>
  )
}
