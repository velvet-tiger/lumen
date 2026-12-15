import { useEffect, useState } from 'react'

import { messageOf } from '../api/request.ts'
import { Button } from '../components/ui/button.tsx'
import { fetchExternalContacts, isOpenableUrl } from './recordApi.ts'
import type { ExternalContact, ExternalContacts } from './recordApi.ts'
import { contactsFailureMessage } from './recordMessages.ts'

/**
 * The people at an outside item, such as a Vendor's Kelpie company (VEL-559).
 * They are read live when a person opens the list, and they leave the page
 * when it closes. Lumen never stores them. A refused read says so under the
 * reference, and the rest of the record still loads.
 */
export function ExternalRefContacts({
  workspaceSlug,
  recordId,
  refId,
  providerName,
}: {
  readonly workspaceSlug: string
  readonly recordId: string
  readonly refId: string
  /** What a person reads for the outside system, such as "Kelpie". */
  readonly providerName: string
}) {
  const [open, setOpen] = useState(false)

  return (
    <div className="flex flex-col gap-2">
      <span>
        <Button type="button" variant="secondary" size="sm" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Hide contacts' : 'Show contacts'}
        </Button>
      </span>
      {open ? <ContactsList key={refId} workspaceSlug={workspaceSlug} recordId={recordId} refId={refId} providerName={providerName} /> : null}
    </div>
  )
}

/** Where a contacts read has got to. */
type ContactsState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'loaded'; readonly value: ExternalContacts }
  | { readonly kind: 'refused'; readonly message: string }

/** The contacts for one reference. Aborts a read still in flight when the reference changes or the list closes. */
function useContacts(workspaceSlug: string, recordId: string, refId: string): ContactsState {
  const [state, setState] = useState<ContactsState>({ kind: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    const settle = (next: ContactsState): void => {
      if (!controller.signal.aborted) {
        setState(next)
      }
    }

    fetchExternalContacts(workspaceSlug, recordId, refId, controller.signal).then(
      (answer) =>
        settle(answer.kind === 'ok' ? { kind: 'loaded', value: answer.value } : { kind: 'refused', message: contactsFailureMessage(answer.error, answer.detail) }),
      (error: unknown) => settle({ kind: 'refused', message: contactsFailureMessage('external_unavailable', messageOf(error)) }),
    )

    return () => controller.abort()
  }, [workspaceSlug, recordId, refId])

  return state
}

function ContactsList({
  workspaceSlug,
  recordId,
  refId,
  providerName,
}: {
  readonly workspaceSlug: string
  readonly recordId: string
  readonly refId: string
  readonly providerName: string
}) {
  const state = useContacts(workspaceSlug, recordId, refId)

  switch (state.kind) {
    case 'loading':
      return <p className="text-ink-muted">Loading contacts…</p>
    case 'refused':
      return <p className="text-danger">{state.message}</p>
    case 'loaded':
      return <ContactsReadout value={state.value} providerName={providerName} />
  }
}

function ContactsReadout({ value, providerName }: { readonly value: ExternalContacts; readonly providerName: string }) {
  if (value.contacts.length === 0) {
    return <p className="text-ink-muted">{providerName} lists no people at this company.</p>
  }

  return (
    <div className="flex flex-col gap-2">
      <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
        {value.contacts.map((contact) => (
          <ContactRow key={contact.externalId} contact={contact} providerName={providerName} />
        ))}
      </ul>
      <p className="text-ink-muted">Read live from {providerName}. Lumen does not keep these people.</p>
      {value.truncated ? <p className="text-ink-muted">Lumen shows only the first page of people. {providerName} holds more.</p> : null}
    </div>
  )
}

function ContactRow({ contact, providerName }: { readonly contact: ExternalContact; readonly providerName: string }) {
  return (
    <li className="flex flex-col gap-0.5 px-3 py-2 text-sm">
      <span className="font-medium text-ink">{contact.name}</span>
      {contact.titles.length === 0 ? null : <span className="text-ink-muted">{contact.titles.join(' · ')}</span>}
      {contact.email === null ? null : <span className="text-ink-muted">{contact.email}</span>}
      {isOpenableUrl(contact.url) ? (
        <a className="text-accent hover:underline" href={contact.url} target="_blank" rel="noopener noreferrer">
          Open in {providerName}
        </a>
      ) : null}
    </li>
  )
}
