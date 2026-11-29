import { useState } from 'react'
import type { FormEvent } from 'react'

import { messageOf } from '../api/request.ts'
import type { ApiResult } from '../api/request.ts'
import { createTag, deleteTag, fetchTags, moveTag, renameTag } from '../api/tagApi.ts'
import type { Tag } from '../api/tagApi.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ConfirmDialog } from '../components/ConfirmDialog.tsx'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table.tsx'
import { tagRefusalMessage } from '../records/recordMessages.ts'
import type { Workspace } from '../session/session.ts'

/** The longest tag name the server takes (`TAG_NAME_MAX_CHARACTERS`). */
const TAG_NAME_MAX_LENGTH = 80

type Reported = { readonly onChanged: (message: string) => void; readonly onFailed: (message: string) => void }

/**
 * A workspace's tags, in its Settings section. Every member sees the list.
 * Editors and owners add, rename, archive, restore and delete tags. Delete is
 * offered only for a tag no record carries; a tag in use is archived
 * instead, which takes it out of the pickers and leaves it on its records.
 * The server decides each change.
 */
export function TagsPanel({ workspace, onChanged, onFailed }: { readonly workspace: Workspace } & Reported) {
  const writable = workspace.role === 'owner' || workspace.role === 'editor'
  const tags = useApiRead((signal) => fetchTags(workspace.slug, true, signal), `tags:${workspace.slug}`)
  const changed = (message: string): void => {
    onChanged(message)
    tags.reload()
  }

  return (
    <section aria-labelledby="tags-heading" className="flex flex-col gap-3">
      <h2 id="tags-heading" className="text-lg font-semibold text-ink">
        Tags
      </h2>
      <p className="text-ink-muted">
        {writable
          ? 'The areas of the business records here belong to. Editors and owners manage this list.'
          : 'The areas of the business records here belong to. Only an editor or owner of this workspace can change this list.'}
      </p>
      {writable ? <NewTagForm workspace={workspace} onChanged={changed} onFailed={onFailed} /> : null}
      {tags.state.kind !== 'loaded' ? (
        <ReadStatus state={tags.state} what="the tags" />
      ) : tags.state.value.length === 0 ? (
        <p className="text-ink-muted">No tags yet.</p>
      ) : (
        <TagTable workspace={workspace} tags={tags.state.value} writable={writable} onChanged={changed} onFailed={onFailed} />
      )}
    </section>
  )
}

/** Sends one tag change and reports what came of it. */
async function report<Value>(call: () => Promise<ApiResult<Value>>, success: (value: Value) => string, { onChanged, onFailed }: Reported): Promise<boolean> {
  try {
    const result = await call()

    if (result.kind === 'refused') {
      onFailed(tagRefusalMessage(result.error))
      return false
    }

    onChanged(success(result.value))
    return true
  } catch (error: unknown) {
    onFailed(messageOf(error))
    return false
  }
}

function NewTagForm({ workspace, ...reported }: { readonly workspace: Workspace } & Reported) {
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    const added = await report(() => createTag(workspace.slug, name), (tag) => `Added the tag ${tag.name}.`, reported)
    setBusy(false)

    if (added) {
      setName('')
    }
  }

  return (
    <form aria-label="Add a tag" className="flex flex-col gap-3 sm:flex-row sm:items-end" onSubmit={(event) => void submit(event)}>
      <Label className="flex-1">
        New tag
        <Input required maxLength={TAG_NAME_MAX_LENGTH} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
      </Label>
      <Button type="submit" disabled={busy} aria-busy={busy}>
        {busy ? 'Adding…' : 'Add tag'}
      </Button>
    </form>
  )
}

function TagTable({
  workspace,
  tags,
  writable,
  ...reported
}: { readonly workspace: Workspace; readonly tags: readonly Tag[]; readonly writable: boolean } & Reported) {
  const { busy, run } = useInFlight()

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Records</TableHead>
          {writable ? (
            <TableHead>
              <span className="sr-only">Actions</span>
            </TableHead>
          ) : null}
        </TableRow>
      </TableHeader>
      <TableBody>
        {tags.map((tag) => (
          <TagRow key={tag.id} workspace={workspace} tag={tag} writable={writable} busy={busy} run={run} {...reported} />
        ))}
      </TableBody>
    </Table>
  )
}

/** One tag. While any change to a tag is in flight, every row's controls wait for it. */
function TagRow({
  workspace,
  tag,
  writable,
  busy,
  run,
  ...reported
}: {
  readonly workspace: Workspace
  readonly tag: Tag
  readonly writable: boolean
  readonly busy: string | null
  readonly run: (id: string, change: () => Promise<void>) => Promise<void>
} & Reported) {
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(tag.name)

  const rename = (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()

    return run(tag.id, async () => {
      if (await report(() => renameTag(workspace.slug, tag.id, name), (renamed) => `Renamed ${tag.name} to ${renamed.name}.`, reported)) {
        setRenaming(false)
      }
    })
  }

  const move = (to: 'archive' | 'restore'): Promise<void> =>
    run(tag.id, async () => {
      await report(() => moveTag(workspace.slug, tag.id, to), () => (to === 'archive' ? `Archived the tag ${tag.name}.` : `Restored the tag ${tag.name}.`), reported)
    })

  // Inside `run`, like every other change here, so the other rows wait while a delete is in flight.
  const remove = (): Promise<void> =>
    run(tag.id, async () => {
      await report(() => deleteTag(workspace.slug, tag.id), () => `Deleted the tag ${tag.name}.`, reported)
    })

  return (
    <TableRow>
      <TableCell>
        {renaming ? (
          <form aria-label={`Rename ${tag.name}`} className="flex items-center gap-2" onSubmit={(event) => void rename(event)}>
            <Input aria-label={`New name for ${tag.name}`} required maxLength={TAG_NAME_MAX_LENGTH} value={name} onChange={(event) => setName(event.target.value)} />
            <Button type="submit" size="sm" disabled={busy !== null} aria-busy={busy === tag.id}>
              Save
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setName(tag.name)
                setRenaming(false)
              }}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <span className="flex items-center gap-2">
            {tag.name}
            {tag.archived ? <Badge tone="warning">Archived</Badge> : null}
          </span>
        )}
      </TableCell>
      <TableCell className="text-ink-muted">{tag.records}</TableCell>
      {writable ? (
        <TableCell className="text-right whitespace-nowrap">
          {renaming ? null : (
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Rename ${tag.name}`}
              disabled={busy !== null}
              onClick={() => {
                // The list may have been read again since this row first showed, so start from the name it shows now.
                setName(tag.name)
                setRenaming(true)
              }}
            >
              Rename
            </Button>
          )}{' '}
          <Button
            variant="secondary"
            size="sm"
            aria-label={tag.archived ? `Restore ${tag.name}` : `Archive ${tag.name}`}
            disabled={busy !== null}
            aria-busy={busy === tag.id}
            onClick={() => void move(tag.archived ? 'restore' : 'archive')}
          >
            {tag.archived ? 'Restore' : 'Archive'}
          </Button>{' '}
          {/* Only an unused tag can be deleted. A tag in use is archived instead. */}
          {tag.records === 0 ? (
            <ConfirmDialog
              trigger={
                <Button variant="ghost" size="sm" aria-label={`Delete ${tag.name}`} disabled={busy !== null}>
                  Delete
                </Button>
              }
              title={`Delete the tag ${tag.name}?`}
              description="No record carries it. It is gone for good: add it again if you need it later."
              confirmLabel="Delete"
              onConfirm={remove}
            />
          ) : null}
        </TableCell>
      ) : null}
    </TableRow>
  )
}
