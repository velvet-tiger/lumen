import { useState } from 'react'
import type { FormEvent } from 'react'

import { applyChange } from '../api/applyChange.ts'
import type { ApiResult } from '../api/request.ts'
import { createContractingEntity, fetchContractingEntities, moveContractingEntity, renameContractingEntity } from '../api/contractingEntityApi.ts'
import type { ContractingEntity } from '../api/contractingEntityApi.ts'
import { useApiRead } from '../api/useApiRead.ts'
import { useInFlight } from '../api/useInFlight.ts'
import { ReadStatus } from '../components/ReadStatus.tsx'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table.tsx'

/** The longest key and name the server takes (`CONTRACTING_ENTITY_KEY_MAX_CHARACTERS`, `CONTRACTING_ENTITY_NAME_MAX_CHARACTERS`). */
const KEY_MAX_LENGTH = 100
const NAME_MAX_LENGTH = 100

type Reported = { readonly onChanged: (message: string) => void; readonly onFailed: (message: string) => void }

/**
 * The contracting entities, on `/admin` (ADR-0025): the legal entities a
 * vendor contract or a policy names. A platform admin adds, renames,
 * archives and restores them. A key never changes once added, because
 * records store it. Archiving takes an entry out of the pickers and leaves
 * it on the records that hold it.
 */
export function ContractingEntitiesPanel(reported: Reported) {
  const entities = useApiRead((signal) => fetchContractingEntities(true, signal), 'contracting-entities')
  const changed = (message: string): void => {
    reported.onChanged(message)
    entities.reload()
  }

  return (
    <section aria-labelledby="admin-contracting-entities-heading" className="flex flex-col gap-3">
      <h2 id="admin-contracting-entities-heading" className="text-sm font-semibold text-ink">
        Contracting entities
      </h2>
      <p className="text-ink-muted">The legal entities a vendor contract or a policy can name. A key cannot change once added.</p>
      <NewEntityForm onChanged={changed} onFailed={reported.onFailed} />
      {entities.state.kind !== 'loaded' ? (
        <ReadStatus state={entities.state} what="the contracting entities" />
      ) : entities.state.value.length === 0 ? (
        <p className="text-ink-muted">No contracting entities yet.</p>
      ) : (
        <EntityTable entities={entities.state.value} onChanged={changed} onFailed={reported.onFailed} />
      )}
    </section>
  )
}

/** Sends one change and reports what came of it. True when it worked. */
async function report<Value>(call: () => Promise<ApiResult<Value>>, success: (value: Value) => string, { onChanged, onFailed }: Reported): Promise<boolean> {
  const outcome = await applyChange(call)

  if (outcome.kind === 'failed') {
    onFailed(outcome.message)
    return false
  }

  onChanged(success(outcome.value))
  return true
}

function NewEntityForm(reported: Reported) {
  const [key, setKey] = useState('')
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    setBusy(true)
    const added = await report(() => createContractingEntity(key, name), (entity) => `Added the contracting entity ${entity.name}.`, reported)
    setBusy(false)

    if (added) {
      setKey('')
      setName('')
    }
  }

  return (
    <form aria-label="Add a contracting entity" className="grid gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end" onSubmit={(event) => void submit(event)}>
      <Label>
        Entity name
        <Input required maxLength={NAME_MAX_LENGTH} autoComplete="off" value={name} onChange={(event) => setName(event.target.value)} />
      </Label>
      <Label>
        Entity key, stored on records
        <Input
          required
          maxLength={KEY_MAX_LENGTH}
          pattern="[a-z0-9]+(_[a-z0-9]+)*"
          autoComplete="off"
          value={key}
          onChange={(event) => setKey(event.target.value)}
        />
      </Label>
      <Button type="submit" disabled={busy} aria-busy={busy}>
        {busy ? 'Adding…' : 'Add contracting entity'}
      </Button>
    </form>
  )
}

function EntityTable({ entities, ...reported }: { readonly entities: readonly ContractingEntity[] } & Reported) {
  const { busy, run } = useInFlight()

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Name</TableHead>
          <TableHead>Key</TableHead>
          <TableHead>
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {entities.map((entity) => (
          <EntityRow key={entity.id} entity={entity} busy={busy} run={run} {...reported} />
        ))}
      </TableBody>
    </Table>
  )
}

/** One entry. While any change is in flight, every row's controls wait for it. */
function EntityRow({
  entity,
  busy,
  run,
  ...reported
}: {
  readonly entity: ContractingEntity
  readonly busy: string | null
  readonly run: (id: string, change: () => Promise<void>) => Promise<void>
} & Reported) {
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(entity.name)

  const rename = (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()

    return run(entity.id, async () => {
      if (await report(() => renameContractingEntity(entity.id, name), (renamed) => `Renamed ${entity.name} to ${renamed.name}.`, reported)) {
        setRenaming(false)
      }
    })
  }

  const move = (to: 'archive' | 'restore'): Promise<void> =>
    run(entity.id, async () => {
      await report(
        () => moveContractingEntity(entity.id, to),
        () => (to === 'archive' ? `Archived the contracting entity ${entity.name}.` : `Restored the contracting entity ${entity.name}.`),
        reported,
      )
    })

  return (
    <TableRow>
      <TableCell>
        {renaming ? (
          <form aria-label={`Rename ${entity.name}`} className="flex items-center gap-2" onSubmit={(event) => void rename(event)}>
            <Input aria-label={`New name for ${entity.name}`} required maxLength={NAME_MAX_LENGTH} value={name} onChange={(event) => setName(event.target.value)} />
            <Button type="submit" size="sm" disabled={busy !== null} aria-busy={busy === entity.id}>
              Save
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                setName(entity.name)
                setRenaming(false)
              }}
            >
              Cancel
            </Button>
          </form>
        ) : (
          <span className="flex items-center gap-2">
            {entity.name}
            {entity.archived ? <Badge tone="warning">Archived</Badge> : null}
          </span>
        )}
      </TableCell>
      <TableCell className="font-mono text-ink-muted">{entity.key}</TableCell>
      <TableCell className="text-right whitespace-nowrap">
        {renaming ? null : (
          <Button
            variant="ghost"
            size="sm"
            aria-label={`Rename ${entity.name}`}
            disabled={busy !== null}
            onClick={() => {
              // The list may have been read again since this row first showed, so start from the name it shows now.
              setName(entity.name)
              setRenaming(true)
            }}
          >
            Rename
          </Button>
        )}{' '}
        <Button
          variant="secondary"
          size="sm"
          aria-label={entity.archived ? `Restore ${entity.name}` : `Archive ${entity.name}`}
          disabled={busy !== null}
          aria-busy={busy === entity.id}
          onClick={() => void move(entity.archived ? 'restore' : 'archive')}
        >
          {entity.archived ? 'Restore' : 'Archive'}
        </Button>
      </TableCell>
    </TableRow>
  )
}
