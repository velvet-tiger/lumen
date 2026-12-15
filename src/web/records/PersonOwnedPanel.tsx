import { Link } from 'react-router'

import { useApiRead } from '../api/useApiRead.ts'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { sectionForRecordType, useRail } from '../shell/sections.ts'
import { PanelHeading } from './panelHeadings.tsx'
import { PersonKelpieMatches } from './PersonKelpieMatches.tsx'
import { fetchPersonPage } from './recordApi.ts'
import type { PersonPage } from './recordApi.ts'
import { formatCalendarDate, statusLabel } from './recordLabels.ts'
import { recordPath } from './recordSections.ts'
import { humanise } from './fieldControls.ts'

/**
 * A Person's page (plan §5.3): whether a member of their workspace signs in
 * with their work email, their Kelpie user in their own workspace's
 * connection, shown to that workspace's owners only (VEL-561, ADR-0031), and
 * every current record they own in the workspaces the reader can reach. A
 * record in a workspace the reader cannot reach is never listed.
 */
export function PersonOwnedPanel({ recordId }: { readonly recordId: string }) {
  const page = useApiRead((signal) => fetchPersonPage(recordId, signal), `person:${recordId}`)

  return (
    <section aria-labelledby="owns-heading" className="flex flex-col gap-2">
      <PanelHeading id="owns-heading" className="text-sm font-semibold text-ink">
        Owns
      </PanelHeading>
      {page.state.kind === 'loaded' ? <OwnedList page={page.state.value} /> : <ReadStatus state={page.state} what="what this person owns" />}
    </section>
  )
}

function OwnedList({ page }: { readonly page: PersonPage }) {
  const rail = useRail()

  return (
    <>
      <p className="text-sm text-ink-muted">
        {page.hasAccount ? 'A member of this workspace signs in with this work email.' : 'No member of this workspace signs in with this work email yet.'}
      </p>
      <PersonKelpieMatches matches={page.kelpie} />
      {page.owned.length === 0 ? (
        <p className="rounded-lg border border-border bg-surface p-5 text-ink-muted">Owns no current records in the workspaces you can see.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
          {page.owned.map((owned) => {
            const section = sectionForRecordType(rail, owned.type)

            return (
              <li key={owned.id} className="flex flex-wrap items-baseline justify-between gap-2 p-3 text-sm">
                <span className="flex flex-col">
                  {section === undefined ? (
                    <span className="font-medium text-ink">{owned.title}</span>
                  ) : (
                    <Link className="font-medium text-accent hover:underline" to={recordPath(owned.workspace.slug, section.slug, owned.id)}>
                      {owned.title}
                    </Link>
                  )}
                  <span className="text-ink-muted">
                    {humanise(owned.type)} in {owned.workspace.name}
                  </span>
                </span>
                <span className="text-ink-muted">
                  {statusLabel(owned.status)}
                  {owned.reviewBy === null ? null : `, review by ${formatCalendarDate(owned.reviewBy)}`}
                </span>
              </li>
            )
          })}
        </ul>
      )}
      {page.ownedTruncated ? <p className="text-sm text-ink-muted">Showing the first {page.owned.length}. This person owns more.</p> : null}
    </>
  )
}
