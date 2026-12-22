import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { contractingEntity } from '../db/schema/index.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { ensureTestContractingEntity, okValue, recordCaller, TEST_CONTRACTING_ENTITY } from '../testing/records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { COVERAGE_LIMITS, createCoverageService } from './coverage.ts'
import type { CoverageLimits, CoverageService, FrameworkCoverage } from './coverage.ts'
import { createLinkService } from './links.ts'
import type { LinkService } from './links.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService, RecordView } from './records.ts'

/**
 * The coverage service with the compliance types against real Postgres
 * (VEL-567): records and links across workspaces, restricted references,
 * archived records, and the refusals.
 */

let database: TestDatabase

/** A second current entry, so leaving the contracting entity out is ambiguous. */
const OTHER_ENTITY = 'test_entity_other'
/** An archived entry, which coverage refuses. */
const GONE_ENTITY = 'test_entity_gone'

beforeAll(async () => {
  database = await connectTestDatabase()
  await ensureTestContractingEntity(database.db)
  await database.db
    .insert(contractingEntity)
    .values([
      { id: randomUUID(), key: OTHER_ENTITY, name: 'Other test entity' },
      { id: randomUUID(), key: GONE_ENTITY, name: 'Gone test entity', archivedAt: new Date() },
    ])
    .onConflictDoNothing({ target: contractingEntity.key })
})

afterAll(async () => {
  await database.close()
})

const AS_AT = '2026-12-06'

function records(): RecordService {
  return createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date(`${AS_AT}T10:00:00Z`) })
}

function links(): LinkService {
  return createLinkService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

function coverage(limits: CoverageLimits = COVERAGE_LIMITS): CoverageService {
  return createCoverageService({ db: database.db, registry: FIXTURE_RECORD_TYPES, now: () => new Date(`${AS_AT}T10:00:00Z`), limits })
}

async function member(workspace: TestWorkspace, label: string, role: WorkspaceRole): Promise<AccountRecordCaller> {
  const caller = await recordCaller(database.db, label)

  await addMembership(database.db, workspace.id, caller.actor.account.id, role)
  return caller
}

interface World {
  /** Where the compliance records sit. */
  readonly compliance: TestWorkspace
  readonly editor: AccountRecordCaller
  readonly viewer: AccountRecordCaller
  /** A workspace the compliance editor cannot reach. */
  readonly hidden: TestWorkspace
  /** Editor in `hidden`, viewer in `compliance`, so it can link from one to the other. */
  readonly hiddenEditor: AccountRecordCaller
  /** A current Person in `compliance`, who owns the records there. */
  readonly person: RecordView
  /** A current Person in `hidden`, who owns the records there. An owner must sit in the record's own workspace (ADR-0031). */
  readonly hiddenPerson: RecordView
}

async function world(label: string): Promise<World> {
  const compliance = await createTestWorkspace(database.db, `${label}-compliance`)
  const owner = await member(compliance, `${label}-owner`, 'owner')
  const editor = await member(compliance, `${label}-editor`, 'editor')
  const viewer = await member(compliance, `${label}-viewer`, 'viewer')
  const hidden = await createTestWorkspace(database.db, `${label}-hidden`)
  const hiddenEditor = await member(hidden, `${label}-hidden-owner`, 'owner')
  await addMembership(database.db, compliance.id, hiddenEditor.actor.account.id, 'viewer')

  const person = okValue(
    await records().create(owner, compliance.slug, {
      type: 'person',
      title: 'Cam Compliance',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-person`) },
      classification: 'personal_information',
    }),
  )
  const hiddenPerson = okValue(
    await records().create(hiddenEditor, hidden.slug, {
      type: 'person',
      title: 'Hal Hidden',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-hidden-person`) },
      classification: 'personal_information',
    }),
  )

  return { compliance, editor, viewer, hidden, hiddenEditor, person, hiddenPerson }
}

function input(w: World, type: string, title: string, status: string, fields: Readonly<Record<string, unknown>>): CreateRecordInput {
  return { type, title, status, ownerId: w.person.id, body: '', fields }
}

/** A record in `hidden`, owned by that workspace's own Person. */
function hiddenInput(w: World, type: string, title: string, status: string, fields: Readonly<Record<string, unknown>>): CreateRecordInput {
  return { ...input(w, type, title, status, fields), ownerId: w.hiddenPerson.id }
}

async function create(caller: AccountRecordCaller, workspace: TestWorkspace, record: CreateRecordInput): Promise<RecordView> {
  return okValue(await records().create(caller, workspace.slug, { ...record, slug: `${record.type}-${randomUUID()}` }))
}

async function link(caller: AccountRecordCaller, workspace: TestWorkspace, sourceId: string, kind: string, targetId: string): Promise<void> {
  okValue(await links().create(caller, workspace.slug, sourceId, { targetId, kind }))
}

/**
 * A framework with two obligations: A.5.10 met by a visible control with
 * evidence, and A.5.9 addressed only by a control in the hidden workspace.
 */
async function framework(w: World) {
  const appliesTo = [TEST_CONTRACTING_ENTITY]
  const f = await create(w.editor, w.compliance, input(w, 'framework', 'A standard', 'in_scope', { kind: 'standard', appliesTo }))
  const late = await create(w.editor, w.compliance, input(w, 'obligation', 'Later control', 'applies', { reference: 'A.5.10', group: 'Annex A.5', appliesTo }))
  const early = await create(w.editor, w.compliance, input(w, 'obligation', 'Earlier control', 'applies', { reference: 'A.5.9', group: 'annex a.5', appliesTo }))
  const visibleControl = await create(w.editor, w.compliance, input(w, 'control', 'Visible control', 'in_place', { appliesTo }))
  const hiddenControl = await create(w.hiddenEditor, w.hidden, hiddenInput(w,'control', 'Hidden control', 'in_place', { appliesTo }))
  const proof = await create(w.editor, w.compliance, input(w, 'evidence', 'Proof', 'current', { collectedOn: '2026-06-01', expiresOn: '2027-06-01' }))

  await link(w.editor, w.compliance, late.id, 'part_of', f.id)
  await link(w.editor, w.compliance, early.id, 'part_of', f.id)
  await link(w.editor, w.compliance, visibleControl.id, 'addresses', late.id)
  await link(w.hiddenEditor, w.hidden, hiddenControl.id, 'addresses', early.id)
  await link(w.editor, w.compliance, proof.id, 'supports', visibleControl.id)

  return { f, late, early, visibleControl, hiddenControl, proof }
}

function rows(value: FrameworkCoverage) {
  return value.coverage.groups.flatMap((group) => group.obligations.map((item) => [item.reference, item.state, item.restrictedControls] as const))
}

describe('the coverage of a framework', () => {
  it('follows links across workspaces, counting a control the caller cannot reach as restricted (Cannot confirm)', async () => {
    const w = await world('cov-main')
    const r = await framework(w)
    const value = okValue(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY }))

    expect(value.framework).toMatchObject({ id: r.f.id, title: 'A standard' })
    expect(value.contractingEntity).toEqual({ key: TEST_CONTRACTING_ENTITY, name: expect.any(String) })
    expect(value.coverage.asAt).toBe(AS_AT)
    // The group is spelt as its first obligation spells it.
    expect(value.coverage.groups.map((group) => group.name)).toEqual(['annex a.5'])
    expect(rows(value)).toEqual([
      ['A.5.9', 'cannot_confirm', 1],
      ['A.5.10', 'met', 0],
    ])
    expect(value.coverage.verdict).toEqual({ ready: false, blocking: 1 })
    expect(value.workspaces.map((workspace) => workspace.slug)).toEqual([w.compliance.slug])

    const met = value.coverage.groups[0]?.obligations[1]
    expect(met?.controls.map((item) => [item.id, item.evidence.map((proof) => [proof.id, proof.endsOn])])).toEqual([[r.visibleControl.id, [[r.proof.id, '2027-06-01']]]])
  })

  it('shows a caller who reaches both workspaces the control itself', async () => {
    const w = await world('cov-both')
    const r = await framework(w)
    const value = okValue(await coverage().forFramework(w.hiddenEditor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY }))

    expect(rows(value)).toEqual([
      ['A.5.9', 'no_evidence', 0],
      ['A.5.10', 'met', 0],
    ])
    expect(new Set(value.workspaces.map((workspace) => workspace.slug))).toEqual(new Set([w.compliance.slug, w.hidden.slug]))
  })

  it('answers a viewer the same as an editor', async () => {
    const w = await world('cov-viewer')
    const r = await framework(w)

    expect(rows(okValue(await coverage().forFramework(w.viewer, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY })))).toEqual([
      ['A.5.9', 'cannot_confirm', 1],
      ['A.5.10', 'met', 0],
    ])
  })

  it('judges evidence on the as-at date', async () => {
    const w = await world('cov-as-at')
    const r = await framework(w)
    const before = okValue(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY, asAt: '2026-05-31' }))
    const after = okValue(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY, asAt: '2027-06-02' }))

    expect(rows(before)[1]).toEqual(['A.5.10', 'no_evidence', 0])
    expect(rows(after)[1]).toEqual(['A.5.10', 'evidence_expired', 0])
  })

  it('never counts archived evidence or an archived obligation', async () => {
    const w = await world('cov-archived')
    const r = await framework(w)

    okValue(await records().archive(w.editor, w.compliance.slug, r.proof.id, { expectedRevision: 1 }))
    expect(rows(okValue(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY })))[1]).toEqual([
      'A.5.10',
      'no_evidence',
      0,
    ])

    okValue(await records().archive(w.editor, w.compliance.slug, r.early.id, { expectedRevision: 1 }))
    expect(rows(okValue(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY })))).toEqual([['A.5.10', 'no_evidence', 0]])
  })

  it('still counts an archived control the caller cannot reach, so the answer never tells its archive state', async () => {
    const w = await world('cov-archived-restricted')
    const r = await framework(w)
    const ask = async () => rows(okValue(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY })))[0]
    const before = await ask()

    okValue(await records().archive(w.hiddenEditor, w.hidden.slug, r.hiddenControl.id, { expectedRevision: 1 }))

    expect(before).toEqual(['A.5.9', 'cannot_confirm', 1])
    expect(await ask()).toEqual(before)
    // The caller who reaches the control reads it as archived, so it does not count for them.
    expect(rows(okValue(await coverage().forFramework(w.hiddenEditor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY })))[0]).toEqual(['A.5.9', 'gap', 0])
  })

  it('lists an obligation under each framework it is part of', async () => {
    const w = await world('cov-two')
    const r = await framework(w)
    const second = await create(w.editor, w.compliance, input(w, 'framework', 'A law', 'considering', { kind: 'law', appliesTo: [TEST_CONTRACTING_ENTITY] }))

    await link(w.editor, w.compliance, r.late.id, 'part_of', second.id)

    expect(rows(okValue(await coverage().forFramework(w.editor, w.compliance.slug, second.id, { contractingEntity: TEST_CONTRACTING_ENTITY })))).toEqual([['A.5.10', 'met', 0]])
  })

  it('counts an obligation the caller cannot reach as restricted, which stops the framework being ready', async () => {
    const w = await world('cov-restricted-obligation')
    const appliesTo = [TEST_CONTRACTING_ENTITY]
    const f = await create(w.editor, w.compliance, input(w, 'framework', 'A rule set', 'in_scope', { kind: 'internal', appliesTo }))
    const hiddenObligation = await create(w.hiddenEditor, w.hidden, hiddenInput(w,'obligation', 'Hidden', 'not_applicable', { appliesTo, applicabilityReason: 'r' }))

    await link(w.hiddenEditor, w.hidden, hiddenObligation.id, 'part_of', f.id)

    const value = okValue(await coverage().forFramework(w.editor, w.compliance.slug, f.id, { contractingEntity: TEST_CONTRACTING_ENTITY }))

    expect(value.coverage.groups).toEqual([])
    expect(value.coverage.restrictedObligations).toBe(1)
    expect(value.coverage.verdict).toEqual({ ready: false, blocking: 1 })
  })

  it('judges for the contracting entity asked for', async () => {
    const w = await world('cov-entity')
    const r = await framework(w)
    const value = okValue(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: OTHER_ENTITY }))

    expect(rows(value)).toEqual([
      ['A.5.9', 'not_for_entity', 1],
      ['A.5.10', 'not_for_entity', 0],
    ])
    expect(value.coverage.verdict).toEqual({ ready: true, blocking: 0 })
    expect(value.contractingEntities.map((entity) => entity.key)).toEqual(expect.arrayContaining([TEST_CONTRACTING_ENTITY, OTHER_ENTITY]))
    expect(value.contractingEntities.map((entity) => entity.key)).not.toContain(GONE_ENTITY)
  })
})

describe('refusing a coverage', () => {
  it('refuses an unknown or archived contracting entity, and asks for one when there are several', async () => {
    const w = await world('cov-refuse-entity')
    const r = await framework(w)

    expect(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: 'no_such_entity' })).toMatchObject({ refusal: 'unknown_contracting_entity' })
    expect(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: GONE_ENTITY })).toMatchObject({ refusal: 'unknown_contracting_entity' })
    expect(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id)).toMatchObject({ refusal: 'contracting_entity_required' })
  })

  it('refuses a malformed contracting entity key, such as one holding NUL, as invalid input', async () => {
    const w = await world('cov-refuse-key')
    const r = await framework(w)

    for (const key of ['a\u0000b', 'Upper', '', 'x'.repeat(101)]) {
      const outcome = await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: key })

      expect(outcome).toMatchObject({ refusal: 'invalid_input' })
      expect(outcome.kind === 'refused' ? outcome.issues.map((issue) => issue.path) : []).toContain('contractingEntity')
    }
  })

  it('reads up to each bound and refuses one more as too large', async () => {
    const w = await world('cov-refuse-large')
    const r = await framework(w)
    const ask = (limits: CoverageLimits) => coverage(limits).forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY })

    // Two obligations, one readable "Addresses" link (the other is from a restricted control) and one "Supports" link.
    expect((await ask({ obligations: 2, controlLinks: 1, evidenceLinks: 1 })).kind).toBe('ok')
    expect(await ask({ obligations: 1, controlLinks: 1, evidenceLinks: 1 })).toMatchObject({ refusal: 'too_large' })
    expect(await ask({ obligations: 2, controlLinks: 0, evidenceLinks: 1 })).toMatchObject({ refusal: 'too_large' })
    expect(await ask({ obligations: 2, controlLinks: 1, evidenceLinks: 0 })).toMatchObject({ refusal: 'too_large' })
  })

  it('counts restricted references apart from the bounds, so another workspace cannot push a framework past one', async () => {
    const w = await world('cov-refuse-flood')
    const r = await framework(w)

    for (const title of ['Hidden two', 'Hidden three']) {
      const control = await create(w.hiddenEditor, w.hidden, hiddenInput(w,'control', title, 'in_place', { appliesTo: [TEST_CONTRACTING_ENTITY] }))
      await link(w.hiddenEditor, w.hidden, control.id, 'addresses', r.early.id)
    }

    const value = okValue(await coverage({ obligations: 2, controlLinks: 1, evidenceLinks: 1 }).forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY }))

    expect(rows(value)[0]).toEqual(['A.5.9', 'cannot_confirm', 3])
  })

  it('refuses a malformed as-at date', async () => {
    const w = await world('cov-refuse-date')
    const r = await framework(w)

    const outcome = await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY, asAt: '6 December 2026' })

    expect(outcome).toMatchObject({ refusal: 'invalid_input' })
    expect(new Set(outcome.kind === 'refused' ? outcome.issues.map((issue) => issue.path) : [])).toEqual(new Set(['asAt']))
  })

  it('answers not found for a record that is not a framework, a framework out of reach, and a bad id', async () => {
    const w = await world('cov-refuse-found')
    const r = await framework(w)
    const ask = (caller: AccountRecordCaller, slug: string, id: string) => coverage().forFramework(caller, slug, id, { contractingEntity: TEST_CONTRACTING_ENTITY })

    expect(await ask(w.editor, w.compliance.slug, r.late.id)).toMatchObject({ refusal: 'not_found' })
    expect(await ask(w.editor, w.hidden.slug, r.f.id)).toMatchObject({ refusal: 'not_found' })
    expect(await ask(w.editor, w.compliance.slug, 'a\u0000b')).toMatchObject({ refusal: 'not_found' })
    expect(await ask(w.editor, w.compliance.slug, randomUUID())).toMatchObject({ refusal: 'not_found' })
  })

  it('refuses a retired framework and an archived one', async () => {
    const w = await world('cov-refuse-retired')
    const r = await framework(w)

    okValue(await records().update(w.editor, w.compliance.slug, r.f.id, { expectedRevision: 1, changes: { status: 'retired' } }))
    expect(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY })).toMatchObject({ refusal: 'framework_retired' })

    okValue(await records().archive(w.editor, w.compliance.slug, r.f.id, { expectedRevision: 2 }))
    expect(await coverage().forFramework(w.editor, w.compliance.slug, r.f.id, { contractingEntity: TEST_CONTRACTING_ENTITY })).toMatchObject({ refusal: 'archived' })
  })
})
