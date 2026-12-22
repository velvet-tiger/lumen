import { createElement, useState } from 'react'

import type { LumenRecord } from '../records/recordApi.ts'
import type { Workspace } from '../session/session.ts'
import { ComponentBoundary } from './ComponentBoundary.tsx'
import type { PanelProps, PanelRecord } from './componentTypes.ts'
import { findPanel, MissingComponentsError, useInstanceComponents } from './instanceComponents.ts'
import { useComponentWorkspace } from './useComponentWorkspace.ts'

type InstancePanelProps = {
  readonly workspace: Workspace
  readonly panel: string
  readonly record: LumenRecord
  readonly reloadRecord: () => void
}

function panelRecord({ id, type, title, status, archivedAt, revision, fields }: LumenRecord): PanelRecord {
  return { id, type, title, status, archived: archivedAt !== null, revision, fields }
}

/**
 * A panel of the instance's own on a record page (ADR-0034). One that throws
 * leaves the rest of the page working. The caller keys it by workspace,
 * record and panel.
 */
export function InstancePanel({ workspace, panel, record, reloadRecord }: InstancePanelProps) {
  const [shown, setShown] = useState(() => panelRecord(record))

  // A new object only for a new revision. A read makes new `fields` each time,
  // so an effect on `record` that calls `reloadRecord` would repeat for ever.
  if (shown.id !== record.id || shown.revision !== record.revision) {
    setShown(panelRecord(record))
  }

  return (
    <ComponentBoundary
      what={`panel "${panel}"`}
      retryOn={record.revision}
      loading={
        <p role="status" className="text-ink-muted">
          Loading…
        </p>
      }
      failed={
        <p role="alert" className="rounded-md bg-danger-soft p-3 text-sm text-danger">
          The panel "{panel}" stopped working. Reload the page.
        </p>
      }
    >
      <FoundPanel panel={panel} workspace={useComponentWorkspace(workspace)} record={shown} reloadRecord={reloadRecord} />
    </ComponentBoundary>
  )
}

/** Looks the component up inside the boundary, which reports one a newer server placed after this page loaded. */
function FoundPanel({ panel, ...props }: PanelProps & { readonly panel: string }) {
  const Panel = findPanel(useInstanceComponents(), panel)

  if (Panel === undefined) {
    throw new MissingComponentsError(`This app has no component for the panel "${panel}".`)
  }

  return createElement(Panel, props)
}
