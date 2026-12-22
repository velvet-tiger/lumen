import { useState } from 'react'
import type { FormEvent } from 'react'
import { useLocation } from 'react-router'

import { approveConsent, denyConsent, fetchConsentRequest } from '../api/oauthApi.ts'
import type { ConsentRequest, OAuthAccessLevel } from '../api/oauthApi.ts'
import { messageOf } from '../api/request.ts'
import type { ApiResult } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Button } from '../components/ui/button.tsx'
import { formatDate, roleLabel } from '../workspace/labels.ts'
import { browserNavigation } from './browserNavigation.ts'
import { connectionLabels } from './connectionLabels.ts'
import { CONNECTED_APPS_PAGE_PATH, oauthQueryFrom } from './connectPaths.ts'

/**
 * `/connect`: where an MCP client sends a person to approve it (VEL-550,
 * ADR-0019). The server's OAuth plugin sends the browser here with a signed
 * query; a signed-out person signs in first, and comes back here.
 *
 * The person sees the client's host, which they can check, ticks the
 * workspaces it may reach, and chooses read or read and write. Allow and Deny
 * both send the browser back to the client. The server decides everything.
 */

/** What to tell a person when consent is refused. The server's `error` code is the key. */
const CONSENT_REFUSAL_MESSAGES: ReadonlyMap<string, string> = new Map([
  ['request_expired', 'This request has expired or was changed. Go back to the app and start connecting again.'],
  ['no_lumen_access', 'The app did not ask for access to Lumen, so there is nothing to approve. Check how the app is set up.'],
  ['wrong_resource', 'The app did not ask for Lumen’s MCP address, so what it got would not work. Check the address the app is set up with ends in /mcp.'],
  ['unsupported_prompt', 'The app asked you to sign in again, which Lumen cannot do on this page. Sign out of Lumen, then connect again from the app.'],
  ['consent_refused', 'Lumen could not finish connecting the app. Nothing was changed. Go back to the app and start connecting again.'],
  ['invalid_input', 'Choose at least one of your workspaces, then try again.'],
  ['invalid_request', 'Lumen could not read that request. Go back to the app and start connecting again.'],
  ['not_found', 'Lumen does not know this app. Go back to the app and start connecting again.'],
  ['forbidden', 'Only a signed-in person can approve an app.'],
  ['unauthenticated', 'Your session has ended. Reload the page and sign in again.'],
  ['too_large', 'That request was too large. Go back to the app and start connecting again.'],
  ['rate_limited', 'Too many requests. Wait a minute and try again.'],
])

function consentRefusalMessage(code: string): string {
  return CONSENT_REFUSAL_MESSAGES.get(code) ?? `Lumen refused that. (Code: ${code}.)`
}

export function ConnectPage() {
  const { search } = useLocation()
  const oauthQuery = oauthQueryFrom(search)

  return (
    <main className="mx-auto flex max-w-xl flex-col gap-4 p-4 sm:p-8">
      {/* Focusable from script only: the shell moves focus here after navigation. */}
      <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
        Connect an app to Lumen
      </h1>
      {oauthQuery === null ? (
        <p role="alert" className="text-danger">
          {consentRefusalMessage('request_expired')}
        </p>
      ) : (
        <ConsentRequest oauthQuery={oauthQuery} />
      )}
    </main>
  )
}

function ConsentRequest({ oauthQuery }: { readonly oauthQuery: string }) {
  const request = useApiRead((signal) => fetchConsentRequest(oauthQuery, signal), `connect:${oauthQuery}`)

  if (request.state.kind === 'refused') {
    return (
      <p role="alert" className="text-danger">
        {consentRefusalMessage(request.state.error)}
      </p>
    )
  }

  return request.state.kind !== 'loaded' ? <ReadStatus state={request.state} what="the request" /> : <ConsentForm oauthQuery={oauthQuery} request={request.state.value} />
}

function ConsentForm({ oauthQuery, request }: { readonly oauthQuery: string; readonly request: ConsentRequest }) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [access, setAccess] = useState<OAuthAccessLevel>('read')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const host = request.client.host ?? 'an unknown address'
  const name = request.client.name ?? 'An app'

  const send = async (call: () => Promise<ApiResult<string>>): Promise<void> => {
    setBusy(true)
    setFailure(null)

    try {
      const result = await call()

      if (result.kind === 'refused') {
        setFailure(consentRefusalMessage(result.error))
        setBusy(false)
        return
      }

      // The browser leaves for the client, so the form stays busy.
      browserNavigation.assign(result.value)
    } catch (error: unknown) {
      setFailure(messageOf(error))
      setBusy(false)
    }
  }

  const allow = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()

    if (ticked.size === 0) {
      setFailure('Choose at least one workspace.')
      return
    }

    void send(() => approveConsent({ oauthQuery, workspaceIds: [...ticked], access }))
  }

  const toggle = (id: string, on: boolean): void => {
    setTicked((previous) => {
      const next = new Set(previous)

      if (on) {
        next.add(id)
      } else {
        next.delete(id)
      }

      return next
    })
  }

  return (
    <form aria-label="Approve the app" className="flex flex-col gap-5" onSubmit={allow}>
      <div className="flex flex-col gap-1 rounded-md border border-border bg-surface p-3">
        <p className="text-ink">
          <span className="font-medium">{name}</span> wants to use Lumen as you.
        </p>
        <p className="text-ink">
          It is at <strong className="font-mono">{host}</strong>.
        </p>
        <p className="text-sm text-ink-muted">Check this address. An app can call itself anything; the address is what you can trust.</p>
      </div>

      <ExistingConnections request={request} />

      {request.workspaces.length === 0 ? (
        <p className="text-ink-muted">You are not a member of any workspace, so there is nothing to connect. Ask an owner to add you.</p>
      ) : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 font-medium text-ink">Workspaces it may reach</legend>
          {request.workspaces.map((workspace) => (
            <label key={workspace.id} className="flex items-center gap-2 text-ink">
              <input type="checkbox" checked={ticked.has(workspace.id)} onChange={(event) => toggle(workspace.id, event.target.checked)} />
              {workspace.name}
              <span className="text-sm text-ink-muted">(you are {roleLabel(workspace.role).toLowerCase()})</span>
            </label>
          ))}
        </fieldset>
      )}

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 font-medium text-ink">What it may do</legend>
        <label className="flex items-center gap-2 text-ink">
          <input type="radio" name="access" value="read" checked={access === 'read'} onChange={() => setAccess('read')} />
          Read
        </label>
        {request.requestedAccess === 'write' ? (
          <label className="flex items-center gap-2 text-ink">
            <input type="radio" name="access" value="write" checked={access === 'write'} onChange={() => setAccess('write')} />
            Read and write
          </label>
        ) : null}
        <p className="text-sm text-ink-muted">It never gets more than your own role in a workspace. Read and write acts at most as an editor.</p>
      </fieldset>

      {failure === null ? null : (
        <p role="alert" className="text-danger">
          {failure}
        </p>
      )}

      <div className="flex gap-2">
        <Button type="submit" disabled={busy || request.workspaces.length === 0} aria-busy={busy}>
          Allow
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={() => void send(() => denyConsent(oauthQuery))}>
          Deny
        </Button>
      </div>
      <p className="text-sm text-ink-muted">You can revoke it at any time from Connected apps, in your account menu.</p>
    </form>
  )
}

/**
 * The person's live connections to this same app, if any (owner decision,
 * 2026-12-01). Approving adds a new connection and changes none of these;
 * the person revokes an earlier one on Connected apps.
 */
function ExistingConnections({ request }: { readonly request: ConsentRequest }) {
  const existing = request.existingConnections
  // By host, as the page's heading names the app: a client's name is only what it says it is.
  const labels = connectionLabels(existing, 'host')

  if (existing.length === 0) {
    return null
  }

  return (
    <section aria-labelledby="existing-connections-heading" className="flex flex-col gap-2 rounded-md border border-border p-3">
      <h2 id="existing-connections-heading" className="font-medium text-ink">
        You have already connected this app
      </h2>
      <p className="text-sm text-ink-muted">
        Approving adds a new connection. It does not change {existing.length === 1 ? 'this one' : `these ${existing.length}`}, which keep their own access until you revoke them.
      </p>
      <ul className="flex flex-col gap-1 text-sm text-ink">
        {existing.map((connection) => (
          <li key={connection.id}>
            {labels.get(connection.id)}, last used {connection.lastUsedAt === null ? 'never' : formatDate(connection.lastUsedAt)}.
          </li>
        ))}
      </ul>
      <p className="text-sm">
        {/* A new tab, so the consent flow on this page is not lost. */}
        <a className="underline" href={CONNECTED_APPS_PAGE_PATH} target="_blank" rel="noopener noreferrer">
          Revoke an earlier connection on Connected apps (opens in a new tab)
        </a>
      </p>
    </section>
  )
}
