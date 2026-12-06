import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { kelpieConnection } from '../db/schema/index.ts'
import { createKelpieClient } from '../kelpie/kelpieClient.ts'
import { RECORD_TYPES } from '../records/registry.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FAKE_KELPIE_WORKSPACE, fakeKelpie, testKelpieMemberService, testKelpieService } from '../testing/kelpie.ts'
import type { FakeKelpie, FakeKelpieOptions } from '../testing/kelpie.ts'
import { silentLogger } from '../testing/logger.ts'
import { okValue, recordCaller } from '../testing/records.ts'
import type { AccountRecordCaller } from '../testing/records.ts'
import { addMembership, createTestWorkspace, ensureDirectoryWorkspace } from '../testing/workspaces.ts'
import type { TestWorkspace } from '../testing/workspaces.ts'
import { KELPIE_MEMBERS_CACHE_TTL_MS } from './kelpieMembers.ts'
import type { KelpieMemberService, PersonKelpieMatch, UnmatchedMembersView } from './kelpieMembers.ts'
import { createRecordService } from './records.ts'

/** Persons matched to Kelpie members (VEL-561), through the service, against real Postgres and a fake Kelpie. */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const KEY = 'kp_live_example_key_1234'
const ADDRESS = 'https://au.kelpiecrm.com'

interface Setup {
  /** A workspace connected to the fake Kelpie. */
  readonly workspace: TestWorkspace
  /** An owner of `workspace`, and a member of the person directory. */
  readonly owner: AccountRecordCaller
  readonly directory: TestWorkspace
  readonly directoryOwner: AccountRecordCaller
}

async function member(workspaceId: string, label: string, role: 'owner' | 'editor' | 'viewer'): Promise<AccountRecordCaller> {
  const caller = await recordCaller(database.db, label)
  await addMembership(database.db, workspaceId, caller.actor.account.id, role)
  return caller
}

/** A workspace connected to Kelpie, its owner (also a viewer of the directory), and an owner of the directory. */
async function setup(label: string): Promise<Setup> {
  const workspace = await createTestWorkspace(database.db, label)
  const owner = await member(workspace.id, `${label}-owner`, 'owner')
  const directory = await ensureDirectoryWorkspace(database.db)
  const directoryOwner = await member(directory.id, `${label}-directory-owner`, 'owner')
  await addMembership(database.db, directory.id, owner.actor.account.id, 'viewer')

  okValue(await testKelpieService(database.db, createKelpieClient({ fetch: fakeKelpie().fetch, timeoutMs: 1_000 })).connect(owner, workspace.slug, { baseUrl: ADDRESS, apiKey: KEY }))

  return { workspace, owner, directory, directoryOwner }
}

interface Person {
  readonly id: string
  readonly name: string
  readonly email: string
}

async function createPerson(setup: Setup, label: string, options: { readonly status?: string; readonly email?: string } = {}): Promise<Person> {
  const records = createRecordService({ db: database.db, registry: RECORD_TYPES, logger: silentLogger, now: () => new Date() })
  const email = options.email ?? uniqueEmail(label)
  const name = `Person ${label} ${randomUUID().slice(0, 8)}`
  const created = okValue(
    await records.create(setup.directoryOwner, setup.directory.slug, {
      type: 'person',
      title: name,
      slug: `person-${randomUUID()}`,
      status: options.status ?? 'active',
      body: '',
      classification: 'personal_information',
      fields: { email },
    }),
  )

  return { id: created.id, name, email }
}

function serviceWith(options: FakeKelpieOptions, now: () => number = () => Date.now()): { readonly service: KelpieMemberService; readonly fake: FakeKelpie } {
  const fake = fakeKelpie(options)

  return { service: testKelpieMemberService(database.db, RECORD_TYPES, createKelpieClient({ fetch: fake.fetch, timeoutMs: 1_000 }), now), fake }
}

function memberCalls(fake: FakeKelpie): number {
  return fake.calls.filter((call) => new URL(call.url).pathname.endsWith('/members')).length
}

function entryFor(matches: readonly PersonKelpieMatch[], slug: string): PersonKelpieMatch | undefined {
  return matches.find((entry) => entry.workspace.slug === slug)
}

function readView(view: UnmatchedMembersView): Extract<UnmatchedMembersView, { kind: 'read' }> {
  if (view.kind !== 'read') {
    throw new Error(`Expected the members to be read, got ${JSON.stringify(view)}`)
  }

  return view
}

describe("a Person's Kelpie matches", () => {
  it('matches the member with the same work email, and names the workspaces and the member', async () => {
    const s = await setup('kelpie-match')
    const alex = await createPerson(s, 'kelpie-match-alex')
    const { service } = serviceWith({ members: [{ id: 'mem_1', name: 'Alex in Kelpie', email: alex.email, role: 'admin' }] })

    const matches = okValue(await service.matchesForPerson(s.owner, alex.id))

    expect(entryFor(matches, s.workspace.slug)).toEqual({
      workspace: { slug: s.workspace.slug, name: s.workspace.name },
      kelpieWorkspaceName: FAKE_KELPIE_WORKSPACE.name,
      match: { kind: 'matched', member: { name: 'Alex in Kelpie', role: 'admin' } },
    })
  })

  it('ignores case and spaces in the member’s email', async () => {
    const s = await setup('kelpie-match-case')
    const alex = await createPerson(s, 'kelpie-match-case-alex')
    const { service } = serviceWith({ members: [{ id: 'mem_1', name: 'Alex', email: `  ${alex.email.toUpperCase()} `, role: 'member' }] })

    expect(entryFor(okValue(await service.matchesForPerson(s.owner, alex.id)), s.workspace.slug)?.match).toEqual({ kind: 'matched', member: { name: 'Alex', role: 'member' } })
  })

  it('answers no_match when no member has the email', async () => {
    const s = await setup('kelpie-no-match')
    const alex = await createPerson(s, 'kelpie-no-match-alex')
    const { service } = serviceWith({ members: [{ id: 'mem_1', name: 'Someone', email: 'someone-else@example.com', role: 'member' }] })

    expect(entryFor(okValue(await service.matchesForPerson(s.owner, alex.id)), s.workspace.slug)?.match).toEqual({ kind: 'no_match' })
  })

  it('answers ambiguous when two members share the email', async () => {
    const s = await setup('kelpie-ambiguous')
    const alex = await createPerson(s, 'kelpie-ambiguous-alex')
    const { service } = serviceWith({
      members: [
        { id: 'mem_1', name: 'Alex one', email: alex.email, role: 'member' },
        { id: 'mem_2', name: 'Alex two', email: alex.email, role: 'member' },
      ],
    })

    expect(entryFor(okValue(await service.matchesForPerson(s.owner, alex.id)), s.workspace.slug)?.match).toEqual({ kind: 'ambiguous' })
  })

  it('leaves out connections in workspaces the caller does not reach', async () => {
    const s = await setup('kelpie-hidden')
    const alex = await createPerson(s, 'kelpie-hidden-alex')
    const outsider = await member(s.directory.id, 'kelpie-hidden-outsider', 'viewer')
    const { service, fake } = serviceWith({ members: [{ id: 'mem_1', name: 'Alex', email: alex.email, role: 'member' }] })

    expect(entryFor(okValue(await service.matchesForPerson(outsider, alex.id)), s.workspace.slug)).toBeUndefined()
    expect(fake.calls.filter((call) => call.url.includes(FAKE_KELPIE_WORKSPACE.id))).toEqual([])
  })

  it('refuses as not_found for a caller outside the person directory, and for an id that is not a Person', async () => {
    const s = await setup('kelpie-not-found')
    const alex = await createPerson(s, 'kelpie-not-found-alex')
    const stranger = await recordCaller(database.db, 'kelpie-not-found-stranger')
    const { service } = serviceWith({})

    expect(await service.matchesForPerson(stranger, alex.id)).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await service.matchesForPerson(s.owner, randomUUID())).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(await service.matchesForPerson(s.owner, 'not\u0000an id')).toEqual({ kind: 'refused', refusal: 'not_found' })
  })

  it('shows a connection Kelpie refuses as unavailable with the reason, without failing the read', async () => {
    const s = await setup('kelpie-unavailable')
    const alex = await createPerson(s, 'kelpie-unavailable-alex')
    const { service } = serviceWith({ membersStatus: 403 })

    expect(entryFor(okValue(await service.matchesForPerson(s.owner, alex.id)), s.workspace.slug)?.match).toMatchObject({ kind: 'unavailable', reason: 'missing_scope' })
  })

  it('shows a connection that has not been checked, or has no key, as unavailable without calling Kelpie', async () => {
    const s = await setup('kelpie-not-checked')
    const alex = await createPerson(s, 'kelpie-not-checked-alex')
    const { service, fake } = serviceWith({})

    await database.db.update(kelpieConnection).set({ kelpieWorkspaceId: null, kelpieWorkspaceName: null }).where(eq(kelpieConnection.workspaceId, s.workspace.id))
    expect(entryFor(okValue(await service.matchesForPerson(s.owner, alex.id)), s.workspace.slug)?.match).toMatchObject({ kind: 'unavailable', reason: 'not_checked' })

    okValue(await testKelpieService(database.db).disconnect(s.owner, s.workspace.slug))
    expect(entryFor(okValue(await service.matchesForPerson(s.owner, alex.id)), s.workspace.slug)?.match).toMatchObject({ kind: 'unavailable', reason: 'not_connected' })
    expect(memberCalls(fake)).toBe(0)
  })

  it('holds a members list for one minute, then reads Kelpie again', async () => {
    const s = await setup('kelpie-cache')
    const alex = await createPerson(s, 'kelpie-cache-alex')
    let now = 1_000_000
    const { service, fake } = serviceWith({ members: [{ id: 'mem_1', name: 'Alex', email: alex.email, role: 'member' }] }, () => now)

    await service.matchesForPerson(s.owner, alex.id)
    await service.matchesForPerson(s.owner, alex.id)
    expect(memberCalls(fake)).toBe(1)

    now += KELPIE_MEMBERS_CACHE_TTL_MS
    await service.matchesForPerson(s.owner, alex.id)
    expect(memberCalls(fake)).toBe(2)
  })

  it('does not hold a failed read', async () => {
    const s = await setup('kelpie-cache-failure')
    const alex = await createPerson(s, 'kelpie-cache-failure-alex')
    const { service, fake } = serviceWith({ membersStatus: 503 })

    await service.matchesForPerson(s.owner, alex.id)
    await service.matchesForPerson(s.owner, alex.id)
    expect(memberCalls(fake)).toBe(2)
  })
})

describe('the unmatched list for a workspace owner', () => {
  it('lists current Persons with no match by id and name only, members with no match, and ambiguous emails', async () => {
    const s = await setup('kelpie-unmatched')
    const matched = await createPerson(s, 'kelpie-unmatched-matched')
    const lonely = await createPerson(s, 'kelpie-unmatched-lonely')
    const twin = await createPerson(s, 'kelpie-unmatched-twin')
    const left = await createPerson(s, 'kelpie-unmatched-left', { status: 'left' })
    const { service } = serviceWith({
      members: [
        { id: 'mem_1', name: 'Matched', email: matched.email, role: 'member' },
        { id: 'mem_2', name: 'Stranger', email: 'stranger@example.com', role: 'member' },
        { id: 'mem_3', name: 'Twin one', email: twin.email, role: 'member' },
        { id: 'mem_4', name: 'Twin two', email: twin.email.toUpperCase(), role: 'admin' },
        { id: 'mem_5', name: 'Left in Kelpie', email: left.email, role: 'member' },
      ],
    })

    const view = readView(okValue(await service.unmatched(s.owner, s.workspace.slug)))
    const peopleIds = view.people.map((person) => person.id)

    expect(view.kelpieWorkspaceName).toBe(FAKE_KELPIE_WORKSPACE.name)
    expect(view.people).toContainEqual({ id: lonely.id, name: lonely.name })
    expect(view.people).toContainEqual({ id: twin.id, name: twin.name })
    expect(peopleIds).not.toContain(matched.id)
    // A Person who has left is not a current Person, so their Kelpie user shows as unmatched.
    expect(peopleIds).not.toContain(left.id)
    expect(view.members).toEqual([
      { name: 'Stranger', email: 'stranger@example.com', role: 'member' },
      { name: 'Left in Kelpie', email: left.email, role: 'member' },
    ])
    expect(view.ambiguous).toEqual([
      {
        email: twin.email,
        members: [
          { name: 'Twin one', email: twin.email, role: 'member' },
          { name: 'Twin two', email: twin.email.toUpperCase(), role: 'admin' },
        ],
      },
    ])
    for (const person of view.people) {
      expect(Object.keys(person).sort()).toEqual(['id', 'name'])
    }
    expect(JSON.stringify(view.people)).not.toContain(lonely.email)
  })

  it('lists Persons for an owner who is not a member of the person directory', async () => {
    const s = await setup('kelpie-unmatched-outside')
    const lonely = await createPerson(s, 'kelpie-unmatched-outside-lonely')
    const outsideOwner = await member(s.workspace.id, 'kelpie-unmatched-outside-owner', 'owner')
    const { service } = serviceWith({ members: [] })

    expect(readView(okValue(await service.unmatched(outsideOwner, s.workspace.slug))).people).toContainEqual({ id: lonely.id, name: lonely.name })
  })

  it('refuses an editor or viewer as forbidden, and anyone outside the workspace as not_found', async () => {
    const s = await setup('kelpie-unmatched-roles')
    const editor = await member(s.workspace.id, 'kelpie-unmatched-roles-editor', 'editor')
    const viewer = await member(s.workspace.id, 'kelpie-unmatched-roles-viewer', 'viewer')
    const stranger = await recordCaller(database.db, 'kelpie-unmatched-roles-stranger')
    const { service, fake } = serviceWith({})

    expect(await service.unmatched(editor, s.workspace.slug)).toEqual({ kind: 'refused', refusal: 'forbidden' })
    expect(await service.unmatched(viewer, s.workspace.slug)).toEqual({ kind: 'refused', refusal: 'forbidden' })
    expect(await service.unmatched(stranger, s.workspace.slug)).toEqual({ kind: 'refused', refusal: 'not_found' })
    expect(memberCalls(fake)).toBe(0)
  })

  it('answers not_connected for a workspace with no connection, or one whose key was removed', async () => {
    const workspace = await createTestWorkspace(database.db, 'kelpie-unmatched-none')
    const owner = await member(workspace.id, 'kelpie-unmatched-none-owner', 'owner')
    const { service } = serviceWith({})

    expect(okValue(await service.unmatched(owner, workspace.slug))).toEqual({ kind: 'not_connected' })

    const s = await setup('kelpie-unmatched-removed')
    okValue(await testKelpieService(database.db).disconnect(s.owner, s.workspace.slug))
    expect(okValue(await service.unmatched(s.owner, s.workspace.slug))).toEqual({ kind: 'not_connected' })
  })

  it('answers unavailable with the reason when Kelpie cannot be read, including more than one page of members', async () => {
    const s = await setup('kelpie-unmatched-unavailable')

    expect(okValue(await serviceWith({ membersStatus: 401 }).service.unmatched(s.owner, s.workspace.slug))).toMatchObject({ kind: 'unavailable', reason: 'key_refused' })
    expect(okValue(await serviceWith({ membersNextCursor: 'page-2' }).service.unmatched(s.owner, s.workspace.slug))).toMatchObject({ kind: 'unavailable', reason: 'too_many_members' })
  })
})
