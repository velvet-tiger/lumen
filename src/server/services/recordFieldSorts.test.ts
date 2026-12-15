import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { record } from '../db/schema/index.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { createRecordTeam, okValue, testRecordService } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { decodeRecordCursor, encodeRecordCursor } from './records.ts'
import type { CreateRecordInput, ListRecordsInput } from './records.ts'

/** Sorting a list on a type's date field (ADR-0010), and Person fields on types other than Person. */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const team = (label: string) => createRecordTeam(database.db, label)

function event(title: string, fields: Readonly<Record<string, string>>): CreateRecordInput {
  return { type: 'test_event', title, status: 'planned', body: '', fields }
}

function refusalOf(outcome: { readonly kind: string; readonly refusal?: string }): string | undefined {
  expect(outcome.kind).toBe('refused')
  return outcome.refusal
}

/** Every record id of a list, read `limit` at a time, following each page's cursor, with the cursors it followed. */
async function readAll(t: RecordTeam, input: ListRecordsInput, limit = 2): Promise<{ readonly ids: readonly string[]; readonly cursors: readonly string[] }> {
  const records = testRecordService(database.db)
  const ids: string[] = []
  const cursors: string[] = []
  let cursor: string | null = null

  do {
    const page: { records: readonly { id: string }[]; nextCursor: string | null } = okValue(
      await records.list(t.viewer, t.workspace.slug, { ...input, limit, ...(cursor === null ? {} : { cursor }) }),
    )
    ids.push(...page.records.map((row) => row.id))
    cursor = page.nextCursor

    if (cursor !== null) {
      cursors.push(cursor)
    }
  } while (cursor !== null)

  return { ids, cursors }
}

async function allIds(t: RecordTeam, input: ListRecordsInput): Promise<readonly string[]> {
  return (await readAll(t, input)).ids
}

/** True when a cursor starts its page after a record with no date in the sorted field. */
function afterNoDate(cursor: string): boolean {
  const position = decodeRecordCursor(cursor)

  return position !== null && 'value' in position && position.value === null
}

describe('sorting on a date field', () => {
  it('puts the soonest date first and records with none last, paging with its own cursor', async () => {
    const t = await team('field-sort')
    const records = testRecordService(database.db)
    const make = async (title: string, fields: Readonly<Record<string, string>>) => okValue(await records.create(t.editor, t.workspace.slug, event(title, fields))).id
    const march = await make('March', { startsOn: '2027-03-01' })
    const undatedOne = await make('Undated one', {})
    const januaryOne = await make('January one', { startsOn: '2027-01-01' })
    const januaryTwo = await make('January two', { startsOn: '2027-01-01' })
    const december = await make('December', { startsOn: '2026-12-31' })
    const undatedTwo = await make('Undated two', { endsOn: '2027-05-01' })

    const created = [march, undatedOne, januaryOne, januaryTwo, december, undatedTwo].toSorted()
    const byStart = await readAll(t, { type: 'test_event', sort: 'field:startsOn' })
    const sorted = byStart.ids

    expect(sorted[0]).toBe(december)
    // Ties on the date, and the undated, keep id order, so no record repeats or goes missing.
    expect(sorted.slice(1, 3).toSorted()).toEqual([januaryOne, januaryTwo].toSorted())
    expect(sorted[3]).toBe(march)
    expect(sorted.slice(4).toSorted()).toEqual([undatedOne, undatedTwo].toSorted())

    // Five of the six have no end date, so pages after the first start after a record with none.
    const byEnd = await readAll(t, { type: 'test_event', sort: 'field:endsOn' })
    expect(byEnd.ids[0]).toBe(undatedTwo)
    expect(byEnd.cursors.slice(1).every(afterNoDate)).toBe(true)

    // One a page, so the last page starts after the first undated record.
    const oneAtATime = await readAll(t, { type: 'test_event', sort: 'field:startsOn' }, 1)
    expect(oneAtATime.ids).toEqual(sorted)
    expect(oneAtATime.cursors.filter(afterNoDate)).toHaveLength(1)

    for (const run of [byStart, byEnd, oneAtATime]) {
      expect(new Set(run.ids).size).toBe(run.ids.length)
      expect(run.ids.toSorted()).toEqual(created)
    }
  })

  it('opens a list of one type in that type’s default order when no sort is named, and refuses a cursor from another order', async () => {
    const t = await team('field-sort-default')
    const records = testRecordService(database.db)
    const make = async (title: string, fields: Readonly<Record<string, string>>) => okValue(await records.create(t.editor, t.workspace.slug, event(title, fields))).id
    const later = await make('Later', { startsOn: '2027-06-01' })
    const sooner = await make('Sooner', { startsOn: '2027-02-01' })

    // test_event opens on its start date; with no type, the built-in order is newest first.
    expect(await allIds(t, { type: 'test_event' })).toEqual([sooner, later])
    // The team's Person, made first, lives in the workspace too (ADR-0031).
    expect(await allIds(t, {})).toEqual([sooner, later, t.person.id])

    const firstOfDefault = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_event', limit: 1 }))
    const second = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_event', limit: 1, cursor: firstOfDefault.nextCursor ?? '' }))
    expect(second.records.map((row) => row.id)).toEqual([later])
    expect(
      refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'test_event', sort: 'updated', cursor: firstOfDefault.nextCursor ?? '' })),
    ).toBe('invalid_cursor')

    const firstUpdated = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_event', sort: 'updated', limit: 1 }))
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'test_event', cursor: firstUpdated.nextCursor ?? '' }))).toBe('invalid_cursor')
  })

  it('refuses a field the type does not sort on, a field sort with no type, and a cursor from another field', async () => {
    const t = await team('field-sort-refusals')
    const records = testRecordService(database.db)

    for (const startsOn of ['2027-01-01', '2027-02-01']) {
      okValue(await records.create(t.editor, t.workspace.slug, event(startsOn, { startsOn })))
    }

    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'test_event', sort: 'field:host' }))).toBe('invalid_input')
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'test_note', sort: 'field:startsOn' }))).toBe('invalid_input')
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { sort: 'field:startsOn' }))).toBe('invalid_input')

    const page = okValue(await records.list(t.viewer, t.workspace.slug, { type: 'test_event', sort: 'field:startsOn', limit: 1 }))

    expect(page.nextCursor).not.toBeNull()
    expect(
      refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'test_event', sort: 'field:endsOn', cursor: page.nextCursor ?? '' })),
    ).toBe('invalid_cursor')
    expect(refusalOf(await records.list(t.viewer, t.workspace.slug, { type: 'test_event', sort: 'title', cursor: page.nextCursor ?? '' }))).toBe(
      'invalid_cursor',
    )
  })

  it('reads back the cursor it writes, and refuses one naming a field that is no field name', () => {
    const position = { sort: 'field:startsOn', value: '2027-01-01', id: 'record-1' } as const

    expect(decodeRecordCursor(encodeRecordCursor(position))).toEqual(position)
    expect(decodeRecordCursor(encodeRecordCursor({ ...position, value: null }))).toEqual({ ...position, value: null })

    const forged = Buffer.from(JSON.stringify({ s: 'field', k: '__proto__ x', d: null, id: 'record-1' })).toString('base64url')
    const notADate = Buffer.from(JSON.stringify({ s: 'field', k: 'startsOn', d: 'soon', id: 'record-1' })).toString('base64url')

    expect(decodeRecordCursor(forged)).toBeNull()
    expect(decodeRecordCursor(notADate)).toBeNull()
  })
})

describe('statuses a type hides from its list', () => {
  it('leaves them out by default, and shows them with includeHidden or a filter on the status', async () => {
    const t = await team('hidden-status')
    const records = testRecordService(database.db)
    const planned = okValue(await records.create(t.editor, t.workspace.slug, event('Planned', { startsOn: '2027-01-01' }))).id
    const held = okValue(await records.create(t.editor, t.workspace.slug, { ...event('Held', { startsOn: '2026-01-01' }), status: 'held' })).id
    const ids = async (input: ListRecordsInput) => okValue(await records.list(t.viewer, t.workspace.slug, input)).records.map((row) => row.id)

    expect(await ids({ type: 'test_event' })).toEqual([planned])
    expect(await ids({ type: 'test_event', includeHidden: false })).toEqual([planned])
    expect(await ids({ type: 'test_event', includeHidden: true })).toEqual([held, planned])
    expect(await ids({ type: 'test_event', status: 'held' })).toEqual([held])
    expect(await ids({ type: 'test_event', status: 'held', includeHidden: false })).toEqual([held])
    // A list of every type hides nothing: hidden statuses belong to a type.
    // The team's Person lives in the workspace too (ADR-0031).
    expect((await ids({})).toSorted()).toEqual([planned, held, t.person.id].toSorted())
  })

  it('refuses includeHidden without a type', async () => {
    const t = await team('hidden-status-no-type')
    const records = testRecordService(database.db)

    expect(await records.list(t.viewer, t.workspace.slug, { includeHidden: true })).toMatchObject({
      kind: 'refused',
      refusal: 'invalid_input',
      issues: [{ path: 'includeHidden' }],
    })
    // False with no type asks for nothing, so it is accepted.
    expect((await records.list(t.viewer, t.workspace.slug, { includeHidden: false })).kind).toBe('ok')
  })

  it('pages one at a time past a hidden record, giving each visible record once', async () => {
    const t = await team('hidden-status-paging')
    const records = testRecordService(database.db)
    const make = async (title: string, startsOn: string, status: string) =>
      okValue(await records.create(t.editor, t.workspace.slug, { ...event(title, { startsOn }), status })).id
    const first = await make('First', '2027-01-01', 'planned')
    // Between the visible ones in the sort order, so a page boundary falls next to it.
    await make('Hidden', '2027-02-01', 'held')
    const second = await make('Second', '2027-03-01', 'planned')
    const third = await make('Third', '2027-04-01', 'planned')

    const { ids } = await readAll(t, { type: 'test_event' }, 1)

    expect(ids).toEqual([first, second, third])
    expect(new Set(ids).size).toBe(3)
  })
})

describe('a Person field on another type', () => {
  it('must name a current Person in the same workspace, on create and on a change', async () => {
    const t = await team('person-field')
    const records = testRecordService(database.db)

    const refused = await records.create(t.editor, t.workspace.slug, event('Offsite', { host: 'no-such-person' }))

    expect(refused).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.host' }] })

    const created = okValue(await records.create(t.editor, t.workspace.slug, event('Offsite', { host: t.person.id })))

    expect(created.fields).toEqual({ host: t.person.id })

    const changed = await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: created.revision, changes: { fields: { host: 'someone-else' } } })

    expect(changed).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.host' }] })

    // A current Person in another workspace is refused too (ADR-0031).
    const other = await team('person-field-other')
    const elsewhere = await records.create(t.editor, t.workspace.slug, event('Offsite', { host: other.person.id }))
    expect(elsewhere).toMatchObject({ kind: 'refused', refusal: 'invalid_fields', issues: [{ path: 'fields.host', message: 'Choose a current Person in this workspace' }] })
  })

  it('keeps a Person the record already names after they are archived, so other changes still save', async () => {
    const t = await team('person-field-archived')
    const records = testRecordService(database.db)
    const created = okValue(await records.create(t.editor, t.workspace.slug, event('Offsite', { host: t.person.id })))

    // Only this team's Person: other tests in this database keep theirs.
    await database.db.update(record).set({ archivedAt: new Date() }).where(eq(record.id, t.person.id))

    const changed = okValue(
      await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: created.revision, changes: { fields: { host: t.person.id, startsOn: '2027-04-01' } } }),
    )

    expect(changed.fields).toEqual({ host: t.person.id, startsOn: '2027-04-01' })
  })
})
