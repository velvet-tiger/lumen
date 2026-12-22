import { useState } from 'react'
import type { FormEvent } from 'react'

import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { PanelHeading, PanelSubheading } from './panelHeadings.tsx'
import { addExternalRef, fetchExternalRefs, isOpenableUrl, refreshExternalRef, removeExternalRef } from './recordApi.ts'
import type { ExternalRef, ExternalRefResult, LumenRecord, RecordType } from './recordApi.ts'
import { useRail } from '../shell/sections.ts'
import { ExternalRefContacts } from './ExternalRefContacts.tsx'
import { ExternalRefPicker } from './ExternalRefPicker.tsx'
import { formatTime } from './recordLabels.ts'
import { externalRefRefusalMessage, recordRefusalMessage } from './recordMessages.ts'

type Declared = RecordType['externalRefs']

/** The longest id or address the form sends. The server takes 2,000 characters. */
const ADDRESS_MAX_CHARACTERS = 2_000

/**
 * A record's external references (ADR-0026): pointers to items in outside
 * systems, such as a Vendor's Kelpie company. Grouped by provider. Each shows
 * the stored snapshot, so the page never waits on the outside system. An item
 * the outside system no longer has is marked, not removed.
 *
 * Editors and owners add, remove and refresh references. Adding and removing
 * change the record, so the page reads the record again after each. A
 * refresh changes only the snapshot. Viewers, and anyone on an archived
 * record, see no add or remove controls. A reference to a system the instance
 * no longer has keeps its snapshot and can be removed, and cannot be refreshed.
 *
 * When the provider can search, an item is added by finding it by name
 * (VEL-558), with pasting an id or address one click away. Otherwise the
 * id or address is pasted.
 *
 * A reference whose kind has contacts, such as a Vendor's Kelpie company, offers
 * them on demand. They are read live and never stored (VEL-559).
 */
export function ExternalRefsPanel({
  workspaceSlug,
  record,
  declared,
  writable,
  onChanged,
}: {
  readonly workspaceSlug: string
  readonly record: LumenRecord
  /** The kinds of reference the record's type takes, from the types API. */
  readonly declared: Declared
  readonly writable: boolean
  /** Reads the record again, after a change made a new revision. */
  readonly onChanged: () => void
}) {
  const refs = useApiRead((signal) => fetchExternalRefs(workspaceSlug, record.id, signal), `${workspaceSlug}:${record.id}:external-refs:${record.revision}`)
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const canChange = writable && record.archivedAt === null

  /** Shows what a change came to, then reads again what it changed. */
  const report = (result: ExternalRefResult, messages: ResultMessages, changedRecord: boolean): void => {
    switch (result.kind) {
      case 'changed':
        setNotice({ tone: 'success', text: messages.done })
        break
      case 'gone':
        setNotice({ tone: 'error', text: messages.gone })
        break
      case 'stale':
        setNotice({ tone: 'error', text: `${recordRefusalMessage('stale')} The newer version is shown now.` })
        break
      case 'refused':
        setNotice({ tone: 'error', text: result.detail === null ? externalRefRefusalMessage(result.error) : `${externalRefRefusalMessage(result.error)} ${result.detail}` })
        break
    }

    if (changedRecord || result.kind === 'stale') {
      onChanged()
    } else {
      refs.reload()
    }
  }

  /** Runs a change and reports it. True when it did what was asked. */
  const run = async (action: () => Promise<ExternalRefResult>, messages: ResultMessages, changesRecord: boolean): Promise<boolean> => {
    try {
      const result = await action()
      report(result, messages, changesRecord && result.kind === 'changed')
      return result.kind === 'changed'
    } catch (error: unknown) {
      setNotice({ tone: 'error', text: messageOf(error) })
      return false
    }
  }

  return (
    <section aria-labelledby="external-refs-heading" className="flex flex-col gap-3">
      <PanelHeading id="external-refs-heading" className="text-sm font-semibold text-ink">
        External references
      </PanelHeading>
      <Notice notice={notice} />
      {refs.state.kind === 'loaded' ? (
        <RefGroups
          refs={refs.state.value.refs}
          declared={declared}
          workspaceSlug={workspaceSlug}
          recordId={record.id}
          canRemove={canChange}
          canRefresh={writable}
          onRemove={async (ref) => {
            await run(() => removeExternalRef(workspaceSlug, record.id, record.revision, ref.id), only(`Removed ${ref.displayName}.`), true)
          }}
          onRefresh={async (ref) => {
            const messages = { done: `Checked ${ref.displayName} again.`, gone: `${ref.providerDisplayName} no longer has ${ref.displayName}. The reference stays, marked gone.` }

            await run(() => refreshExternalRef(workspaceSlug, record.id, ref.id), messages, false)
          }}
        />
      ) : (
        <ReadStatus state={refs.state} what="the external references" />
      )}
      {canChange ? (
        <AddRefForm
          workspaceSlug={workspaceSlug}
          recordId={record.id}
          revision={record.revision}
          declared={declared}
          onAdd={(draft) => run(() => addExternalRef(workspaceSlug, record.id, record.revision, draft), only('Added the reference.'), true)}
        />
      ) : null}
    </section>
  )
}

/** What to say when a change works, and when a refresh finds the item gone. */
interface ResultMessages {
  readonly done: string
  readonly gone: string
}

/** Messages for a change that cannot find an item gone: only a refresh asks the outside system about a stored item. */
function only(done: string): ResultMessages {
  return { done, gone: done }
}

interface RefGroup {
  readonly provider: string
  readonly label: string
  readonly refs: readonly ExternalRef[]
}

/** References grouped by provider, in the order the server gave them. Pure. */
function groupRefs(refs: readonly ExternalRef[]): readonly RefGroup[] {
  const groups = new Map<string, { label: string; refs: ExternalRef[] }>()

  for (const ref of refs) {
    const group = groups.get(ref.provider) ?? { label: ref.providerDisplayName, refs: [] }

    group.refs.push(ref)
    groups.set(ref.provider, group)
  }

  return [...groups].map(([provider, group]) => ({ provider, label: group.label, refs: group.refs }))
}

function RefGroups({
  refs,
  declared,
  workspaceSlug,
  recordId,
  canRemove,
  canRefresh,
  onRemove,
  onRefresh,
}: {
  readonly refs: readonly ExternalRef[]
  readonly declared: Declared
  readonly workspaceSlug: string
  readonly recordId: string
  readonly canRemove: boolean
  readonly canRefresh: boolean
  readonly onRemove: (ref: ExternalRef) => Promise<void>
  readonly onRefresh: (ref: ExternalRef) => Promise<void>
}) {
  const groups = groupRefs(refs)
  const { externalRefProviders } = useRail()

  // A kind the type no longer declares has no contacts to show here (VEL-559).
  const takesContacts = (ref: ExternalRef): boolean =>
    declared.some((entry) => entry.provider === ref.provider && entry.objectType === ref.objectType && entry.contacts)

  if (groups.length === 0) {
    return <p className="text-ink-muted">No external references yet.</p>
  }

  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => (
        <div key={group.provider} className="flex flex-col gap-1">
          <PanelSubheading className="text-sm font-medium text-ink-muted">{group.label}</PanelSubheading>
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
            {group.refs.map((ref) => (
              <RefItem
                key={ref.id}
                externalRef={ref}
                showContacts={takesContacts(ref)}
                workspaceSlug={workspaceSlug}
                recordId={recordId}
                canRemove={canRemove}
                canRefresh={canRefresh && externalRefProviders.includes(ref.provider)}
                onRemove={onRemove}
                onRefresh={onRefresh}
              />
            ))}
          </ul>
        </div>
      ))}
    </div>
  )
}

function RefItem({
  externalRef,
  showContacts,
  workspaceSlug,
  recordId,
  canRemove,
  canRefresh,
  onRemove,
  onRefresh,
}: {
  readonly externalRef: ExternalRef
  /** The kind has contacts, so the item offers them. A gone item has none to show. */
  readonly showContacts: boolean
  readonly workspaceSlug: string
  readonly recordId: string
  readonly canRemove: boolean
  readonly canRefresh: boolean
  readonly onRemove: (ref: ExternalRef) => Promise<void>
  readonly onRefresh: (ref: ExternalRef) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const refresh = async (): Promise<void> => {
    setBusy(true)

    try {
      await onRefresh(externalRef)
    } finally {
      setBusy(false)
    }
  }

  return (
    <li className="flex flex-wrap items-start justify-between gap-2 px-3 py-2 text-sm">
      <span className="flex flex-col gap-0.5">
        <span className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-ink">{externalRef.displayName}</span>
          <span className="text-ink-muted">{externalRef.label}</span>
          {externalRef.status === null ? null : <Badge>{externalRef.status}</Badge>}
          {externalRef.goneAt === null ? null : <Badge tone="warning">Gone from {externalRef.providerDisplayName}</Badge>}
        </span>
        {externalRef.summary === null ? null : <span className="text-ink-muted">{externalRef.summary}</span>}
        <span className="text-ink-muted">Snapshot from {formatTime(externalRef.refreshedAt)}</span>
        {isOpenableUrl(externalRef.url) ? (
          <a className="text-accent hover:underline" href={externalRef.url} target="_blank" rel="noopener noreferrer">
            Open in {externalRef.providerDisplayName}
          </a>
        ) : null}
        {showContacts && externalRef.goneAt === null ? (
          <span className="pt-1">
            <ExternalRefContacts
              workspaceSlug={workspaceSlug}
              recordId={recordId}
              refId={externalRef.id}
              providerName={externalRef.providerDisplayName}
            />
          </span>
        ) : null}
      </span>
      <span className="flex gap-2">
        {canRefresh ? (
          <Button variant="secondary" size="sm" disabled={busy} aria-busy={busy} onClick={() => void refresh()}>
            {busy ? 'Refreshing…' : 'Refresh'}
          </Button>
        ) : null}
        {canRemove ? (
          <ConfirmDialog
            trigger={
              <Button variant="secondary" size="sm">
                Remove
              </Button>
            }
            title={`Remove ${externalRef.displayName}?`}
            description={`This record stops pointing at it. Nothing changes in ${externalRef.providerDisplayName}.`}
            confirmLabel="Remove"
            onConfirm={() => onRemove(externalRef)}
          />
        ) : null}
      </span>
    </li>
  )
}

function AddRefForm({
  workspaceSlug,
  recordId,
  revision,
  declared,
  onAdd,
}: {
  readonly workspaceSlug: string
  readonly recordId: string
  readonly revision: number
  readonly declared: Declared
  readonly onAdd: (draft: { provider: string; objectType: string; address: string }) => Promise<boolean>
}) {
  const [choice, setChoice] = useState(0)
  const [pasting, setPasting] = useState(false)
  // Held here, not in PasteForm, so a half-typed address survives a switch to search and back.
  const [address, setAddress] = useState('')
  const [busy, setBusy] = useState(false)
  const declaration = declared[choice] ?? declared[0]

  if (declaration === undefined) {
    return null
  }

  const searching = declaration.searchable && !pasting

  /** Adds one item. A refused add returns false, so the field keeps what was typed. */
  const add = async (externalAddress: string): Promise<boolean> => {
    setBusy(true)

    try {
      return await onAdd({ provider: declaration.provider, objectType: declaration.objectType, address: externalAddress })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div aria-label="Add an external reference" role="form" className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
      <PanelSubheading className="text-sm font-medium text-ink">Add an external reference</PanelSubheading>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
        <KindSelect declared={declared} choice={choice} onChoose={setChoice} />
        <div className="flex-1">
          {searching ? (
            <ExternalRefPicker
              key={`${declaration.provider}:${declaration.objectType}`}
              workspaceSlug={workspaceSlug}
              recordId={recordId}
              revision={revision}
              declaration={declaration}
              busy={busy}
              onPick={(item) => add(item.externalId)}
            />
          ) : (
            <PasteForm providerName={declaration.providerDisplayName} address={address} onAddressChange={setAddress} busy={busy} onAdd={add} />
          )}
        </div>
      </div>
      {declaration.searchable ? (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="button" variant="ghost" size="sm" onClick={() => setPasting(!pasting)}>
            {pasting ? `Find it by name in ${declaration.providerDisplayName} instead` : 'Paste an id or address instead'}
          </Button>
          {searching && busy ? <span className="text-sm text-ink-muted">Adding…</span> : null}
        </div>
      ) : null}
    </div>
  )
}

function KindSelect({ declared, choice, onChoose }: { readonly declared: Declared; readonly choice: number; readonly onChoose: (choice: number) => void }) {
  return (
    <Label className="sm:w-56">
      Kind
      <Select value={String(choice)} onChange={(event) => onChoose(Number(event.target.value))}>
        {declared.map((entry, index) => (
          <option key={`${entry.provider}:${entry.objectType}`} value={String(index)}>
            {entry.label}
          </option>
        ))}
      </Select>
    </Label>
  )
}

/** Adds an item by its pasted id or address. A refused add keeps what was typed, so a person can fix it. */
function PasteForm({
  providerName,
  address,
  onAddressChange,
  busy,
  onAdd,
}: {
  readonly providerName: string
  readonly address: string
  readonly onAddressChange: (address: string) => void
  readonly busy: boolean
  readonly onAdd: (address: string) => Promise<boolean>
}) {
  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()

    if (await onAdd(address.trim())) {
      onAddressChange('')
    }
  }

  return (
    <form aria-label={`Paste an id or address from ${providerName}`} className="flex flex-col gap-3" onSubmit={(event) => void submit(event)}>
      <Label>
        Id or address in {providerName}
        <Input value={address} maxLength={ADDRESS_MAX_CHARACTERS} onChange={(event) => onAddressChange(event.target.value)} />
      </Label>
      <div>
        <Button type="submit" disabled={busy || address.trim() === ''} aria-busy={busy}>
          {busy ? 'Adding…' : 'Add reference'}
        </Button>
      </div>
    </form>
  )
}
