import { useState } from 'react'
import type { FormEvent } from 'react'

// From the package's entry, as an app imports them.
import { callLumen, extensionPath, Link, ReadStatus, refusalMessage, ScreenHeading, useLumenRead, useNavigate } from '../index.ts'
import type { ScreenProps } from '../index.ts'
import { BOOKING_MESSAGES, bookingListSchema, bookingSchema } from './bookings.ts'

/**
 * The fixture instance's own screen and its parts (ADR-0034), over the
 * bookings extension in `packages/server/src/testing/fixtureInstance/`.
 */

/** `/bookings` lists and adds. `/bookings/:id` shows one. */
export function BookingsScreen({ workspace, path, search, basePath }: ScreenProps) {
  const [id, ...rest] = path

  if (id === undefined) {
    return <BookingList workspace={workspace} basePath={basePath} minPlaces={search.get('places')} />
  }

  return rest.length === 0 ? (
    <OneBooking path={extensionPath('bookings', workspace.slug, `/bookings/${encodeURIComponent(id)}`)} basePath={basePath} />
  ) : (
    <ScreenHeading>No such booking page</ScreenHeading>
  )
}

function BookingList({ workspace, basePath, minPlaces }: Pick<ScreenProps, 'workspace' | 'basePath'> & { readonly minPlaces: string | null }) {
  const query = minPlaces === null ? '' : `?${new URLSearchParams({ min_places: minPlaces })}`
  const { state, reload } = useLumenRead(extensionPath('bookings', workspace.slug, `/bookings${query}`), bookingListSchema.parse)

  return (
    <>
      <ScreenHeading>Bookings in {workspace.name}</ScreenHeading>
      <ReadStatus state={state} what="the bookings" />
      {state.kind === 'loaded' ? (
        <ul aria-label="Bookings">
          {state.value.bookings.map((booking) => (
            <li key={booking.id}>
              <Link to={`${basePath}/${encodeURIComponent(booking.id)}`}>{booking.label}</Link>
            </li>
          ))}
        </ul>
      ) : null}
      {workspace.role === 'viewer' ? null : <AddBooking slug={workspace.slug} basePath={basePath} onRefused={reload} />}
    </>
  )
}

function AddBooking({ slug, basePath, onRefused }: { readonly slug: string; readonly basePath: string; readonly onRefused: () => void }) {
  const navigate = useNavigate()
  const [label, setLabel] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const add = async (event: FormEvent): Promise<void> => {
    event.preventDefault()

    try {
      const result = await callLumen({ method: 'POST', path: extensionPath('bookings', slug, '/bookings'), body: { label, places: 1 } }, bookingSchema.parse)

      if (result.kind === 'refused') {
        setProblem(refusalMessage(result.error, BOOKING_MESSAGES))
        onRefused()
      } else {
        navigate(`${basePath}/${encodeURIComponent(result.value.id)}`)
      }
    } catch (error: unknown) {
      setProblem(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <form onSubmit={(event) => void add(event)}>
      <label>
        Label <input value={label} onChange={(event) => setLabel(event.target.value)} />
      </label>
      <button type="submit">Add</button>
      {problem === null ? null : <p role="alert">{problem}</p>}
    </form>
  )
}

function OneBooking({ path, basePath }: { readonly path: string; readonly basePath: string }) {
  const { state } = useLumenRead(path, bookingSchema.parse)

  return (
    <>
      <ScreenHeading>{state.kind === 'loaded' ? state.value.label : 'Booking'}</ScreenHeading>
      <ReadStatus state={state} what="the booking" />
      {state.kind === 'loaded' ? <p>Places: {state.value.places}</p> : null}
      <Link to={basePath}>All bookings</Link>
    </>
  )
}
