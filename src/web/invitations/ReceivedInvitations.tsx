import { useState } from 'react'
import { useNavigate } from 'react-router'

import { applyChange } from '../api/applyChange.ts'
import { refusalMessage } from '../api/refusalMessages.ts'
import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { acceptInvitation, declineInvitation, fetchReceivedInvitations } from '../api/workspaceApi.ts'
import type { ReceivedInvitation } from '../api/workspaceApi.ts'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { Button } from '../components/ui/button.tsx'
import { useSignedInSession } from '../session/sessionContext.ts'
import { sectionPath, useRail } from '../shell/sections.ts'
import { formatDate, roleLabel } from '../workspace/labels.ts'

/**
 * The signed-in person's own invitations to workspaces, with accept and
 * decline. After accepting, the session is read again, so the new workspace
 * is in it, and the person goes straight there.
 */
export function ReceivedInvitations() {
  const { refresh } = useSignedInSession()
  const navigate = useNavigate()
  const rail = useRail()
  const { state, reload } = useApiRead(fetchReceivedInvitations, 'received')
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const [busy, setBusy] = useState<string | null>(null)

  const accept = async (invitation: ReceivedInvitation): Promise<void> => {
    setBusy(invitation.id)
    const outcome = await applyChange(() => acceptInvitation(invitation.id))

    if (outcome.kind === 'failed') {
      setBusy(null)
      setNotice({ tone: 'error', text: outcome.message })
      // The invitation may have expired or been cancelled meanwhile.
      reload()
      return
    }

    try {
      await refresh()
    } catch (error: unknown) {
      setBusy(null)
      setNotice({ tone: 'error', text: `You joined ${invitation.workspace.name}, but Lumen could not reload your session: ${messageOf(error)} Reload the page.` })
      return
    }

    navigate(sectionPath(outcome.value, rail.landing.slug))
  }

  const decline = async (invitation: ReceivedInvitation): Promise<void> => {
    setBusy(invitation.id)
    const outcome = await applyChange(() => declineInvitation(invitation.id))
    setBusy(null)

    if (outcome.kind === 'failed') {
      setNotice({ tone: 'error', text: outcome.message })
      reload()
      return
    }

    setNotice({ tone: 'success', text: `Declined the invitation to ${invitation.workspace.name}.` })
    reload()
  }

  return (
    <section aria-labelledby="received-invitations-heading" className="flex flex-col gap-3">
      <h2 id="received-invitations-heading" className="text-sm font-semibold text-ink">
        Your invitations
      </h2>
      <Notice notice={notice} />
      {state.kind === 'loading' ? <p className="text-ink-muted">Loading your invitations…</p> : null}
      {state.kind === 'failed' ? <p className="text-danger">Could not load your invitations: {state.message}</p> : null}
      {state.kind === 'refused' ? <p className="text-danger">Could not load your invitations: {refusalMessage(state.error)}</p> : null}
      {state.kind === 'loaded' && state.value.length === 0 ? <p className="text-ink-muted">You have no invitations waiting.</p> : null}
      {state.kind === 'loaded' && state.value.length > 0 ? (
        <ul className="flex flex-col gap-3">
          {state.value.map((invitation) => (
            <li key={invitation.id} className="flex flex-col gap-3 rounded-md border border-border p-4 sm:flex-row sm:items-center">
              <div className="min-w-0 flex-1">
                <p className="font-medium text-ink">{invitation.workspace.name}</p>
                <p className="text-sm text-ink-muted">
                  As {roleLabel(invitation.role).toLowerCase()}. Open until {formatDate(invitation.expiresAt)}.
                </p>
              </div>
              <div className="flex gap-2">
                <Button
                  disabled={busy !== null}
                  aria-label={`Accept the invitation to ${invitation.workspace.name}`}
                  onClick={() => void accept(invitation)}
                >
                  Accept
                </Button>
                <Button
                  variant="secondary"
                  disabled={busy !== null}
                  aria-label={`Decline the invitation to ${invitation.workspace.name}`}
                  onClick={() => void decline(invitation)}
                >
                  Decline
                </Button>
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  )
}
