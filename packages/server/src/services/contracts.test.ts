import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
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
import { createLinkService } from './links.ts'
import type { LinkOutcome, LinkService } from './links.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService, RecordView } from './records.ts'

/**
 * The Contract type end to end, with the production registry against real
 * Postgres (VEL-608): its one contracting entity, its renewal order, and its
 * "For" link to one Vendor.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
  await ensureTestContractingEntity(database.db)
})

afterAll(async () => {
  await database.close()
})

/** An account given `role` in a workspace. A workspace with members keeps an owner, so the first member of each is one. */
async function member(workspace: TestWorkspace, label: string, role: 'owner' | 'editor'): Promise<AccountRecordCaller> {
  const caller = await recordCaller(database.db, label)

  await addMembership(database.db, workspace.id, caller.actor.account.id, role)
  return caller
}

function records(): RecordService {
  return createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

function links(): LinkService {
  return createLinkService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

function refusalOf(outcome: LinkOutcome<unknown>): string | undefined {
  expect(outcome.kind).toBe('refused')
  return outcome.kind === 'refused' ? outcome.refusal : undefined
}

interface ContractWorld {
  readonly workspace: TestWorkspace
  readonly editor: AccountRecordCaller
  /** A current Person in `workspace`, who owns every record here. An owner must be in the record's own workspace (ADR-0031). */
  readonly person: RecordView
}

async function world(label: string): Promise<ContractWorld> {
  const workspace = await createTestWorkspace(database.db, `${label}-team`)
  // The owner writes the Person. The editor writes the records.
  const owner = await member(workspace, `${label}-owner`, 'owner')
  const editor = await member(workspace, `${label}-editor`, 'editor')

  const person = okValue(
    await records().create(owner, workspace.slug, {
      type: 'person',
      title: 'Casey Owner',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-person`) },
      classification: 'personal_information',
    }),
  )

  return { workspace, editor, person }
}

/** A contracting entity with a key no other test uses, archived when asked. */
async function entity(label: string, archived = false): Promise<string> {
  const key = `${label}_${randomUUID().replaceAll('-', '')}`

  await database.db.insert(contractingEntity).values({ id: randomUUID(), key, name: `Entity ${key}`, archivedAt: archived ? new Date() : null })
  return key
}

function contract(w: ContractWorld, title: string, fields: Readonly<Record<string, string>> = {}): CreateRecordInput {
  return {
    type: 'contract',
    title,
    status: 'active',
    ownerId: w.person.id,
    body: '',
    fields: { contractingEntity: TEST_CONTRACTING_ENTITY, renewalDate: '2027-07-01', ...fields },
  }
}

async function vendor(w: ContractWorld, title: string): Promise<RecordView> {
  return okValue(
    await records().create(w.editor, w.workspace.slug, {
      type: 'vendor',
      title,
      status: 'active',
      ownerId: w.person.id,
      body: '',
      fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
      classification: 'internal',
    }),
  )
}

describe('contracts with the production types (VEL-608)', () => {
  it('takes one current contracting entity, refuses an unknown or archived one, and keeps an archived one it already holds', async () => {
    const w = await world('contract-entity')
    const service = records()
    const north = await entity('north')
    const old = await entity('old', true)

    const created = okValue(await service.create(w.editor, w.workspace.slug, contract(w, 'Hosting plan', { contractingEntity: north })))
    expect(created).toMatchObject({ type: 'contract', classification: null, fields: { contractingEntity: north, renewalDate: '2027-07-01' } })

    for (const key of [old, 'no_such_entity']) {
      const refused = await service.create(w.editor, w.workspace.slug, contract(w, 'Refused', { contractingEntity: key }))
      expect(refused).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.contractingEntity', message: 'Choose a current contracting entity' }] })
    }

    await database.db.update(contractingEntity).set({ archivedAt: new Date() }).where(eq(contractingEntity.key, north))

    // The contract already holds north: a change to another field saves.
    const edited = okValue(
      await service.update(w.editor, w.workspace.slug, created.id, {
        expectedRevision: created.revision,
        changes: { fields: { contractingEntity: north, renewalDate: '2028-07-01' } },
      }),
    )
    expect(edited.fields).toMatchObject({ contractingEntity: north, renewalDate: '2028-07-01' })

    // Changing to another archived entry it did not hold is refused.
    const changed = await service.update(w.editor, w.workspace.slug, created.id, {
      expectedRevision: edited.revision,
      changes: { fields: { contractingEntity: old, renewalDate: '2028-07-01' } },
    })
    expect(changed).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.contractingEntity' }] })
  })

  it('lists contracts soonest renewal first, and leaves ended ones out unless asked', async () => {
    const w = await world('contract-list')
    const service = records()

    okValue(await service.create(w.editor, w.workspace.slug, contract(w, 'Later', { renewalDate: '2028-01-01' })))
    okValue(await service.create(w.editor, w.workspace.slug, contract(w, 'Soonest', { renewalDate: '2027-02-01' })))
    okValue(await service.create(w.editor, w.workspace.slug, { ...contract(w, 'Ended', { renewalDate: '2024-01-01' }), status: 'ended' }))
    const titles = async (input: { readonly includeHidden?: boolean }) =>
      okValue(await service.list(w.editor, w.workspace.slug, { type: 'contract', ...input })).records.map((row) => row.title)

    expect(await titles({})).toEqual(['Soonest', 'Later'])
    expect(await titles({ includeHidden: true })).toEqual(['Ended', 'Soonest', 'Later'])
  })

  it('links to its Vendor with "For", which the Vendor shows as Contracts', async () => {
    const w = await world('contract-for')
    const hosting = await vendor(w, 'Hosting')
    const plan = okValue(await records().create(w.editor, w.workspace.slug, contract(w, 'Hosting plan')))

    const link = okValue(await links().create(w.editor, w.workspace.slug, plan.id, { targetId: hosting.id, kind: 'for' }))
    expect(link).toMatchObject({ kind: 'for', label: 'For', direction: 'outgoing', far: { id: hosting.id } })

    const onVendor = okValue(await links().listForRecord(w.editor, w.workspace.slug, hosting.id))
    expect(onVendor.incoming.filter((incoming) => !incoming.derived)).toMatchObject([{ kind: 'for', label: 'Contracts', far: { id: plan.id, title: 'Hosting plan' } }])
  })

  it('refuses a second "For" link, even to an archived Vendor, and allows one once the first is removed', async () => {
    const w = await world('contract-single')
    const first = await vendor(w, 'First vendor')
    const second = await vendor(w, 'Second vendor')
    const plan = okValue(await records().create(w.editor, w.workspace.slug, contract(w, 'Plan')))

    const made = okValue(await links().create(w.editor, w.workspace.slug, plan.id, { targetId: first.id, kind: 'for' }))
    expect(refusalOf(await links().create(w.editor, w.workspace.slug, plan.id, { targetId: second.id, kind: 'for' }))).toBe('link_limit_reached')

    // The link to an archived Vendor still counts.
    const archived = okValue(await records().archive(w.editor, w.workspace.slug, first.id, { expectedRevision: first.revision }))
    expect(refusalOf(await links().create(w.editor, w.workspace.slug, plan.id, { targetId: second.id, kind: 'for' }))).toBe('link_limit_reached')
    // A link to an archived record the caller can see is kept until it is restored.
    okValue(await records().restore(w.editor, w.workspace.slug, first.id, { expectedRevision: archived.revision }))

    // Another contract may link to the same Vendor: the limit is per source.
    const other = okValue(await records().create(w.editor, w.workspace.slug, contract(w, 'Other plan')))
    okValue(await links().create(w.editor, w.workspace.slug, other.id, { targetId: second.id, kind: 'for' }))

    expect(await links().remove(w.editor, w.workspace.slug, plan.id, made.id ?? '')).toEqual({ kind: 'ok', value: null })
    expect(okValue(await links().create(w.editor, w.workspace.slug, plan.id, { targetId: second.id, kind: 'for' }))).toMatchObject({ far: { id: second.id } })
  })

  it('answers link_exists for the same link made again, and archived for an archived contract, before the limit', async () => {
    const w = await world('contract-single-order')
    const hosting = await vendor(w, 'Hosting')
    const other = await vendor(w, 'Other')
    const plan = okValue(await records().create(w.editor, w.workspace.slug, contract(w, 'Plan')))

    okValue(await links().create(w.editor, w.workspace.slug, plan.id, { targetId: hosting.id, kind: 'for' }))
    expect(refusalOf(await links().create(w.editor, w.workspace.slug, plan.id, { targetId: hosting.id, kind: 'for' }))).toBe('link_exists')

    okValue(await records().archive(w.editor, w.workspace.slug, plan.id, { expectedRevision: plan.revision }))
    expect(refusalOf(await links().create(w.editor, w.workspace.slug, plan.id, { targetId: other.id, kind: 'for' }))).toBe('archived')
  })

  it('counts a "For" link whose Vendor is in a workspace the caller cannot reach, and shows that Vendor as restricted', async () => {
    const w = await world('contract-single-scope')
    const elsewhere = await createTestWorkspace(database.db, 'contract-single-scope-elsewhere')
    const elsewhereOwner = await member(elsewhere, 'contract-single-scope-elsewhere-owner', 'owner')
    // The remote Vendor's owner must be a Person of its own workspace (ADR-0031).
    const elsewherePerson = okValue(
      await records().create(elsewhereOwner, elsewhere.slug, {
        type: 'person',
        title: 'Elsewhere Person',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail('contract-single-scope-elsewhere-person') },
        classification: 'personal_information',
      }),
    )
    // An editor here who can also see the other workspace makes the first link.
    const cross = await member(w.workspace, 'contract-single-scope-cross', 'editor')
    await addMembership(database.db, elsewhere.id, cross.actor.account.id, 'viewer')

    const remote = okValue(
      await records().create(elsewhereOwner, elsewhere.slug, {
        type: 'vendor',
        title: 'Remote vendor',
        status: 'active',
        ownerId: elsewherePerson.id,
        body: '',
        fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
        classification: 'internal',
      }),
    )
    const local = await vendor(w, 'Local vendor')
    const plan = okValue(await records().create(w.editor, w.workspace.slug, contract(w, 'Plan')))

    okValue(await links().create(cross, w.workspace.slug, plan.id, { targetId: remote.id, kind: 'for' }))

    // The editor here cannot see the remote Vendor, and still cannot add a second "For" link.
    expect(refusalOf(await links().create(w.editor, w.workspace.slug, plan.id, { targetId: local.id, kind: 'for' }))).toBe('link_limit_reached')
    const onPlan = okValue(await links().listForRecord(w.editor, w.workspace.slug, plan.id))
    expect(onPlan.outgoing.filter((outgoing) => !outgoing.derived)).toMatchObject([{ kind: 'for', far: { restricted: true } }])
  })

  it('lets exactly one of two "For" links to different Vendors through when they are made at once', async () => {
    const w = await world('contract-single-race')
    const first = await vendor(w, 'First vendor')
    const second = await vendor(w, 'Second vendor')
    const plan = okValue(await records().create(w.editor, w.workspace.slug, contract(w, 'Plan')))

    const racing = await Promise.all([
      links().create(w.editor, w.workspace.slug, plan.id, { targetId: first.id, kind: 'for' }),
      links().create(w.editor, w.workspace.slug, plan.id, { targetId: second.id, kind: 'for' }),
    ])

    expect(racing.map((outcome) => outcome.kind).sort()).toEqual(['ok', 'refused'])
    expect(racing.find((outcome) => outcome.kind === 'refused')).toMatchObject({ refusal: 'link_limit_reached' })

    const onPlan = okValue(await links().listForRecord(w.editor, w.workspace.slug, plan.id))
    expect(onPlan.outgoing.filter((outgoing) => !outgoing.derived)).toHaveLength(1)
  })
})
