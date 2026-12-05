import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createRecordTypeRegistry } from '../records/recordTypes.ts'
import type { RecordTypeDefinition } from '../records/recordTypes.ts'
import { storableDateSchema } from '../records/textRules.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, TEST_PERSON_TYPE } from '../testing/records.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput } from './records.ts'

/**
 * The two engine additions VEL-567 made for the compliance types: a type's
 * rule on status and fields together (decision 129), and a review interval
 * a record sets for itself (decision 127).
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** A closed check needs a reason, its date may not be after today, and a record may set its own review interval. */
const TEST_CHECK_TYPE: RecordTypeDefinition = {
  name: 'test_check',
  description: 'A check for tests.',
  fields: z
    .object({
      reason: z.string().min(1).optional(),
      on: storableDateSchema.optional(),
      every: z.number().int().min(1).max(60).optional(),
    })
    .strict(),
  statuses: ['open', 'closed'],
  reviewIntervalMonths: 12,
  reviewIntervalField: 'every',
  hasClassification: false,
  ownerRequired: false,
  links: [],
  checkRecord: (record, today) => [
    ...(record.status === 'closed' && record.fields['reason'] === undefined ? [{ path: 'fields.reason', message: 'Say why it is closed' }] : []),
    ...(typeof record.fields['on'] === 'string' && record.fields['on'] > today ? [{ path: 'fields.on', message: 'Not after today' }] : []),
  ],
}

const registry = createRecordTypeRegistry([TEST_PERSON_TYPE, TEST_CHECK_TYPE])

function service(now: () => Date) {
  return createRecordService({ db: database.db, registry, logger: silentLogger, now })
}

function check(overrides: Partial<CreateRecordInput> = {}): CreateRecordInput {
  return { type: 'test_check', title: 'A check', status: 'open', body: '', fields: {}, ...overrides }
}

function issuesOf(outcome: { readonly kind: string; readonly refusal?: string; readonly issues?: readonly { readonly path: string }[] }) {
  return { kind: outcome.kind, refusal: outcome.refusal, paths: (outcome.issues ?? []).map((issue) => issue.path) }
}

describe('a type’s rule on status and fields together (decision 129)', () => {
  it('runs on create, refusing as invalid_fields with the rule’s paths', async () => {
    const t = await createRecordTeam(database.db, 'check-create')
    const records = service(() => new Date('2026-12-06T10:00:00Z'))

    expect(issuesOf(await records.create(t.editor, t.workspace.slug, check({ status: 'closed' })))).toEqual({
      kind: 'refused',
      refusal: 'invalid_fields',
      paths: ['fields.reason'],
    })
    expect(issuesOf(await records.create(t.editor, t.workspace.slug, check({ slug: 'future', fields: { on: '2026-12-07' } })))).toEqual({
      kind: 'refused',
      refusal: 'invalid_fields',
      paths: ['fields.on'],
    })
    expect(okValue(await records.create(t.editor, t.workspace.slug, check({ slug: 'today', fields: { on: '2026-12-06' } }))).fields).toEqual({ on: '2026-12-06' })
    expect(okValue(await records.create(t.editor, t.workspace.slug, check({ slug: 'closed', status: 'closed', fields: { reason: 'Done' } }))).status).toBe('closed')
  })

  it('runs on an update that changes only the status, against the fields the record keeps', async () => {
    const t = await createRecordTeam(database.db, 'check-status')
    const records = service(() => new Date('2026-12-06T10:00:00Z'))
    const created = okValue(await records.create(t.editor, t.workspace.slug, check()))

    expect(issuesOf(await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { status: 'closed' } }))).toEqual({
      kind: 'refused',
      refusal: 'invalid_fields',
      paths: ['fields.reason'],
    })

    const closed = okValue(await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { status: 'closed', fields: { reason: 'Done' } } }))

    expect(closed).toMatchObject({ status: 'closed', revision: 2 })
    // Changing only the title keeps a closed record's reason, so it passes.
    expect(okValue(await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 2, changes: { title: 'Renamed' } })).revision).toBe(3)
    expect(issuesOf(await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 3, changes: { fields: {} } }))).toMatchObject({
      refusal: 'invalid_fields',
      paths: ['fields.reason'],
    })
  })

  it('reads today from the service’s clock, so a revert to content dated after today is refused', async () => {
    const t = await createRecordTeam(database.db, 'check-revert')
    const created = okValue(await service(() => new Date('2026-12-06T10:00:00Z')).create(t.editor, t.workspace.slug, check({ fields: { on: '2026-12-06' } })))
    const later = okValue(
      await service(() => new Date('2026-12-06T10:00:00Z')).update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { fields: { on: '2026-12-01' } } }),
    )
    // A clock set back before revision 1's date: restoring it would store a date after today.
    const earlier = service(() => new Date('2026-12-02T10:00:00Z'))
    const reverted = await earlier.revert(t.editor, t.workspace.slug, created.id, { expectedRevision: later.revision, toRevision: 1 })

    expect(issuesOf(reverted)).toEqual({ kind: 'refused', refusal: 'invalid_input', paths: ['toRevision', 'fields.on'] })
    expect(okValue(await service(() => new Date('2026-12-06T10:00:00Z')).revert(t.editor, t.workspace.slug, created.id, { expectedRevision: 2, toRevision: 1 })).revision).toBe(3)
  })
})

describe('a review interval a record sets for itself (decision 127)', () => {
  const now = () => new Date('2026-01-31T10:00:00Z')

  it('dates a new record’s review from its own interval, or the type’s when it sets none', async () => {
    const t = await createRecordTeam(database.db, 'interval-create')
    const records = service(now)

    expect(okValue(await records.create(t.editor, t.workspace.slug, check({ slug: 'own', fields: { every: 1 } }))).reviewBy).toBe('2026-02-28')
    expect(okValue(await records.create(t.editor, t.workspace.slug, check({ slug: 'default' }))).reviewBy).toBe('2027-01-31')
    // A date the caller gives wins, as for every type.
    expect(okValue(await records.create(t.editor, t.workspace.slug, check({ slug: 'given', fields: { every: 1 }, reviewBy: '2026-06-01' }))).reviewBy).toBe('2026-06-01')
  })

  it('leaves the review date alone when the interval changes later', async () => {
    const t = await createRecordTeam(database.db, 'interval-update')
    const records = service(now)
    const created = okValue(await records.create(t.editor, t.workspace.slug, check({ fields: { every: 6 } })))
    const updated = okValue(await records.update(t.editor, t.workspace.slug, created.id, { expectedRevision: 1, changes: { fields: { every: 1 } } }))

    expect(created.reviewBy).toBe('2026-07-31')
    expect(updated.reviewBy).toBe('2026-07-31')
  })
})
