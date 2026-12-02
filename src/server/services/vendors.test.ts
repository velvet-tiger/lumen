import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { RECORD_TYPES } from '../records/registry.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { okValue, recordCaller, TEST_CONTRACTING_ENTITY } from '../testing/records.ts'
import { addMembership, createTestWorkspace, ensureDirectoryWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import { createLinkService } from './links.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService, RecordView } from './records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

/**
 * The Vendor type end to end, with the production registry against real
 * Postgres (VEL-534): a vendor outside the person directory with a Person in the person directory as
 * reviewer, the renewal order, a Project that depends on it, and a Person's
 * hard delete while a vendor names them.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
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
  return createRecordService({ db: database.db, registry: RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

interface VendorWorld {
  /** A team workspace, not the person directory. */
  readonly workspace: TestWorkspace
  readonly editor: AccountRecordCaller
  readonly directory: TestWorkspace
  readonly directoryOwner: AccountRecordCaller
  /** A current Person in the person directory. */
  readonly person: RecordView
}

async function world(label: string): Promise<VendorWorld> {
  const workspace = await createTestWorkspace(database.db, `${label}-team`)
  // The editor writes; this workspace's owner exists only because a workspace with members needs one.
  await member(workspace, `${label}-owner`, 'owner')
  const editor = await member(workspace, `${label}-editor`, 'editor')

  const directory = await ensureDirectoryWorkspace(database.db)
  const directoryOwner = await member(directory, `${label}-directory-owner`, 'owner')

  const person = okValue(
    await records().create(directoryOwner, directory.slug, {
      type: 'person',
      title: 'Sam Reviewer',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-person`) },
      classification: 'personal_information',
    }),
  )

  return { workspace, editor, directory, directoryOwner, person }
}

function vendor(w: VendorWorld, title: string, fields: Readonly<Record<string, string>>): CreateRecordInput {
  return {
    type: 'vendor',
    title,
    status: 'active',
    ownerId: w.person.id,
    body: '',
    fields: { contractingEntity: TEST_CONTRACTING_ENTITY, ...fields },
    classification: 'personal_information',
  }
}

describe('vendors with the production types', () => {
  it('records a vendor outside the person directory with a Person in the person directory as reviewer, and refuses a made-up one', async () => {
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
    // A Project in a workspace the editor is not in.
    const other = await createTestWorkspace(database.db, 'vendor-reviewer-other')
    const otherEditor = await member(other, 'vendor-reviewer-other-owner', 'owner')
    const hidden = okValue(
      await service.create(otherEditor, other.slug, { type: 'project', title: 'Hidden', status: 'active', ownerId: w.person.id, body: '', fields: {} }),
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
    const links = createLinkService({ db: database.db, registry: RECORD_TYPES, logger: silentLogger, now: () => new Date() })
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
      await service.create(w.directoryOwner, w.directory.slug, {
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
    const archived = okValue(await service.archive(w.directoryOwner, w.directory.slug, w.person.id, { expectedRevision: w.person.revision }))

    expect(await service.hardDelete(admin, w.person.id, { expectedRevision: archived.revision })).toMatchObject({ kind: 'refused', refusal: 'person_field_in_use' })

    // Once the vendor names another reviewer, the delete goes ahead.
    okValue(await service.update(w.editor, w.workspace.slug, reviewed.id, { expectedRevision: reviewed.revision, changes: { fields: { contractingEntity: TEST_CONTRACTING_ENTITY, renewalDate: '2027-07-01', reviewer: owner.id } } }))
    expect(await service.hardDelete(admin, w.person.id, { expectedRevision: archived.revision })).toEqual({ kind: 'ok', value: null })
  })
})
