import { randomInt, randomUUID } from 'node:crypto'

import type { Database } from '../db/connection.ts'
import { postgresSearchIndex } from '../search/postgresSearchIndex.ts'
import { createRecordService } from '../services/records.ts'
import type { CreateRecordInput, RecordService, RecordView } from '../services/records.ts'
import { createSearchService } from '../services/search.ts'
import type { SearchService } from '../services/search.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { uniqueEmail } from './auth.ts'
import { silentLogger } from './logger.ts'
import { ensureTestContractingEntity, okValue, recordCaller, TEST_CONTRACTING_ENTITY } from './records.ts'
import type { AccountRecordCaller } from './records.ts'
import { addMembership, createTestWorkspace } from './workspaces.ts'
import type { TestWorkspace } from './workspaces.ts'
import { FIXTURE_RECORD_TYPES } from './fixtureInstance/instance.ts'

/**
 * Records and callers for search tests, with the production types (VEL-538).
 *
 * The test database is shared, and search spans every workspace a caller
 * reaches. So each test searches for words it made up (`uniqueWord`), which
 * no other test's records hold.
 */

/** A made-up word of lower-case letters only, so the english parser reads it as one plain word. */
export function uniqueWord(): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz'

  return `zq${Array.from({ length: 10 }, () => letters[randomInt(letters.length)]).join('')}`
}

export function searchRecords(db: Database): RecordService {
  return createRecordService({ db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

export function searchService(db: Database): SearchService {
  return createSearchService({ db, registry: FIXTURE_RECORD_TYPES, index: postgresSearchIndex(db), records: searchRecords(db) })
}

/**
 * `person` is editor in `home` and viewer in `second`. `secondEditor` is an
 * editor in `second` only. `elsewhere` is a workspace `person` cannot reach.
 * Each workspace has an owner who writes its records, and a Person of its
 * own to own them, since an owner must be in the record's workspace
 * (ADR-0031). `owner` is the Person in `home`; `ownerIn` gives each
 * workspace's. All three have the same name.
 */
export interface SearchWorld {
  readonly home: TestWorkspace
  readonly second: TestWorkspace
  readonly elsewhere: TestWorkspace
  readonly person: AccountRecordCaller
  readonly secondEditor: AccountRecordCaller
  readonly homeOwner: AccountRecordCaller
  readonly secondOwner: AccountRecordCaller
  readonly elsewhereOwner: AccountRecordCaller
  /** The Person in `home` who owns its records. */
  readonly owner: RecordView
  /** The Person in each workspace who owns its records, by workspace id. */
  readonly ownerPersons: ReadonlyMap<string, RecordView>
}

/** The Person who owns the world's records in `workspace`. Throws for a workspace outside the world. */
export function ownerIn(w: SearchWorld, workspace: TestWorkspace): RecordView {
  const found = w.ownerPersons.get(workspace.id)

  if (found === undefined) {
    throw new Error(`ownerIn: ${workspace.slug} is not one of the search world's workspaces`)
  }

  return found
}

async function member(db: Database, workspace: TestWorkspace, label: string, role: WorkspaceRole): Promise<AccountRecordCaller> {
  const caller = await recordCaller(db, label)
  await addMembership(db, workspace.id, caller.actor.account.id, role)

  return caller
}

export async function searchWorld(db: Database, label: string): Promise<SearchWorld> {
  // `vendorInput` names it.
  await ensureTestContractingEntity(db)
  const home = await createTestWorkspace(db, `${label}-home`)
  const second = await createTestWorkspace(db, `${label}-second`)
  const elsewhere = await createTestWorkspace(db, `${label}-elsewhere`)
  const homeOwner = await member(db, home, `${label}-home-owner`, 'owner')
  const secondOwner = await member(db, second, `${label}-second-owner`, 'owner')
  const elsewhereOwner = await member(db, elsewhere, `${label}-elsewhere-owner`, 'owner')
  const person = await member(db, home, `${label}-person`, 'editor')
  await addMembership(db, second.id, person.actor.account.id, 'viewer')
  const secondEditor = await member(db, second, `${label}-second-editor`, 'editor')

  const personIn = async (caller: AccountRecordCaller, workspace: TestWorkspace): Promise<RecordView> =>
    okValue(
      await searchRecords(db).create(caller, workspace.slug, {
        type: 'person',
        title: `Robin Owner ${label}`,
        slug: `person-${randomUUID()}`,
        status: 'active',
        body: '',
        fields: { email: uniqueEmail(`${label}-owner-person`) },
        classification: 'personal_information',
      }),
    )
  const owner = await personIn(homeOwner, home)
  const ownerPersons = new Map([
    [home.id, owner],
    [second.id, await personIn(secondOwner, second)],
    [elsewhere.id, await personIn(elsewhereOwner, elsewhere)],
  ])

  return { home, second, elsewhere, person, secondEditor, homeOwner, secondOwner, elsewhereOwner, owner, ownerPersons }
}

export function vendorInput(w: SearchWorld, title: string, overrides: Partial<CreateRecordInput> = {}): CreateRecordInput {
  return {
    type: 'vendor',
    title,
    status: 'active',
    ownerId: w.owner.id,
    body: '',
    fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01' },
    classification: 'internal',
    ...overrides,
  }
}

export function systemInput(w: SearchWorld, title: string, overrides: Partial<CreateRecordInput> = {}): CreateRecordInput {
  return { type: 'system', title, status: 'live', ownerId: w.owner.id, body: '', fields: {}, classification: 'internal', ...overrides }
}

export function pageInput(w: SearchWorld, title: string, overrides: Partial<CreateRecordInput> = {}): CreateRecordInput {
  return { type: 'page', title, status: 'published', ownerId: w.owner.id, body: `# ${title}`, fields: {}, classification: 'internal', ...overrides }
}

export async function createIn(db: Database, caller: AccountRecordCaller, workspace: TestWorkspace, input: CreateRecordInput): Promise<RecordView> {
  return okValue(await searchRecords(db).create(caller, workspace.slug, input))
}
