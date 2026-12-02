import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { classifyRecordConstraint } from '../db/recordConstraints.ts'
import { record } from '../db/schema/index.ts'
import { RECORD_TYPES } from '../records/registry.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { okValue, recordCaller } from '../testing/records.ts'
import { OWNED_RECORDS_MAX } from './records.ts'
import { addMembership, createTestWorkspace, ensureDirectoryWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService } from './records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'

/** The Person rules (plan §3, §5.3), through the service, with the production types. */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function service(): RecordService {
  return createRecordService({ db: database.db, registry: RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

interface Directory {
  readonly directory: TestWorkspace
  /** An owner of the person directory. */
  readonly editor: AccountRecordCaller
}

async function directory(label: string): Promise<Directory> {
  const directory = await ensureDirectoryWorkspace(database.db)
  const editor = await recordCaller(database.db, `${label}-directory-editor`)
  // An owner, because a workspace's first member must be one. Owners may write, like editors.
  await addMembership(database.db, directory.id, editor.actor.account.id, 'owner')
  return { directory, editor }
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
  it('refuses a Person in any workspace but the person directory', async () => {
    const records = service()
    const elsewhere = await createTestWorkspace(database.db, 'people-elsewhere')
    const editor = await recordCaller(database.db, 'people-elsewhere-editor')
    await addMembership(database.db, elsewhere.id, editor.actor.account.id, 'owner')

    expect(refusalOf(await records.create(editor, elsewhere.slug, personInput('elsewhere')))).toBe('person_outside_company')
  })

  it('refuses a classification other than personal information', async () => {
    const d = await directory('people-classified')

    expect(refusalOf(await service().create(d.editor, d.directory.slug, { ...personInput('classified'), classification: 'internal' }))).toBe(
      'classification_fixed',
    )
  })

  it('refuses an owner that is a Person outside the person directory, written there by hand', async () => {
    const records = service()
    const d = await directory('people-stray')
    const elsewhere = await createTestWorkspace(database.db, 'people-stray-ws')
    const stray = randomUUID()
    await database.db.insert(record).values({
      id: stray,
      workspaceId: elsewhere.id,
      type: 'person',
      title: 'Stray',
      slug: 'stray',
      status: 'active',
      body: '',
      fields: { email: uniqueEmail('stray') },
      classification: 'personal_information',
      revision: 1,
    })
    const project = { type: 'project', title: 'Owned', status: 'active', body: '', fields: {}, ownerId: stray } as const

    expect(refusalOf(await records.create(d.editor, d.directory.slug, project))).toBe('invalid_owner')
    expect((await records.listOwnerCandidates(d.editor)).map((candidate) => candidate.id)).not.toContain(stray)

    // It can still be archived where it is, so a platform admin can remove it.
    const strayOwner = await recordCaller(database.db, 'people-stray-owner')
    await addMembership(database.db, elsewhere.id, strayOwner.actor.account.id, 'owner')
    expect(okValue(await records.archive(strayOwner, elsewhere.slug, stray, { expectedRevision: 1 })).archivedAt).not.toBeNull()
  })

  it('needs the fixed classification named on create: it is not filled in', async () => {
    const d = await directory('people-unclassified')
    const { classification: _left, ...unclassified } = personInput('unclassified')

    expect(refusalOf(await service().create(d.editor, d.directory.slug, unclassified))).toBe('classification_required')
  })
})

describe('work email', () => {
  it('belongs to one Person, whatever its case, on create and on update', async () => {
    const records = service()
    const d = await directory('people-email')
    const email = uniqueEmail('people-email-taken')
    const first = okValue(await records.create(d.editor, d.directory.slug, personInput('email-first', { email })))
    const second = okValue(await records.create(d.editor, d.directory.slug, personInput('email-second')))

    expect(refusalOf(await records.create(d.editor, d.directory.slug, personInput('email-again', { email: email.toUpperCase() })))).toBe('email_taken')
    expect(refusalOf(await records.update(d.editor, d.directory.slug, second.id, { expectedRevision: 1, changes: { fields: { email } } }))).toBe(
      'email_taken',
    )
    // Saving a Person with their own address is not a clash.
    okValue(await records.update(d.editor, d.directory.slug, first.id, { expectedRevision: 1, changes: { fields: { email, title: 'Lead' } } }))
  })

  it('is guarded by the database too, for writes that skip the service', async () => {
    const d = await directory('people-email-key')
    const email = uniqueEmail('people-email-key')
    const first = okValue(await service().create(d.editor, d.directory.slug, personInput('email-key', { email })))
    const clash = await database.db
      .update(record)
      .set({ fields: { email: email.toUpperCase() } })
      .where(eq(record.id, okValue(await service().create(d.editor, d.directory.slug, personInput('email-key-2'))).id))
      .then(
        () => null,
        (error: unknown) => error,
      )

    expect(first.fields.email).toBe(email)
    expect(classifyRecordConstraint(clash, 'write')).toBe('email_taken')
  })
})

describe('manager', () => {
  it('must be a current Person in the person directory', async () => {
    const records = service()
    const d = await directory('people-manager')
    const former = okValue(await records.create(d.editor, d.directory.slug, personInput('manager-former')))
    okValue(await records.archive(d.editor, d.directory.slug, former.id, { expectedRevision: 1 }))
    const owner = okValue(await records.create(d.editor, d.directory.slug, personInput('manager-owner')))
    const project = okValue(
      await records.create(d.editor, d.directory.slug, { type: 'project', title: 'Not a person', slug: `p-${randomUUID()}`, status: 'idea', body: '', fields: {}, ownerId: owner.id }),
    ).id

    expect(refusalOf(await records.create(d.editor, d.directory.slug, personInput('manager-none', { manager: randomUUID() })))).toBe('manager_invalid')
    expect(refusalOf(await records.create(d.editor, d.directory.slug, personInput('manager-archived', { manager: former.id })))).toBe('manager_invalid')
    expect(refusalOf(await records.create(d.editor, d.directory.slug, personInput('manager-project', { manager: project })))).toBe('manager_invalid')
  })

  it('cannot be the Person, or loop back to them', async () => {
    const records = service()
    const d = await directory('people-loop')
    const lead = okValue(await records.create(d.editor, d.directory.slug, personInput('loop-lead')))
    const dev = okValue(await records.create(d.editor, d.directory.slug, personInput('loop-dev', { manager: lead.id })))
    const fields = (person: typeof lead, manager: string) => ({ ...person.fields, manager })

    expect(refusalOf(await records.update(d.editor, d.directory.slug, lead.id, { expectedRevision: 1, changes: { fields: fields(lead, lead.id) } }))).toBe(
      'manager_cycle',
    )
    expect(refusalOf(await records.update(d.editor, d.directory.slug, lead.id, { expectedRevision: 1, changes: { fields: fields(lead, dev.id) } }))).toBe(
      'manager_cycle',
    )
    expect((await database.db.select().from(record).where(eq(record.id, lead.id)))[0]?.revision).toBe(1)
  })

  it('is not checked again when other fields change', async () => {
    const records = service()
    const d = await directory('people-kept')
    const lead = okValue(await records.create(d.editor, d.directory.slug, personInput('kept-lead')))
    const dev = okValue(await records.create(d.editor, d.directory.slug, personInput('kept-dev', { manager: lead.id })))
    okValue(await records.archive(d.editor, d.directory.slug, lead.id, { expectedRevision: 1 }))

    const changed = okValue(await records.update(d.editor, d.directory.slug, dev.id, { expectedRevision: 1, changes: { fields: { ...dev.fields, team: 'Ops' } } }))
    expect(changed.fields).toMatchObject({ manager: lead.id, team: 'Ops' })
  })

  it('may be archived, and the Persons they manage keep naming them', async () => {
    const records = service()
    const d = await directory('people-archive-manager')
    const lead = okValue(await records.create(d.editor, d.directory.slug, personInput('archive-lead')))
    const dev = okValue(await records.create(d.editor, d.directory.slug, personInput('archive-dev', { manager: lead.id })))

    okValue(await records.archive(d.editor, d.directory.slug, lead.id, { expectedRevision: 1 }))
    expect(okValue(await records.get(d.editor, d.directory.slug, dev.id)).fields.manager).toBe(lead.id)
  })

  it('stops a hard delete while another Person names them', async () => {
    const records = service()
    const d = await directory('people-manager-delete')
    const admin = await recordCaller(database.db, 'people-manager-delete-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    const lead = okValue(await records.create(d.editor, d.directory.slug, personInput('delete-lead')))
    okValue(await records.create(d.editor, d.directory.slug, personInput('delete-dev', { manager: lead.id })))
    okValue(await records.archive(d.editor, d.directory.slug, lead.id, { expectedRevision: 1 }))

    expect(await records.hardDelete(admin, lead.id, { expectedRevision: 2 })).toMatchObject({ kind: 'refused', refusal: 'manager_in_use' })
    expect((await database.db.select().from(record).where(eq(record.id, lead.id))).length).toBe(1)
  })
})

describe('a Person page', () => {
  it('lists what the Person owns in the workspaces the viewer reaches, and whether an account matches', async () => {
    const records = service()
    const d = await directory('people-page')
    const seen = await createTestWorkspace(database.db, 'people-page-seen')
    const hidden = await createTestWorkspace(database.db, 'people-page-hidden')
    const hiddenEditor = await recordCaller(database.db, 'people-page-hidden-editor')
    await addMembership(database.db, seen.id, d.editor.actor.account.id, 'owner')
    await addMembership(database.db, hidden.id, hiddenEditor.actor.account.id, 'owner')

    // The editor's own address, so a platform account matches.
    const person = okValue(await records.create(d.editor, d.directory.slug, personInput('page', { email: d.editor.actor.account.email })))
    const nobody = okValue(await records.create(d.editor, d.directory.slug, personInput('page-no-account')))
    const project = (title: string) => ({ type: 'project', title, slug: `p-${randomUUID()}`, status: 'active', body: '', fields: {}, ownerId: person.id }) as const
    const inSeen = okValue(await records.create(d.editor, seen.slug, project('Seen project')))
    okValue(await records.create(hiddenEditor, hidden.slug, project('Hidden project')))
    const archived = okValue(await records.create(d.editor, seen.slug, project('Archived project')))
    okValue(await records.archive(d.editor, seen.slug, archived.id, { expectedRevision: 1 }))

    const page = okValue(await records.getPerson(d.editor, person.id))

    expect(page.person.id).toBe(person.id)
    expect(page.owned).toEqual([
      { id: inSeen.id, workspace: { id: seen.id, slug: seen.slug, name: seen.name }, type: 'project', title: 'Seen project', status: 'active', reviewBy: inSeen.reviewBy },
    ])
    expect(page.ownedTruncated).toBe(false)
    expect(page.hasAccount).toBe(true)
    expect(okValue(await records.getPerson(d.editor, nobody.id)).hasAccount).toBe(false)
  })

  it('lists at most the cap, and says the list is cut short', async () => {
    const records = service()
    const d = await directory('people-cap')
    const person = okValue(await records.create(d.editor, d.directory.slug, personInput('cap')))
    // Written straight to the table: the cap is what is under test, not the create path.
    await database.db.insert(record).values(
      Array.from({ length: OWNED_RECORDS_MAX + 1 }, (_, index) => ({
        id: randomUUID(),
        workspaceId: d.directory.id,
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

  it('is not_found for anyone outside the person directory, and for a record that is not a Person', async () => {
    const records = service()
    const d = await directory('people-page-refused')
    const person = okValue(await records.create(d.editor, d.directory.slug, personInput('page-refused')))
    const elsewhere = await createTestWorkspace(database.db, 'people-page-outside')
    const outsider = await recordCaller(database.db, 'people-page-outsider')
    await addMembership(database.db, elsewhere.id, outsider.actor.account.id, 'owner')
    const project = okValue(
      await records.create(d.editor, d.directory.slug, { type: 'project', title: 'Not a person', slug: `p-${randomUUID()}`, status: 'idea', body: '', fields: {}, ownerId: person.id }),
    )

    expect(refusalOf(await records.getPerson(outsider, person.id))).toBe('not_found')
    expect(refusalOf(await records.getPerson(d.editor, project.id))).toBe('not_found')
    expect(refusalOf(await records.getPerson(d.editor, randomUUID()))).toBe('not_found')
  })
})
