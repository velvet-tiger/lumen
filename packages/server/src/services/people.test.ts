import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { classifyRecordConstraint } from '../db/recordConstraints.ts'
import { record } from '../db/schema/index.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { silentLogger } from '../testing/logger.ts'
import { ensureTestContractingEntity, okValue, recordCaller, TEST_CONTRACTING_ENTITY } from '../testing/records.ts'
import { OWNED_RECORDS_MAX } from './records.ts'
import { addMembership, createTestWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService } from './records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

/** The Person rules (plan §3, §5.3, ADR-0031), through the service, with the production types. */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function service(): RecordService {
  return createRecordService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

interface Team {
  readonly workspace: TestWorkspace
  /** An owner of the workspace. */
  readonly editor: AccountRecordCaller
}

/** A fresh workspace and its owner. Persons live in any workspace (ADR-0031). */
async function team(label: string): Promise<Team> {
  const workspace = await createTestWorkspace(database.db, label)
  const editor = await recordCaller(database.db, `${label}-editor`)
  // An owner, because a workspace's first member must be one. Owners may write, like editors.
  await addMembership(database.db, workspace.id, editor.actor.account.id, 'owner')
  return { workspace, editor }
}

function projectInput(title: string, ownerId: string): CreateRecordInput {
  return { type: 'project', title, slug: `p-${randomUUID()}`, status: 'active', body: '', fields: {}, ownerId }
}

function personInput(label: string, fields: Record<string, unknown> = {}): CreateRecordInput {
  return {
    type: 'person',
    title: `Person ${label}`,
    slug: `person-${randomUUID()}`,
    status: 'active',
    body: '',
    classification: 'personal_information',
    fields: { email: uniqueEmail(label), ...fields },
  }
}

function refusalOf(outcome: { readonly kind: string; readonly refusal?: string }): string | undefined {
  expect(outcome.kind).toBe('refused')
  return outcome.refusal
}

describe('where Persons live', () => {
  it('takes a Person in any workspace, not only a seeded one', async () => {
    const d = await team('people-anywhere')

    const person = okValue(await service().create(d.editor, d.workspace.slug, personInput('anywhere')))

    expect(person.workspaceId).toBe(d.workspace.id)
  })

  it('refuses a classification other than personal information', async () => {
    const d = await team('people-classified')

    expect(refusalOf(await service().create(d.editor, d.workspace.slug, { ...personInput('classified'), classification: 'internal' }))).toBe(
      'classification_fixed',
    )
  })

  it('refuses an owner that is a Person in another workspace, even one the caller reaches', async () => {
    const records = service()
    const d = await team('people-cross-owner')
    const other = await team('people-cross-owner-other')
    await addMembership(database.db, other.workspace.id, d.editor.actor.account.id, 'owner')
    const elsewhere = okValue(await records.create(other.editor, other.workspace.slug, personInput('cross-owner')))
    const local = okValue(await records.create(d.editor, d.workspace.slug, personInput('cross-owner-local')))

    expect(refusalOf(await records.create(d.editor, d.workspace.slug, projectInput('Owned', elsewhere.id)))).toBe('invalid_owner')
    const project = okValue(await records.create(d.editor, d.workspace.slug, projectInput('Owned', local.id)))
    expect(refusalOf(await records.update(d.editor, d.workspace.slug, project.id, { expectedRevision: 1, changes: { ownerId: elsewhere.id } }))).toBe('invalid_owner')
    // Owner candidates are the workspace's own Persons only.
    const candidates = okValue(await records.listOwnerCandidates(d.editor, d.workspace.slug)).map((candidate) => candidate.id)
    expect(candidates).toContain(local.id)
    expect(candidates).not.toContain(elsewhere.id)
  })

  it('refuses a Person picker field naming a Person in another workspace', async () => {
    const records = service()
    await ensureTestContractingEntity(database.db)
    const d = await team('people-cross-field')
    const other = await team('people-cross-field-other')
    await addMembership(database.db, other.workspace.id, d.editor.actor.account.id, 'owner')
    const elsewhere = okValue(await records.create(other.editor, other.workspace.slug, personInput('cross-field')))
    const local = okValue(await records.create(d.editor, d.workspace.slug, personInput('cross-field-local')))
    const vendor = (reviewer: string): CreateRecordInput => ({
      type: 'vendor',
      title: 'Reviewed vendor',
      slug: `v-${randomUUID()}`,
      status: 'active',
      ownerId: local.id,
      body: '',
      fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01', reviewer },
      classification: 'internal',
    })

    expect(await records.create(d.editor, d.workspace.slug, vendor(elsewhere.id))).toMatchObject({
      kind: 'refused',
      refusal: 'invalid_fields',
      issues: [{ path: 'fields.reviewer', message: 'Choose a current Person in this workspace' }],
    })
    expect(okValue(await records.create(d.editor, d.workspace.slug, vendor(local.id))).fields.reviewer).toBe(local.id)
  })

  it('needs the fixed classification named on create: it is not filled in', async () => {
    const d = await team('people-unclassified')
    const { classification: _left, ...unclassified } = personInput('unclassified')

    expect(refusalOf(await service().create(d.editor, d.workspace.slug, unclassified))).toBe('classification_required')
  })
})

describe('work email', () => {
  it('belongs to one Person, whatever its case, on create and on update', async () => {
    const records = service()
    const d = await team('people-email')
    const email = uniqueEmail('people-email-taken')
    const first = okValue(await records.create(d.editor, d.workspace.slug, personInput('email-first', { email })))
    const second = okValue(await records.create(d.editor, d.workspace.slug, personInput('email-second')))

    expect(refusalOf(await records.create(d.editor, d.workspace.slug, personInput('email-again', { email: email.toUpperCase() })))).toBe('email_taken')
    expect(refusalOf(await records.update(d.editor, d.workspace.slug, second.id, { expectedRevision: 1, changes: { fields: { email } } }))).toBe(
      'email_taken',
    )
    // Saving a Person with their own address is not a clash.
    okValue(await records.update(d.editor, d.workspace.slug, first.id, { expectedRevision: 1, changes: { fields: { email, title: 'Lead' } } }))
  })

  it('may be the same in two workspaces, and is still refused twice in one', async () => {
    const records = service()
    const first = await team('people-email-one')
    const second = await team('people-email-two')
    const email = uniqueEmail('people-email-shared')

    okValue(await records.create(first.editor, first.workspace.slug, personInput('email-shared-one', { email })))
    okValue(await records.create(second.editor, second.workspace.slug, personInput('email-shared-two', { email: email.toUpperCase() })))
    expect(refusalOf(await records.create(second.editor, second.workspace.slug, personInput('email-shared-again', { email })))).toBe('email_taken')
  })

  it('is guarded by the database too, for writes that skip the service', async () => {
    const d = await team('people-email-key')
    const email = uniqueEmail('people-email-key')
    const first = okValue(await service().create(d.editor, d.workspace.slug, personInput('email-key', { email })))
    const clash = await database.db
      .update(record)
      .set({ fields: { email: email.toUpperCase() } })
      .where(eq(record.id, okValue(await service().create(d.editor, d.workspace.slug, personInput('email-key-2'))).id))
      .then(
        () => null,
        (error: unknown) => error,
      )

    expect(first.fields.email).toBe(email)
    expect(classifyRecordConstraint(clash, 'write')).toBe('email_taken')
  })
})

describe('manager', () => {
  it('must be a current Person in the same workspace', async () => {
    const records = service()
    const d = await team('people-manager')
    const former = okValue(await records.create(d.editor, d.workspace.slug, personInput('manager-former')))
    okValue(await records.archive(d.editor, d.workspace.slug, former.id, { expectedRevision: 1 }))
    const owner = okValue(await records.create(d.editor, d.workspace.slug, personInput('manager-owner')))
    const project = okValue(
      await records.create(d.editor, d.workspace.slug, { type: 'project', title: 'Not a person', slug: `p-${randomUUID()}`, status: 'idea', body: '', fields: {}, ownerId: owner.id }),
    ).id

    expect(refusalOf(await records.create(d.editor, d.workspace.slug, personInput('manager-none', { manager: randomUUID() })))).toBe('manager_invalid')
    expect(refusalOf(await records.create(d.editor, d.workspace.slug, personInput('manager-archived', { manager: former.id })))).toBe('manager_invalid')
    expect(refusalOf(await records.create(d.editor, d.workspace.slug, personInput('manager-project', { manager: project })))).toBe('manager_invalid')

    // A current Person in another workspace is not a manager here (ADR-0031).
    const other = await team('people-manager-other')
    const elsewhere = okValue(await records.create(other.editor, other.workspace.slug, personInput('manager-elsewhere')))
    expect(refusalOf(await records.create(d.editor, d.workspace.slug, personInput('manager-elsewhere-report', { manager: elsewhere.id })))).toBe('manager_invalid')
  })

  it('cannot be the Person, or loop back to them', async () => {
    const records = service()
    const d = await team('people-loop')
    const lead = okValue(await records.create(d.editor, d.workspace.slug, personInput('loop-lead')))
    const dev = okValue(await records.create(d.editor, d.workspace.slug, personInput('loop-dev', { manager: lead.id })))
    const fields = (person: typeof lead, manager: string) => ({ ...person.fields, manager })

    expect(refusalOf(await records.update(d.editor, d.workspace.slug, lead.id, { expectedRevision: 1, changes: { fields: fields(lead, lead.id) } }))).toBe(
      'manager_cycle',
    )
    expect(refusalOf(await records.update(d.editor, d.workspace.slug, lead.id, { expectedRevision: 1, changes: { fields: fields(lead, dev.id) } }))).toBe(
      'manager_cycle',
    )
    expect((await database.db.select().from(record).where(eq(record.id, lead.id)))[0]?.revision).toBe(1)
  })

  it('is not checked again when other fields change', async () => {
    const records = service()
    const d = await team('people-kept')
    const lead = okValue(await records.create(d.editor, d.workspace.slug, personInput('kept-lead')))
    const dev = okValue(await records.create(d.editor, d.workspace.slug, personInput('kept-dev', { manager: lead.id })))
    okValue(await records.archive(d.editor, d.workspace.slug, lead.id, { expectedRevision: 1 }))

    const changed = okValue(await records.update(d.editor, d.workspace.slug, dev.id, { expectedRevision: 1, changes: { fields: { ...dev.fields, team: 'Ops' } } }))
    expect(changed.fields).toMatchObject({ manager: lead.id, team: 'Ops' })
  })

  it('may be archived, and the Persons they manage keep naming them', async () => {
    const records = service()
    const d = await team('people-archive-manager')
    const lead = okValue(await records.create(d.editor, d.workspace.slug, personInput('archive-lead')))
    const dev = okValue(await records.create(d.editor, d.workspace.slug, personInput('archive-dev', { manager: lead.id })))

    okValue(await records.archive(d.editor, d.workspace.slug, lead.id, { expectedRevision: 1 }))
    expect(okValue(await records.get(d.editor, d.workspace.slug, dev.id)).fields.manager).toBe(lead.id)
  })

  it('stops a hard delete while another Person names them', async () => {
    const records = service()
    const d = await team('people-manager-delete')
    const admin = await recordCaller(database.db, 'people-manager-delete-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    const lead = okValue(await records.create(d.editor, d.workspace.slug, personInput('delete-lead')))
    okValue(await records.create(d.editor, d.workspace.slug, personInput('delete-dev', { manager: lead.id })))
    okValue(await records.archive(d.editor, d.workspace.slug, lead.id, { expectedRevision: 1 }))

    expect(await records.hardDelete(admin, lead.id, { expectedRevision: 2 })).toMatchObject({ kind: 'refused', refusal: 'manager_in_use' })
    expect((await database.db.select().from(record).where(eq(record.id, lead.id))).length).toBe(1)
  })
})

describe('a Person page', () => {
  it('lists what the Person owns, and whether an account matches, for a Person in any workspace the viewer reaches', async () => {
    const records = service()
    const home = await team('people-page-home')
    const d = await team('people-page')
    // A member of two workspaces finds a Person in the second, not only the first.
    await addMembership(database.db, d.workspace.id, home.editor.actor.account.id, 'viewer')

    // The editor's own address, so a platform account matches.
    const person = okValue(await records.create(d.editor, d.workspace.slug, personInput('page', { email: d.editor.actor.account.email })))
    const nobody = okValue(await records.create(d.editor, d.workspace.slug, personInput('page-no-account')))
    const owned = okValue(await records.create(d.editor, d.workspace.slug, projectInput('Owned project', person.id)))
    const archived = okValue(await records.create(d.editor, d.workspace.slug, projectInput('Archived project', person.id)))
    okValue(await records.archive(d.editor, d.workspace.slug, archived.id, { expectedRevision: 1 }))

    const page = okValue(await records.getPerson(home.editor, person.id))

    expect(page.person.id).toBe(person.id)
    expect(page.owned).toEqual([
      {
        id: owned.id,
        workspace: { id: d.workspace.id, slug: d.workspace.slug, name: d.workspace.name },
        type: 'project',
        title: 'Owned project',
        status: 'active',
        reviewBy: owned.reviewBy,
      },
    ])
    expect(page.ownedTruncated).toBe(false)
    expect(page.hasAccount).toBe(true)
    expect(okValue(await records.getPerson(home.editor, nobody.id)).hasAccount).toBe(false)
  })

  it('says an account uses the work email only when that account is a member of the Person\'s workspace (ADR-0031)', async () => {
    const records = service()
    const d = await team('people-page-probe')
    // An account Lumen has, which is not a member of this workspace.
    const stranger = await recordCaller(database.db, 'people-page-probe-stranger')
    const probe = okValue(await records.create(d.editor, d.workspace.slug, personInput('probe', { email: stranger.actor.account.email })))

    expect(okValue(await records.getPerson(d.editor, probe.id)).hasAccount).toBe(false)

    // Once they join the workspace, the page says so.
    await addMembership(database.db, d.workspace.id, stranger.actor.account.id, 'viewer')
    expect(okValue(await records.getPerson(d.editor, probe.id)).hasAccount).toBe(true)
  })

  it('lists at most the cap, and says the list is cut short', async () => {
    const records = service()
    const d = await team('people-cap')
    const person = okValue(await records.create(d.editor, d.workspace.slug, personInput('cap')))
    // Written straight to the table: the cap is what is under test, not the create path.
    await database.db.insert(record).values(
      Array.from({ length: OWNED_RECORDS_MAX + 1 }, (_, index) => ({
        id: randomUUID(),
        workspaceId: d.workspace.id,
        type: 'project',
        title: `Owned ${index}`,
        slug: `owned-${randomUUID()}`,
        status: 'active',
        ownerId: person.id,
        body: '',
        fields: {},
        revision: 1,
      })),
    )

    const page = okValue(await records.getPerson(d.editor, person.id))
    expect(page.owned).toHaveLength(OWNED_RECORDS_MAX)
    expect(page.ownedTruncated).toBe(true)
  })

  it("is not_found for anyone outside the Person's workspace, and for a record that is not a Person", async () => {
    const records = service()
    const d = await team('people-page-refused')
    const person = okValue(await records.create(d.editor, d.workspace.slug, personInput('page-refused')))
    const elsewhere = await createTestWorkspace(database.db, 'people-page-outside')
    const outsider = await recordCaller(database.db, 'people-page-outsider')
    await addMembership(database.db, elsewhere.id, outsider.actor.account.id, 'owner')
    const project = okValue(await records.create(d.editor, d.workspace.slug, { ...projectInput('Not a person', person.id), status: 'idea' }))

    expect(refusalOf(await records.getPerson(outsider, person.id))).toBe('not_found')
    expect(refusalOf(await records.getPerson(d.editor, project.id))).toBe('not_found')
    expect(refusalOf(await records.getPerson(d.editor, randomUUID()))).toBe('not_found')
  })
})
