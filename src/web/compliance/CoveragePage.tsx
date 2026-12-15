import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'

import type { ContractingEntity } from '../api/contractingEntityApi.ts'
import { fetchContractingEntities } from '../api/contractingEntityApi.ts'
import { COVERAGE_STATES, fetchFrameworkCoverage } from '../api/coverageApi.ts'
import type { CoverageObligation, FrameworkCoverage } from '../api/coverageApi.ts'
import { refusalMessage } from '../api/refusalMessages.ts'
import { useApiRead } from '../api/useApiRead.ts'
import type { ReadState } from '../api/useApiRead.ts'
import { Badge } from '../components/ui/badge.tsx'
import { Button } from '../components/ui/button.tsx'
import { Input } from '../components/ui/input.tsx'
import { Label } from '../components/ui/label.tsx'
import { Select } from '../components/ui/select.tsx'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../components/ui/table.tsx'
import { formatCalendarDate, statusLabel } from '../records/recordLabels.ts'
import { recordPath } from '../records/recordSections.ts'
import type { Workspace } from '../session/session.ts'
import type { Rail, Section } from '../shell/sections.ts'
import { sectionForRecordType, useRail } from '../shell/sections.ts'
import { coverageCsv, coverageCsvFileName } from './coverageCsv.ts'
import { COVERAGE_STATE_LABELS, COVERAGE_STATE_TONES, coverageRefusalMessage } from './coverageLabels.ts'
import { CONTROL_TYPE_NAME, localCalendarDate, OBLIGATION_TYPE_NAME } from './coveragePaths.ts'

const ENTITY_PARAMETER = 'entity'
const AS_AT_PARAMETER = 'asAt'
const CALENDAR_DATE = /^\d{4}-\d{2}-\d{2}$/u

interface CoverageProps {
  readonly workspace: Workspace
  readonly section: Section
  readonly frameworkId: string
}

/**
 * How ready one Framework is for an audit (VEL-567, compliance design §7): a
 * verdict, a count for each state, and its obligations by group with their
 * relevant controls. The contracting entity and the as-at date live in the
 * URL, so a view can be shared and reloaded. The picker shows only when
 * there is more than one entity. Records the person cannot reach are only
 * counted.
 */
export function CoveragePage({ workspace, section, frameworkId }: CoverageProps) {
  const entities = useApiRead((signal) => fetchContractingEntities(false, signal), 'contracting-entities')
  const [params, setParams] = useSearchParams()
  const asAtParameter = params.get(AS_AT_PARAMETER)
  // Read once when the view opens, so a render does not change the date under the person.
  const [today] = useState(() => localCalendarDate(new Date()))
  const asAt = asAtParameter !== null && CALENDAR_DATE.test(asAtParameter) ? asAtParameter : today

  const change = (name: string, value: string): void => {
    const next = new URLSearchParams(params)
    next.set(name, value)
    setParams(next, { replace: true })
  }

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-4">
      <div className="flex flex-col gap-2">
        <Link className="text-sm text-ink-muted hover:underline" to={recordPath(workspace.slug, section.slug, frameworkId)}>
          Back to the framework
        </Link>
        {/* Focusable from script only: the shell moves focus here after navigation. */}
        <h1 tabIndex={-1} className="text-2xl font-medium text-ink outline-none">
          Coverage
        </h1>
      </div>
      {entities.state.kind !== 'loaded' ? (
        <EntitiesStatus state={entities.state} />
      ) : entities.state.value.length === 0 ? (
        <p className="text-ink-muted">There are no current contracting entities, so there is nothing to judge coverage for. A platform admin adds them on the admin page.</p>
      ) : (
        <CoverageBody
          workspace={workspace}
          frameworkId={frameworkId}
          entities={entities.state.value}
          chosenEntity={params.get(ENTITY_PARAMETER)}
          asAt={asAt}
          onEntity={(key) => change(ENTITY_PARAMETER, key)}
          onAsAt={(date) => change(AS_AT_PARAMETER, date)}
        />
      )}
    </div>
  )
}

function EntitiesStatus({ state }: { readonly state: ReadState<readonly ContractingEntity[]> }) {
  switch (state.kind) {
    case 'loading':
      return <p className="text-ink-muted">Loading the contracting entities…</p>
    case 'failed':
      return <p className="text-danger">Could not load the contracting entities: {state.message}</p>
    case 'refused':
      return <p className="text-danger">Could not load the contracting entities: {refusalMessage(state.error)}</p>
    case 'loaded':
      return null
  }
}

/** The entity to show: the one the URL names if it is current, or else the first. Null when there are none. */
function entityToShow(entities: readonly ContractingEntity[], chosen: string | null): string | null {
  const named = entities.find((entity) => entity.key === chosen)

  return (named ?? entities[0])?.key ?? null
}

function CoverageBody({
  workspace,
  frameworkId,
  entities,
  chosenEntity,
  asAt,
  onEntity,
  onAsAt,
}: {
  readonly workspace: Workspace
  readonly frameworkId: string
  readonly entities: readonly ContractingEntity[]
  readonly chosenEntity: string | null
  readonly asAt: string
  readonly onEntity: (key: string) => void
  readonly onAsAt: (date: string) => void
}) {
  const entity = entityToShow(entities, chosenEntity)
  const coverage = useApiRead(
    (signal) => fetchFrameworkCoverage(workspace.slug, frameworkId, { contractingEntity: entity, asAt }, signal),
    `${workspace.slug}:${frameworkId}:${entity ?? ''}:${asAt}`,
  )

  return (
    <>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {entities.length > 1 && entity !== null ? (
          <Label>
            Contracting entity
            <Select value={entity} onChange={(event) => onEntity(event.target.value)}>
              {entities.map((option) => (
                <option key={option.key} value={option.key}>
                  {option.name}
                </option>
              ))}
            </Select>
          </Label>
        ) : null}
        <Label>
          As at
          <Input
            type="date"
            value={asAt}
            onChange={(event) => {
              // A date input reports an empty value while a date is part typed; keep the last whole date until then.
              if (CALENDAR_DATE.test(event.target.value)) {
                onAsAt(event.target.value)
              }
            }}
          />
        </Label>
      </div>
      {coverage.state.kind === 'loaded' ? <CoverageView value={coverage.state.value} /> : <CoverageStatus state={coverage.state} />}
    </>
  )
}

function CoverageStatus({ state }: { readonly state: ReadState<FrameworkCoverage> }) {
  switch (state.kind) {
    case 'loading':
      return <p className="text-ink-muted">Loading the coverage…</p>
    case 'failed':
      return <p className="text-danger">Could not load the coverage: {state.message}</p>
    case 'refused':
      return <p className="text-danger">{coverageRefusalMessage(state.error)}</p>
    case 'loaded':
      return null
  }
}

/** Starts a download of the CSV. Built in the browser, so nothing more is asked of the server. */
function downloadCsv(value: FrameworkCoverage): void {
  const url = URL.createObjectURL(new Blob([coverageCsv(value)], { type: 'text/csv;charset=utf-8' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = coverageCsvFileName(value)
  anchor.click()
  URL.revokeObjectURL(url)
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`
}

function CoverageView({ value }: { readonly value: FrameworkCoverage }) {
  const rail = useRail()
  const { coverage } = value
  const slugs = new Map(value.workspaces.map((workspace) => [workspace.id, workspace.slug]))

  return (
    <>
      <section aria-labelledby="verdict-heading" className="flex flex-col gap-3 rounded-lg border border-border bg-surface p-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="verdict-heading" className="text-lg font-medium text-ink">
            {value.framework.title} for {value.contractingEntity.name}, as at {formatCalendarDate(coverage.asAt)}
          </h2>
          <Button variant="secondary" onClick={() => downloadCsv(value)}>
            Download CSV
          </Button>
        </div>
        <p className="text-ink">
          {coverage.verdict.ready ? (
            <Badge tone="success">Ready</Badge>
          ) : (
            <>
              <Badge tone="danger">Not ready</Badge> {plural(coverage.verdict.blocking, 'obligation stops', 'obligations stop')} it.
            </>
          )}
        </p>
        {coverage.restrictedObligations > 0 ? (
          <p className="text-sm text-ink-muted">
            {plural(coverage.restrictedObligations, 'obligation', 'obligations')} of this framework sit in workspaces you cannot open. They are not
            listed, and they stop it being ready.
          </p>
        ) : null}
        <dl aria-label="Obligations by state" className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3 lg:grid-cols-5">
          {COVERAGE_STATES.map((state) => (
            <div key={state} className="flex justify-between gap-2">
              <dt className="text-ink-muted">{COVERAGE_STATE_LABELS[state]}</dt>
              <dd className="font-medium text-ink">{coverage.counts[state]}</dd>
            </div>
          ))}
        </dl>
      </section>
      {coverage.groups.length === 0 ? <p className="text-ink-muted">No obligations you can open are part of this framework yet.</p> : null}
      {coverage.groups.map((group, index) => (
        <section key={group.name ?? `ungrouped-${index}`} aria-label={group.name ?? 'No group'} className="flex flex-col gap-2">
          <h2 className="text-lg font-medium text-ink">{group.name ?? 'No group'}</h2>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Reference</TableHead>
                <TableHead>Obligation</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Relevant controls</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {group.obligations.map((obligation) => (
                <ObligationRow key={obligation.id} rail={rail} slugs={slugs} obligation={obligation} />
              ))}
            </TableBody>
          </Table>
        </section>
      ))}
    </>
  )
}

/** A link to a record in its own workspace, or its title alone when no section lists its type. */
function RecordLink({ rail, slug, typeName, id, title }: { readonly rail: Rail; readonly slug: string | undefined; readonly typeName: string; readonly id: string; readonly title: string }) {
  const section = sectionForRecordType(rail, typeName)

  return section === undefined || slug === undefined ? (
    <>{title}</>
  ) : (
    <Link className="text-accent hover:underline" to={recordPath(slug, section.slug, id)}>
      {title}
    </Link>
  )
}

function ObligationRow({ rail, slugs, obligation }: { readonly rail: Rail; readonly slugs: ReadonlyMap<string, string>; readonly obligation: CoverageObligation }) {
  return (
    <TableRow>
      <TableCell>{obligation.reference ?? ''}</TableCell>
      <TableCell>
        <RecordLink rail={rail} slug={slugs.get(obligation.workspaceId)} typeName={OBLIGATION_TYPE_NAME} id={obligation.id} title={obligation.title} />
        {obligation.applicabilityReason !== null && (obligation.state === 'not_applicable' || obligation.state === 'not_for_entity') ? (
          <p className="text-sm text-ink-muted">{obligation.applicabilityReason}</p>
        ) : null}
      </TableCell>
      <TableCell>
        <div className="flex flex-wrap gap-1">
          <Badge tone={COVERAGE_STATE_TONES[obligation.state]}>{COVERAGE_STATE_LABELS[obligation.state]}</Badge>
          {obligation.needsWork ? <Badge tone="warning">Needs work</Badge> : null}
        </div>
      </TableCell>
      <TableCell>
        <ul className="flex flex-col gap-1">
          {obligation.controls.map((control) => (
            <li key={control.id}>
              <RecordLink rail={rail} slug={slugs.get(control.workspaceId)} typeName={CONTROL_TYPE_NAME} id={control.id} title={control.title} />{' '}
              <span className="text-sm text-ink-muted">({statusLabel(control.status)})</span>
            </li>
          ))}
          {obligation.restrictedControls > 0 ? (
            <li className="text-sm text-ink-muted">{plural(obligation.restrictedControls, 'control you cannot open', 'controls you cannot open')}</li>
          ) : null}
          {obligation.controls.length === 0 && obligation.restrictedControls === 0 ? <li className="text-ink-muted">None</li> : null}
        </ul>
      </TableCell>
    </TableRow>
  )
}
