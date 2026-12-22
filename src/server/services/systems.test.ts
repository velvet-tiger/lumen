import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { ensureTestContractingEntity, okValue, recordCaller, TEST_CONTRACTING_ENTITY } from '../testing/records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { createLinkService } from './links.ts'
import type { LinkService, LinkView } from './links.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService, RecordView } from './records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

/**
 * The System type end to end, with the production registry against real
 * Postgres (VEL-536): a system with a Person of its own workspace as owner
 * and access grantor (ADR-0031), its links to a Project, Vendors and another System,
 * the list that hides retired systems, the restore-test sort, and a
 * Person's hard delete while a system names them.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
  await ensureTestContractingEntity(database.db)
})

afterAll(async () => {
  await database.close()
})

async function member(workspace: TestWorkspace, label: string, role: WorkspaceRole): Promise<AccountRecordCaller> {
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

interface SystemWorld {
  readonly workspace: TestWorkspace
  readonly owner: AccountRecordCaller
  readonly editor: AccountRecordCaller
  /** A current Person in `workspace`. An owner or access grantor must sit in the record's own workspace (ADR-0031). */
  readonly person: RecordView
}

async function world(label: string): Promise<SystemWorld> {
  const workspace = await createTestWorkspace(database.db, `${label}-team`)
  // The owner writes the Person. A workspace with members keeps an owner anyway.
  const owner = await member(workspace, `${label}-owner`, 'owner')
  const editor = await member(workspace, `${label}-editor`, 'editor')

  const person = okValue(
    await records().create(owner, workspace.slug, {
      type: 'person',
      title: 'Ari Grantor',
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-person`) },
      classification: 'personal_information',
    }),
  )

  return { workspace, owner, editor, person }
}

function system(w: SystemWorld, title: string, fields: Readonly<Record<string, unknown>> = {}): CreateRecordInput {
  return { type: 'system', title, status: 'live', ownerId: w.person.id, body: '', fields, classification: 'internal' }
}

function vendor(w: SystemWorld, title: string): CreateRecordInput {
  return {
    type: 'vendor',
    title,
    status: 'active',
    ownerId: w.person.id,
    body: '',
    fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
    classification: 'internal',
  }
}

/** The label and far end of each stored link, in one direction. */
function shown(views: readonly LinkView[]): readonly (readonly [string, string | null, string | null])[] {
  return views.filter((view) => !view.derived).map((view) => [view.label, view.far.restricted ? null : view.far.id, view.note] as const)
}

describe('systems with the production types', () => {
  it('records a system with a Person of its workspace as owner and access grantor, and refuses a made-up grantor', async () => {
    const w = await world('system-grantor')
    const service = records()

    const created = okValue(
      await service.create(w.editor, w.workspace.slug, system(w, 'Back office', { kind: 'web_app', accessGrantor: w.person.id, accessMethod: 'Google group "back-office"' })),
    )
    expect(created).toMatchObject({
      workspaceId: w.workspace.id,
      type: 'system',
      ownerId: w.person.id,
      classification: 'internal',
      fields: { kind: 'web_app', accessGrantor: w.person.id },
    })

    const madeUp = await service.create(w.editor, w.workspace.slug, system(w, 'Connector', { accessGrantor: randomUUID() }))
    expect(madeUp).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.accessGrantor' }] })
  })

  it('refuses as grantor an archived Person, and a record the caller cannot reach with the same answer as a made-up one', async () => {
    const w = await world('system-grantor-refused')
    const service = records()

    const archived = okValue(await service.archive(w.owner, w.workspace.slug, w.person.id, { expectedRevision: w.person.revision }))
    // The archived Person cannot own the system either, so another Person does.
    const owner = okValue(
      await service.create(w.owner, w.workspace.slug, {
        type: 'person',
        title: 'Olive Owner',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail('system-grantor-refused-owner') },
        classification: 'personal_information',
      }),
    )
    const withArchived = await service.create(w.editor, w.workspace.slug, { ...system(w, 'Back office', { accessGrantor: archived.id }), ownerId: owner.id })
    expect(withArchived).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.accessGrantor' }] })

    // A Project in a workspace the editor is not in, owned by a Person of that workspace.
    const other = await createTestWorkspace(database.db, 'system-grantor-other')
    const otherOwner = await member(other, 'system-grantor-other-owner', 'owner')
    const otherPerson = okValue(
      await service.create(otherOwner, other.slug, {
        type: 'person',
        title: 'Other Person',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail('system-grantor-other-person') },
        classification: 'personal_information',
      }),
    )
    const hidden = okValue(
      await service.create(otherOwner, other.slug, { type: 'project', title: 'Hidden', status: 'active', ownerId: otherPerson.id, body: '', fields: {} }),
    )

    const unreachable = await service.create(w.editor, w.workspace.slug, { ...system(w, 'Connector', { accessGrantor: hidden.id }), ownerId: owner.id })
    const madeUp = await service.create(w.editor, w.workspace.slug, { ...system(w, 'Connector', { accessGrantor: randomUUID() }), ownerId: owner.id })
    expect(unreachable).toMatchObject({ kind: 'refused', refusal: 'invalid_fields' })
    expect(unreachable).toEqual(madeUp)
  })

  it('belongs to a Project in another workspace, is hosted on a Vendor, and depends on a System and a Vendor', async () => {
    const w = await world('system-links')
    const service = records()
    const linkService = links()

    // The Project lives in another workspace, where the editor can read.
    const other = await createTestWorkspace(database.db, 'system-links-other')
    const otherOwner = await member(other, 'system-links-other-owner', 'owner')
    await addMembership(database.db, other.id, w.editor.actor.account.id, 'viewer')
    const otherPerson = okValue(
      await service.create(otherOwner, other.slug, {
        type: 'person',
        title: 'Other Person',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail('system-links-other-person') },
        classification: 'personal_information',
      }),
    )
    const project = okValue(
      await service.create(otherOwner, other.slug, { type: 'project', title: 'Ravana', status: 'active', ownerId: otherPerson.id, body: '', fields: {} }),
    )

    const server = okValue(await service.create(w.editor, w.workspace.slug, system(w, 'ravana-server', { kind: 'service' })))
    const database_ = okValue(await service.create(w.editor, w.workspace.slug, system(w, 'ravana-db', { kind: 'database' })))
    const host = okValue(await service.create(w.editor, w.workspace.slug, vendor(w, 'Hosting')))
    const mail = okValue(await service.create(w.editor, w.workspace.slug, vendor(w, 'Mail sender')))

    okValue(await linkService.create(w.editor, w.workspace.slug, server.id, { targetId: project.id, kind: 'belongs_to' }))
    okValue(await linkService.create(w.editor, w.workspace.slug, server.id, { targetId: host.id, kind: 'hosted_on', note: 'prod' }))
    okValue(await linkService.create(w.editor, w.workspace.slug, server.id, { targetId: database_.id, kind: 'depends_on' }))
    okValue(await linkService.create(w.editor, w.workspace.slug, server.id, { targetId: mail.id, kind: 'depends_on' }))

    const fromServer = okValue(await linkService.listForRecord(w.editor, w.workspace.slug, server.id))
    expect(shown(fromServer.outgoing)).toEqual([
      ['Belongs to', project.id, null],
      ['Hosted on', host.id, 'prod'],
      ['Depends on', database_.id, null],
      ['Depends on', mail.id, null],
    ])

    expect(shown(okValue(await linkService.listForRecord(w.editor, other.slug, project.id)).incoming)).toEqual([['Systems', server.id, null]])
    expect(shown(okValue(await linkService.listForRecord(w.editor, w.workspace.slug, host.id)).incoming)).toEqual([['Hosts', server.id, 'prod']])
    expect(shown(okValue(await linkService.listForRecord(w.editor, w.workspace.slug, database_.id)).incoming)).toEqual([
      ['Systems that depend on it', server.id, null],
    ])
    expect(shown(okValue(await linkService.listForRecord(w.editor, w.workspace.slug, mail.id)).incoming)).toEqual([
      ['Systems that depend on it', server.id, null],
    ])

    // One link per kind between two records: a Vendor hosting two environments is one link, its note naming both (decision 48).
    expect(await linkService.create(w.editor, w.workspace.slug, server.id, { targetId: host.id, kind: 'hosted_on', note: 'staging' })).toMatchObject({
      kind: 'refused',
      refusal: 'link_exists',
    })

    // A system cannot link to itself, and "Hosted on" only reaches a Vendor.
    expect(await linkService.create(w.editor, w.workspace.slug, server.id, { targetId: server.id, kind: 'depends_on' })).toMatchObject({
      kind: 'refused',
      refusal: 'self_link',
    })
    expect(await linkService.create(w.editor, w.workspace.slug, server.id, { targetId: database_.id, kind: 'hosted_on' })).toMatchObject({
      kind: 'refused',
      refusal: 'unknown_link_kind',
    })
  })

  it('leaves retired systems out of the list unless asked', async () => {
    const w = await world('system-retired')
    const service = records()
    okValue(await service.create(w.editor, w.workspace.slug, system(w, 'Current')))
    okValue(await service.create(w.editor, w.workspace.slug, { ...system(w, 'Retired'), status: 'retired' }))
    const titles = async (input: { readonly includeHidden?: boolean; readonly status?: string }) =>
      okValue(await service.list(w.editor, w.workspace.slug, { type: 'system', sort: 'title', ...input })).records.map((row) => row.title)

    expect(await titles({})).toEqual(['Current'])
    expect(await titles({ includeHidden: true })).toEqual(['Current', 'Retired'])
    expect(await titles({ status: 'retired' })).toEqual(['Retired'])
  })

  it('sorts by the date a restore was last tested, soonest first and untested last', async () => {
    const w = await world('system-restore')
    const service = records()
    const make = async (title: string, fields: Readonly<Record<string, unknown>>) => okValue(await service.create(w.editor, w.workspace.slug, system(w, title, fields)))

    await make('Never tested', {})
    await make('Recent', { lastRestoreTestedOn: '2026-10-01' })
    await make('Oldest', { lastRestoreTestedOn: '2025-03-01' })

    const page = okValue(await service.list(w.editor, w.workspace.slug, { type: 'system', sort: 'field:lastRestoreTestedOn' }))
    expect(page.records.map((row) => row.title)).toEqual(['Oldest', 'Recent', 'Never tested'])
  })

  it('refuses to hard-delete a Person a system names as access grantor', async () => {
    const w = await world('system-grantor-delete')
    const service = records()
    const admin = await recordCaller(database.db, 'system-grantor-delete-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    // Another Person owns the system, so only the access grantor field names this one.
    const owner = okValue(
      await service.create(w.owner, w.workspace.slug, {
        type: 'person',
        title: 'Olive Owner',
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail('system-grantor-delete-owner') },
        classification: 'personal_information',
      }),
    )
    const granted = okValue(
      await service.create(w.editor, w.workspace.slug, { ...system(w, 'Back office', { accessGrantor: w.person.id }), ownerId: owner.id }),
    )
    const archived = okValue(await service.archive(w.owner, w.workspace.slug, w.person.id, { expectedRevision: w.person.revision }))

    expect(await service.hardDelete(admin, w.person.id, { expectedRevision: archived.revision })).toMatchObject({ kind: 'refused', refusal: 'person_field_in_use' })

    // Once the system names another grantor, the delete goes ahead.
    okValue(await service.update(w.editor, w.workspace.slug, granted.id, { expectedRevision: granted.revision, changes: { fields: { accessGrantor: owner.id } } }))
    expect(await service.hardDelete(admin, w.person.id, { expectedRevision: archived.revision })).toEqual({ kind: 'ok', value: null })
  })
})
