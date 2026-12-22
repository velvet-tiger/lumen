import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { contractingEntity } from '../db/schema/index.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { ensureTestContractingEntity, okValue, recordCaller, TEST_CONTRACTING_ENTITY } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import { createLinkService } from './links.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService, RecordView } from './records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

/**
 * The Vendor type end to end, with the production registry against real
 * Postgres (VEL-534): a vendor with a Person of its own workspace as reviewer
 * (ADR-0031), the renewal order, a Project that depends on it, and a Person's
 * hard delete while a vendor names them.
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

interface VendorWorld {
  readonly workspace: TestWorkspace
  readonly owner: AccountRecordCaller
  readonly editor: AccountRecordCaller
  /** A current Person in `workspace`. An owner or reviewer must sit in the record's own workspace (ADR-0031). */
  readonly person: RecordView
}

async function world(label: string): Promise<VendorWorld> {
  const workspace = await createTestWorkspace(database.db, `${label}-team`)
  // The owner writes the Person. The editor writes the vendors. A workspace with members keeps an owner anyway.
  const owner = await member(workspace, `${label}-owner`, 'owner')
  const editor = await member(workspace, `${label}-editor`, 'editor')

  const person = okValue(
    await records().create(owner, workspace.slug, {
      type: 'person',
      title: 'Sam Reviewer',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-person`) },
      classification: 'personal_information',
    }),
  )

  return { workspace, owner, editor, person }
}

/** A contracting entity with a key no other test uses, archived when asked. */
async function entity(label: string, archived = false): Promise<string> {
  const key = `${label}_${randomUUID().replaceAll('-', '')}`

  await database.db.insert(contractingEntity).values({ id: randomUUID(), key, name: `Entity ${key}`, archivedAt: archived ? new Date() : null })
  return key
}

async function archive(key: string): Promise<void> {
  await database.db.update(contractingEntity).set({ archivedAt: new Date() }).where(eq(contractingEntity.key, key))
}

function vendor(w: VendorWorld, title: string, fields: Readonly<Record<string, string>>): CreateRecordInput {
  return {
    type: 'vendor',
    title,
    status: 'active',
    ownerId: w.person.id,
    body: '',
    fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], ...fields },
    classification: 'personal_information',
  }
}

describe('vendors with the production types', () => {
  it('records a vendor with a Person of its workspace as reviewer, and refuses a made-up one', async () => {
    const w = await world('vendor-reviewer')
    const service = records()

    const created = okValue(await service.create(w.editor, w.workspace.slug, vendor(w, 'Hosting', { renewalDate: '2027-07-01', reviewer: w.person.id })))
    expect(created).toMatchObject({ workspaceId: w.workspace.id, ownerId: w.person.id, fields: { reviewer: w.person.id, renewalDate: '2027-07-01' } })

    const madeUp = await service.create(w.editor, w.workspace.slug, vendor(w, 'Mail', { renewalDate: '2027-07-01', reviewer: randomUUID() }))
    expect(madeUp).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.reviewer' }] })
  })

  it('refuses as reviewer a record in a workspace the caller cannot reach, with the same answer as a made-up one', async () => {
    const w = await world('vendor-reviewer-unreachable')
    const service = records()
    // A Project in a workspace the editor is not in, owned by a Person of that workspace.
    const other = await createTestWorkspace(database.db, 'vendor-reviewer-other')
    const otherEditor = await member(other, 'vendor-reviewer-other-owner', 'owner')
    const otherPerson = okValue(
      await service.create(otherEditor, other.slug, {
        type: 'person',
        title: 'Other Person',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail('vendor-reviewer-other-person') },
        classification: 'personal_information',
      }),
    )
    const hidden = okValue(
      await service.create(otherEditor, other.slug, { type: 'project', title: 'Hidden', status: 'active', ownerId: otherPerson.id, body: '', fields: {} }),
    )

    const outcome = await service.create(w.editor, w.workspace.slug, vendor(w, 'Hosting', { renewalDate: '2027-07-01', reviewer: hidden.id }))
    const madeUp = await service.create(w.editor, w.workspace.slug, vendor(w, 'Hosting', { renewalDate: '2027-07-01', reviewer: randomUUID() }))

    expect(outcome).toEqual(madeUp)
  })

  it('lists vendors soonest renewal first when no sort is named', async () => {
    const w = await world('vendor-renewal')
    const service = records()
    const make = async (title: string, renewalDate: string) => okValue(await service.create(w.editor, w.workspace.slug, vendor(w, title, { renewalDate }))).title

    await make('Later', '2028-01-01')
    await make('Soonest', '2027-02-01')
    await make('Middle', '2027-09-01')

    const page = okValue(await service.list(w.editor, w.workspace.slug, { type: 'vendor' }))
    expect(page.records.map((row) => row.title)).toEqual(['Soonest', 'Middle', 'Later'])
  })

  it('leaves ended vendors out of the list unless asked, so an old renewal date does not sort them first', async () => {
    const w = await world('vendor-ended')
    const service = records()
    okValue(await service.create(w.editor, w.workspace.slug, vendor(w, 'Current', { renewalDate: '2027-07-01' })))
    okValue(await service.create(w.editor, w.workspace.slug, { ...vendor(w, 'Ended', { renewalDate: '2024-01-01' }), status: 'ended' }))
    const titles = async (input: { readonly includeHidden?: boolean; readonly status?: string }) =>
      okValue(await service.list(w.editor, w.workspace.slug, { type: 'vendor', ...input })).records.map((row) => row.title)

    expect(await titles({})).toEqual(['Current'])
    expect(await titles({ includeHidden: true })).toEqual(['Ended', 'Current'])
    expect(await titles({ status: 'ended' })).toEqual(['Ended'])
  })

  it('lets a Project depend on a vendor', async () => {
    const w = await world('vendor-link')
    const service = records()
    const links = createLinkService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
    const hosting = okValue(await service.create(w.editor, w.workspace.slug, vendor(w, 'Hosting', { renewalDate: '2027-07-01' })))
    const project = okValue(
      await service.create(w.editor, w.workspace.slug, { type: 'project', title: 'Job board', status: 'active', ownerId: w.person.id, body: '', fields: {} }),
    )

    const link = okValue(await links.create(w.editor, w.workspace.slug, project.id, { targetId: hosting.id, kind: 'depends_on' }))
    expect(link).toMatchObject({ kind: 'depends_on' })

    const onVendor = okValue(await links.listForRecord(w.editor, w.workspace.slug, hosting.id))
    expect(JSON.stringify(onVendor)).toContain(project.id)
  })

  it('refuses to hard-delete a Person a vendor names as reviewer', async () => {
    const w = await world('vendor-reviewer-delete')
    const service = records()
    const admin = await recordCaller(database.db, 'vendor-reviewer-delete-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    // Another Person owns the vendor, so only the reviewer field names this one.
    const owner = okValue(
      await service.create(w.owner, w.workspace.slug, {
        type: 'person',
        title: 'Olive Owner',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail('vendor-reviewer-delete-owner') },
        classification: 'personal_information',
      }),
    )
    const reviewed = okValue(
      await service.create(w.editor, w.workspace.slug, { ...vendor(w, 'Hosting', { renewalDate: '2027-07-01', reviewer: w.person.id }), ownerId: owner.id }),
    )
    const archived = okValue(await service.archive(w.owner, w.workspace.slug, w.person.id, { expectedRevision: w.person.revision }))

    expect(await service.hardDelete(admin, w.person.id, { expectedRevision: archived.revision })).toMatchObject({ kind: 'refused', refusal: 'person_field_in_use' })

    // Once the vendor names another reviewer, the delete goes ahead.
    okValue(await service.update(w.editor, w.workspace.slug, reviewed.id, { expectedRevision: reviewed.revision, changes: { fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01', reviewer: owner.id } } }))
    expect(await service.hardDelete(admin, w.person.id, { expectedRevision: archived.revision })).toEqual({ kind: 'ok', value: null })
  })
})

describe('contracting entities on a vendor (ADR-0025)', () => {
  it('takes only current entries on create, naming the one at fault, and keeps an archived one the record already has', async () => {
    const w = await world('vendor-entities')
    const service = records()
    const north = await entity('north')
    const south = await entity('south')
    const old = await entity('old', true)

    const both = okValue(await service.create(w.editor, w.workspace.slug, { ...vendor(w, 'Both', { renewalDate: '2027-07-01' }), fields: { contractingEntities: [north, south], renewalDate: '2027-07-01' } }))
    expect(both.fields).toMatchObject({ contractingEntities: [north, south] })

    for (const keys of [[north, old], [north, 'no_such_entity']]) {
      const refused = await service.create(w.editor, w.workspace.slug, { ...vendor(w, 'Refused', {}), fields: { contractingEntities: keys, renewalDate: '2027-07-01' } })
      expect(refused).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.contractingEntities.1', message: 'Choose a current contracting entity' }] })
    }

    await archive(south)
    // The record already holds south: a change that keeps it saves.
    const renamed = okValue(await service.update(w.editor, w.workspace.slug, both.id, { expectedRevision: both.revision, changes: { title: 'Both, renamed' } }))
    expect(renamed.fields).toMatchObject({ contractingEntities: [north, south] })
    // Adding an archived entry it did not hold is refused.
    const added = await service.update(w.editor, w.workspace.slug, both.id, {
      expectedRevision: renamed.revision,
      changes: { fields: { contractingEntities: [north, south, old], renewalDate: '2027-07-01' } },
    })
    expect(added).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.contractingEntities.2' }] })
  })

  it('refuses a revert that brings back an entry archived since, and allows one that keeps what the record holds', async () => {
    const w = await world('vendor-entities-revert')
    const service = records()
    const north = await entity('north')
    const east = await entity('east')

    const first = okValue(await service.create(w.editor, w.workspace.slug, { ...vendor(w, 'Revert', {}), fields: { contractingEntities: [north, east], renewalDate: '2027-07-01' } }))
    const second = okValue(
      await service.update(w.editor, w.workspace.slug, first.id, { expectedRevision: first.revision, changes: { fields: { contractingEntities: [north], renewalDate: '2027-07-01' } } }),
    )
    await archive(east)

    const back = await service.revert(w.editor, w.workspace.slug, first.id, { expectedRevision: second.revision, toRevision: first.revision })
    // A revert names the revision as well as the field, as for any field that no longer fits.
    expect(back).toMatchObject({
      kind: 'refused',
      refusal: 'invalid_input',
      issues: [{ path: 'toRevision' }, { path: 'fields.contractingEntities.1', message: 'Choose a current contracting entity' }],
    })

    await archive(north)
    const third = okValue(await service.update(w.editor, w.workspace.slug, first.id, { expectedRevision: second.revision, changes: { title: 'Revert, renamed' } }))
    // Revision 2 holds north only, which the record holds now, archived.
    const kept = okValue(await service.revert(w.editor, w.workspace.slug, first.id, { expectedRevision: third.revision, toRevision: second.revision }))
    expect(kept.fields).toMatchObject({ contractingEntities: [north] })
  })
})

describe('contracting entities on a policy Page (ADR-0025)', () => {
  function policy(w: VendorWorld, appliesTo: readonly string[]): CreateRecordInput {
    return {
      type: 'page',
      title: `Policy ${randomUUID()}`,
      status: 'published',
      ownerId: w.person.id,
      body: '# Policy',
      fields: { kind: 'policy', appliesTo: [...appliesTo] },
      classification: 'internal',
    }
  }

  it('refuses an archived or unknown key on create and on update, naming the entry, and keeps one the page already holds', async () => {
    const w = await world('page-entities')
    const service = records()
    const current = await entity('current')
    const archivedOne = await entity('archived', true)

    for (const keys of [[current, archivedOne], [current, 'no_such_entity']]) {
      expect(await service.create(w.editor, w.workspace.slug, policy(w, keys))).toMatchObject({
        kind: 'refused',
        refusal: 'invalid_fields',
        issues: [{ path: 'fields.appliesTo.1', message: 'Choose a current contracting entity' }],
      })
    }

    const page = okValue(await service.create(w.editor, w.workspace.slug, policy(w, [current])))
    for (const keys of [[current, archivedOne], ['no_such_entity']]) {
      const refused = await service.update(w.editor, w.workspace.slug, page.id, { expectedRevision: page.revision, changes: { fields: { kind: 'policy', appliesTo: keys } } })
      expect(refused).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: `fields.appliesTo.${keys.length - 1}` }] })
    }

    await archive(current)
    const renamed = okValue(await service.update(w.editor, w.workspace.slug, page.id, { expectedRevision: page.revision, changes: { title: 'Policy, renamed' } }))
    expect(renamed.fields).toMatchObject({ appliesTo: [current] })
  })
})
