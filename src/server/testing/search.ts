import { randomInt, randomUUID } from 'node:crypto'

import type { Database } from '../db/connection.ts'
import { RECORD_TYPES } from '../records/registry.ts'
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
import { addMembership, createTestWorkspace, ensureDirectoryWorkspace } from './workspaces.ts'
import type { TestWorkspace } from './workspaces.ts'

/**
 * Records and callers for search tests, with the production types (VEL-538).
 *
 * The test database is shared, and search spans every workspace a caller
 * reaches, the person directory included. So each test searches for words it
 * made up (`uniqueWord`), which no other test's records hold.
 */

/** A made-up word of lower-case letters only, so the english parser reads it as one plain word. */
export function uniqueWord(): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz'

  return `zq${Array.from({ length: 10 }, () => letters[randomInt(letters.length)]).join('')}`
}

export function searchRecords(db: Database): RecordService {
  return createRecordService({ db, registry: RECORD_TYPES, logger: silentLogger, now: () => new Date() })
}

export function searchService(db: Database): SearchService {
  return createSearchService({ db, registry: RECORD_TYPES, index: postgresSearchIndex(db), records: searchRecords(db) })
}

/**
 * `person` is editor in `home` and viewer in `second`. `secondEditor` is an
 * editor in `second` only. `elsewhere` is a workspace `person` cannot reach.
 * Each workspace has an owner who writes its records. Every record is owned
 * by `owner`, a Person in the person directory, which `person` is not in.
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
  readonly owner: RecordView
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

  const directory = await ensureDirectoryWorkspace(db)
  const directoryOwner = await member(db, directory, `${label}-directory-owner`, 'owner')
  const owner = okValue(
    await searchRecords(db).create(directoryOwner, directory.slug, {
      type: 'person',
      title: `Robin Owner ${label}`,
      slug: `person-${randomUUID()}`,
      status: 'active',
      body: '',
      fields: { email: uniqueEmail(`${label}-owner-person`) },
      classification: 'personal_information',
    }),
  )

  return { home, second, elsewhere, person, secondEditor, homeOwner, secondOwner, elsewhereOwner, owner }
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
