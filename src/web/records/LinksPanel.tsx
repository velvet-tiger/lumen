import { useState } from 'react'
import type { FormEvent } from 'react'
import { Link } from 'react-router'

import { messageOf } from '../api/request.ts'
import { useApiRead } from '../api/useApiRead.ts'
import type { ReadState } from '../api/useApiRead.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { Notice } from '../components/Notice.tsx'
import type { NoticeValue } from '../components/Notice.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { sectionForRecordType, useRail } from '../shell/sections.ts'
import { humanise } from './fieldControls.ts'
import { createLink, fetchLinkTargets, fetchRecordTypeNames, removeLink } from './recordApi.ts'
import type { LinkEnd, LumenRecord, RecordLink, RecordLinkDeclaration, RecordLinks } from './recordApi.ts'
import { restrictedEndLabel } from './recordLabels.ts'
import { linkRefusalMessage } from './recordMessages.ts'
import { recordPath } from './recordSections.ts'

/** The longest note the server takes (`src/server/db/schema/links.ts`). */
const LINK_NOTE_MAX_CHARACTERS = 500

/**
 * A record's links, both ways (plan §5.4): grouped by the label each end
 * reads, so "Works on" and "People on it" sit apart. A far end the person
 * can see links to its page, marked when it is archived. One they cannot see
 * reads as a restricted record in its workspace, with nothing else about it,
 * except a current Person, who reads as their name with their workspace in
 * brackets (decision 22). Neither links to a page.
 * Owner links come from the record's owner: shown, never removable here.
 *
 * Editors and owners of the record's workspace add and remove the links this
 * record makes. Viewers, and anyone on an archived record, see no controls.
 */
export function LinksPanel({
  workspaceSlug,
  record,
  declared,
  writable,
  links,
  onChanged,
}: {
  readonly workspaceSlug: string
  readonly record: LumenRecord
  /** The links the record's type declares, from the types API. */
  readonly declared: readonly RecordLinkDeclaration[]
  readonly writable: boolean
  readonly links: ReadState<RecordLinks>
  readonly onChanged: () => void
}) {
  const [notice, setNotice] = useState<NoticeValue | null>(null)
  const canChange = writable && record.archivedAt === null

  const remove = async (link: RecordLink): Promise<void> => {
    if (link.id === null) {
      return
    }

    try {
      const result = await removeLink(workspaceSlug, record.id, link.id)
      setNotice(result.kind === 'ok' ? { tone: 'success', text: `Removed the link to ${endName(link.far)}.` } : { tone: 'error', text: linkRefusalMessage(result.error) })
    } catch (error: unknown) {
      setNotice({ tone: 'error', text: messageOf(error) })
    }

    onChanged()
  }

  return (
    <section aria-labelledby="links-heading" className="flex flex-col gap-3">
      <h2 id="links-heading" className="text-sm font-semibold text-ink">
        Links
      </h2>
      <Notice notice={notice} />
      {links.kind === 'loaded' ? (
        <LinkGroups links={links.value} canChange={canChange} onRemove={remove} />
      ) : (
        <ReadStatus state={links} what="the links" />
      )}
      {canChange && declared.length > 0 ? (
        <AddLinkForm
          workspaceSlug={workspaceSlug}
          record={record}
          declared={declared}
          onAdded={(text) => {
            setNotice({ tone: 'success', text })
            onChanged()
          }}
          onFailed={(text) => setNotice({ tone: 'error', text })}
        />
      ) : null}
    </section>
  )
}

/** The name a far end reads as: its title, or its restricted label. */
function endName(far: LinkEnd): string {
  return far.restricted ? restrictedEndLabel(far) : far.title
}

interface LinkGroup {
  readonly key: string
  readonly label: string
  readonly links: readonly RecordLink[]
}

/** Links grouped by direction and label, in the order the server gave them. Pure. */
function groupLinks(links: RecordLinks): readonly LinkGroup[] {
  const groups = new Map<string, { label: string; links: RecordLink[] }>()

  for (const link of [...links.outgoing, ...links.incoming]) {
    const key = `${link.direction}:${link.label}`
    const group = groups.get(key) ?? { label: link.label, links: [] }

    group.links.push(link)
    groups.set(key, group)
  }

  return [...groups].map(([key, group]) => ({ key, label: group.label, links: group.links }))
}

function LinkGroups({ links, canChange, onRemove }: { readonly links: RecordLinks; readonly canChange: boolean; readonly onRemove: (link: RecordLink) => Promise<void> }) {
  const groups = groupLinks(links)

  if (groups.length === 0) {
    return <p className="rounded-lg border border-border bg-surface p-5 text-ink-muted">No links yet.</p>
  }

  return (
    <div className="flex flex-col gap-3">
      {groups.map((group) => (
        <div key={group.key} className="flex flex-col gap-1">
          <h3 className="text-sm font-medium text-ink-muted">{group.label}</h3>
          <ul className="flex flex-col divide-y divide-border rounded-lg border border-border bg-surface">
            {group.links.map((link, index) => (
              <LinkItem key={link.id ?? `${group.key}:${index}`} link={link} canRemove={canChange && !link.derived && link.direction === 'outgoing'} onRemove={onRemove} />
            ))}
          </ul>
        </div>
      ))}
      {links.truncated ? <p className="text-sm text-ink-muted">Showing the first links only. This record has more.</p> : null}
    </div>
  )
}

function LinkItem({ link, canRemove, onRemove }: { readonly link: RecordLink; readonly canRemove: boolean; readonly onRemove: (link: RecordLink) => Promise<void> }) {
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 p-3 text-sm">
      <span className="flex flex-col gap-0.5">
        <FarEnd far={link.far} />
        {link.note === null ? null : <span className="text-ink-muted">{link.note}</span>}
      </span>
      {canRemove ? (
        <ConfirmDialog
          trigger={
            <Button variant="secondary" size="sm">
              Remove
            </Button>
          }
          title={`Remove the link to ${endName(link.far)}?`}
          description="Both records stop showing it. The records themselves do not change."
          confirmLabel="Remove"
          onConfirm={() => onRemove(link)}
        />
      ) : null}
    </li>
  )
}

/** A far end: a link to its page when the person can see it and a screen shows its type, its name otherwise. */
export function FarEnd({ far }: { readonly far: LinkEnd }) {
  const rail = useRail()

  if (far.restricted) {
    return <span className="text-ink-muted">{restrictedEndLabel(far)}</span>
  }

  const section = sectionForRecordType(rail, far.type)

  return (
    <span className="flex flex-wrap items-center gap-2">
      {section === undefined ? (
        <span className="font-medium text-ink">{far.title}</span>
      ) : (
        <Link className="font-medium text-accent hover:underline" to={recordPath(far.workspace.slug, section.slug, far.id)}>
          {far.title}
        </Link>
      )}
      <span className="text-ink-muted">in {far.workspace.name}</span>
      {far.archived ? <Badge tone="warning">Archived</Badge> : null}
    </span>
  )
}

/**
 * A kind of link as the picker offers it. Two declarations can share a label,
 * such as a System's "Depends on" to a System and to a Vendor, so a shared
 * label also names the target type: "Depends on (System)". Pure.
 */
function linkKindOptionLabel(link: RecordLinkDeclaration, available: readonly RecordLinkDeclaration[]): string {
  const shared = available.some((other) => other !== link && other.label === link.label)

  return shared ? `${link.label} (${humanise(link.targetType)})` : link.label
}

function AddLinkForm({
  workspaceSlug,
  record,
  declared,
  onAdded,
  onFailed,
}: {
  readonly workspaceSlug: string
  readonly record: LumenRecord
  readonly declared: readonly RecordLinkDeclaration[]
  readonly onAdded: (message: string) => void
  readonly onFailed: (message: string) => void
}) {
  const typeNames = useApiRead(fetchRecordTypeNames, 'record-type-names').state

  if (typeNames.kind !== 'loaded') {
    return <ReadStatus state={typeNames} what="the kinds of link" />
  }

  // A declared link to a type that does not exist yet has nothing to point at.
  const available = declared.filter((link) => typeNames.value.includes(link.targetType))

  if (available.length === 0) {
    return null
  }

  return <AddLinkFields workspaceSlug={workspaceSlug} record={record} available={available} onAdded={onAdded} onFailed={onFailed} />
}

function AddLinkFields({
  workspaceSlug,
  record,
  available,
  onAdded,
  onFailed,
}: {
  readonly workspaceSlug: string
  readonly record: LumenRecord
  readonly available: readonly RecordLinkDeclaration[]
  readonly onAdded: (message: string) => void
  readonly onFailed: (message: string) => void
}) {
  const [choice, setChoice] = useState(0)
  const [targetId, setTargetId] = useState('')
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const declaration = available[choice] ?? available[0]
  const targetType = declaration?.targetType ?? ''
  const targets = useApiRead((signal) => fetchLinkTargets(targetType, signal), `link-targets:${targetType}`).state

  if (declaration === undefined) {
    return null
  }

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setBusy(true)

    try {
      const trimmed = note.trim()
      const result = await createLink(workspaceSlug, record.id, { targetId, kind: declaration.kind, note: trimmed === '' ? null : trimmed })

      if (result.kind === 'ok') {
        setTargetId('')
        setNote('')
        onAdded(`Linked to ${endName(result.value.far)}.`)
      } else {
        onFailed(linkRefusalMessage(result.error))
      }
    } catch (error: unknown) {
      onFailed(messageOf(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form aria-label="Add a link" className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-5" onSubmit={(event) => void submit(event)}>
      <h3 className="text-sm font-medium text-ink">Add a link</h3>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <Label className="sm:w-48">
          Kind of link
          <Select
            value={String(choice)}
            onChange={(event) => {
              setChoice(Number(event.target.value))
              setTargetId('')
            }}
          >
            {available.map((link, index) => (
              <option key={`${link.kind}:${link.targetType}`} value={String(index)}>
                {linkKindOptionLabel(link, available)}
              </option>
            ))}
          </Select>
        </Label>
        <Label className="flex-1">
          Record
          {targets.kind === 'loaded' ? (
            <Select required value={targetId} onChange={(event) => setTargetId(event.target.value)}>
              <option value="">Choose a record</option>
              {targets.value.targets
                .filter((target) => target.id !== record.id)
                .map((target) => (
                  <option key={target.id} value={target.id}>
                    {target.title} ({target.workspace.name})
                  </option>
                ))}
            </Select>
          ) : (
            <ReadStatus state={targets} what="the records you can link to" />
          )}
        </Label>
      </div>
      <Label>
        Note (optional)
        <Input value={note} maxLength={LINK_NOTE_MAX_CHARACTERS} onChange={(event) => setNote(event.target.value)} />
      </Label>
      {targets.kind === 'loaded' && targets.value.truncated ? (
        <p className="text-sm text-ink-muted">Only the first records are offered. Search is not built yet.</p>
      ) : null}
      <div>
        <Button type="submit" disabled={busy || targetId === ''} aria-busy={busy}>
          {busy ? 'Adding…' : 'Add link'}
        </Button>
      </div>
    </form>
  )
}
