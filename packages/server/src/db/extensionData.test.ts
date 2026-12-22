import { randomUUID } from 'node:crypto'

import { eq, gt, sql } from 'drizzle-orm'
import type { SQL } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { startOperation } from '../extensions/operationLife.ts'
import type { OperationFacts } from '../extensions/operationLife.ts'
import type { ExtensionInsert, ExtensionTransaction, ExtensionWrites } from '../extensions/extension.ts'
import { auditEntriesIn, failAuditEntries } from '../testing/audit.ts'
import { addBooking, bookingsIn } from '../testing/bookings.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { fixtureBooking } from '../testing/fixtureInstance/schema.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, withStepBeforeTransaction } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import type { Database } from './connection.ts'
import { createExtensionData, EXTENSION_SELECT_DEFAULT, EXTENSION_SELECT_MAX } from './extensionData.ts'
import { record, workspaceMember } from './schema/index.ts'

/** The scoped helpers an extension reads and writes its own tables with, against real Postgres (VEL-762). */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

const canWrite = (role: WorkspaceRole): boolean => role !== 'viewer'

function dataFor(team: RecordTeam, overrides: Partial<OperationFacts> = {}, db: Database = database.db): ExtensionWrites {
  const { life } = startOperation({ caller: team.editor, workspace: { ...team.workspace, role: 'editor' }, access: 'write', signal: new AbortController().signal, ...overrides })

  return createExtensionData(
    { db, logger: silentLogger },
    {
      namespace: 'bookings',
      tables: [fixtureBooking],
      life,
      allows: canWrite,
    },
  )
}

function newBooking(label: string, places = 1): ExtensionInsert<typeof fixtureBooking> {
  return { id: randomUUID(), label, places, sources: [] }
}

const CHANGE = { action: 'booking_changed', targetId: 'booking' } as const
const done = { kind: 'ok', value: null } as const

/** Two workspaces with a booking each, and the helpers bound to the first. */
async function twoWorkspaces(label: string) {
  const [home, other] = [await createRecordTeam(database.db, label), await createRecordTeam(database.db, `${label}-other`)]
  const mine = await addBooking(database.db, home.workspace.id, 'Mine')
  const theirs = await addBooking(database.db, other.workspace.id, 'Theirs')

  return { home, other, mine, theirs, data: dataFor(home) }
}

describe('extension data stays in its workspace (VEL-762)', () => {
  // The first is Drizzle's own condition. The second would read every workspace if core did not add its parentheses.
  const conditions: readonly (readonly [string, SQL])[] = [
    ['a condition every row meets', gt(fixtureBooking.places, 0)],
    ['a raw condition with an or', sql`${fixtureBooking.places} = -1 or true`],
  ]

  it.each(conditions)('selects and counts only its own rows with %s', async (_case, where) => {
    const { mine, data } = await twoWorkspaces('ext-read')

    expect(await data.select(fixtureBooking, { where })).toEqual([mine])
    expect(await data.count(fixtureBooking, where)).toBe(1)
  })

  it('selects and counts only its own rows with no condition', async () => {
    const { mine, data } = await twoWorkspaces('ext-read-all')

    expect(await data.select(fixtureBooking)).toEqual([mine])
    expect(await data.count(fixtureBooking)).toBe(1)
  })

  it.each(conditions)('updates only its own rows with %s', async (_case, where) => {
    const { home, other, data } = await twoWorkspaces('ext-update')

    await data.write(CHANGE, async (tx) => {
      expect(await tx.selectForUpdate(fixtureBooking, { where })).toHaveLength(1)
      expect(await tx.update(fixtureBooking, { places: 9 }, where)).toHaveLength(1)

      return done
    })

    expect((await bookingsIn(database.db, home.workspace.id)).map((row) => row.places)).toEqual([9])
    expect((await bookingsIn(database.db, other.workspace.id)).map((row) => row.places)).toEqual([1])
  })

  it.each(conditions)('deletes only its own rows with %s', async (_case, where) => {
    const { home, other, data } = await twoWorkspaces('ext-delete')

    await data.write(CHANGE, async (tx) => {
      expect(await tx.delete(fixtureBooking, where)).toHaveLength(1)

      return done
    })

    expect(await bookingsIn(database.db, home.workspace.id)).toEqual([])
    expect(await bookingsIn(database.db, other.workspace.id)).toHaveLength(1)
  })

  it('puts a new row in its workspace', async () => {
    const { home, other, data } = await twoWorkspaces('ext-insert')

    await data.write(CHANGE, async (tx) => {
      expect(await tx.insert(fixtureBooking, [newBooking('One'), newBooking('Two')])).toMatchObject([{ workspaceId: home.workspace.id }, { workspaceId: home.workspace.id }])
      expect(await tx.insert(fixtureBooking, [])).toEqual([])

      return done
    })

    expect((await bookingsIn(database.db, home.workspace.id)).map((row) => row.label)).toEqual(['Mine', 'One', 'Two'])
    expect(await bookingsIn(database.db, other.workspace.id)).toHaveLength(1)
  })

  it('refuses a workspaceId in the values of an insert and an update', async () => {
    const { home, other, data } = await twoWorkspaces('ext-move')
    // As an extension without types would pass it.
    const values = { ...newBooking('Moved'), workspaceId: other.workspace.id }

    await expect(data.write(CHANGE, async (tx) => (await tx.insert(fixtureBooking, values), done))).rejects.toThrow('may not set workspaceId')
    await expect(data.write(CHANGE, async (tx) => (await tx.update(fixtureBooking, values, sql`true`), done))).rejects.toThrow('may not set workspaceId')
    expect(await bookingsIn(database.db, home.workspace.id)).toHaveLength(1)
    expect(await bookingsIn(database.db, other.workspace.id)).toHaveLength(1)
  })

  // Request text in raw SQL can close the parentheses core adds. The rows it reaches are refused, and a write is undone.
  it('refuses rows of another workspace that an unbalanced raw condition reaches', async () => {
    const { mine, theirs, home, other } = await twoWorkspaces('ext-escape')
    const where = sql.raw('true) or (true')
    const inWrite = (work: (tx: ExtensionTransaction) => Promise<unknown>) => dataFor(home).write(CHANGE, async (tx) => (await work(tx), done))
    const refusal = 'reached a row of another workspace'

    await expect(dataFor(home).select(fixtureBooking, { where, limit: EXTENSION_SELECT_MAX })).rejects.toThrow(refusal)
    await expect(inWrite((tx) => tx.select(fixtureBooking, { where, limit: EXTENSION_SELECT_MAX }))).rejects.toThrow(refusal)
    await expect(inWrite((tx) => tx.selectForUpdate(fixtureBooking, { where: sql.raw(`true) or (id = '${theirs.id}'`) }))).rejects.toThrow(refusal)
    await expect(inWrite((tx) => tx.update(fixtureBooking, { places: 9 }, sql.raw(`true) or (id = '${theirs.id}'`)))).rejects.toThrow(refusal)
    await expect(inWrite((tx) => tx.delete(fixtureBooking, sql.raw(`true) or (id = '${theirs.id}'`)))).rejects.toThrow(refusal)
    expect(await bookingsIn(database.db, home.workspace.id)).toEqual([mine])
    expect(await bookingsIn(database.db, other.workspace.id)).toEqual([theirs])
  })

  it('refuses SQL as a value, which could copy another workspace’s rows', async () => {
    const { mine, home, data } = await twoWorkspaces('ext-sql-value')
    const label = sql`(select string_agg(label, ',') from fixture_booking)`

    // @ts-expect-error A value is not SQL.
    await expect(data.write(CHANGE, async (tx) => (await tx.update(fixtureBooking, { label }, sql`true`), done))).rejects.toThrow('may not set a column to SQL')
    // @ts-expect-error A value is not SQL.
    await expect(dataFor(home).write(CHANGE, async (tx) => (await tx.insert(fixtureBooking, { ...newBooking('Copy'), label }), done))).rejects.toThrow('may not set a column to SQL')
    // @ts-expect-error A column is not a value either.
    await expect(dataFor(home).write(CHANGE, async (tx) => (await tx.update(fixtureBooking, { label: fixtureBooking.id }, sql`true`), done))).rejects.toThrow('may not set a column to SQL')
    expect(await bookingsIn(database.db, home.workspace.id)).toEqual([mine])
  })

  it('refuses a table the extension does not list, core’s above all', async () => {
    const { data } = await twoWorkspaces('ext-table')
    const inWrite = (work: (tx: ExtensionTransaction) => Promise<unknown>) => data.write(CHANGE, async (tx) => (await work(tx), done))

    await expect(data.select(record)).rejects.toThrow('does not list in tables')
    await expect(data.count(workspaceMember)).rejects.toThrow('does not list in tables')
    await expect(inWrite((tx) => tx.select(record))).rejects.toThrow('does not list in tables')
    await expect(inWrite((tx) => tx.selectForUpdate(record))).rejects.toThrow('does not list in tables')
    await expect(inWrite((tx) => tx.insert(workspaceMember, { id: 'x', userId: 'x', role: 'owner' }))).rejects.toThrow('does not list in tables')
    await expect(inWrite((tx) => tx.update(workspaceMember, { role: 'owner' }, sql`true`))).rejects.toThrow('does not list in tables')
    await expect(inWrite((tx) => tx.delete(record, sql`true`))).rejects.toThrow('does not list in tables')
  })
})

describe('extension reads', () => {
  it('gives at most 100 rows when no limit is asked for, and refuses a limit over 1,000', async () => {
    const team = await createRecordTeam(database.db, 'ext-limit')
    const rows = Array.from({ length: EXTENSION_SELECT_DEFAULT + 1 }, (_, index) => ({ ...newBooking(`Booking ${index}`), workspaceId: team.workspace.id }))
    await database.db.insert(fixtureBooking).values(rows)
    const data = dataFor(team)

    expect(await data.select(fixtureBooking)).toHaveLength(EXTENSION_SELECT_DEFAULT)
    expect(await data.select(fixtureBooking, { limit: EXTENSION_SELECT_MAX })).toHaveLength(EXTENSION_SELECT_DEFAULT + 1)
    expect(await data.select(fixtureBooking, { offset: EXTENSION_SELECT_DEFAULT })).toHaveLength(1)

    for (const limit of [0, -1, 1.5, Number.NaN, EXTENSION_SELECT_MAX + 1]) {
      await expect(data.select(fixtureBooking, { limit })).rejects.toThrow(RangeError)
    }

    await expect(data.select(fixtureBooking, { offset: -1 })).rejects.toThrow(RangeError)
  })

  it('orders by one column or several', async () => {
    const team = await createRecordTeam(database.db, 'ext-order')
    await addBooking(database.db, team.workspace.id, 'B', 1)
    await addBooking(database.db, team.workspace.id, 'A', 2)
    await addBooking(database.db, team.workspace.id, 'C', 1)
    const labels = async (orderBy: Parameters<ExtensionWrites['select']>[1]) => (await dataFor(team).select(fixtureBooking, orderBy)).map((row) => row.label)

    expect(await labels({ orderBy: fixtureBooking.label })).toEqual(['A', 'B', 'C'])
    expect(await labels({ orderBy: [fixtureBooking.places, sql`${fixtureBooking.label} desc`] })).toEqual(['C', 'B', 'A'])
  })
})

describe('extension writes', () => {
  it('writes one audit entry with the change, by the caller, naming the extension, the action and the item', async () => {
    const team = await createRecordTeam(database.db, 'ext-audit')
    const before = (await auditEntriesIn(database.db, team.workspace.id)).length
    const added = await dataFor(team).write({ action: 'booking_added', targetId: (id: string) => id }, async (tx) => {
      const [row] = await tx.insert(fixtureBooking, newBooking('Audited'))

      return { kind: 'ok', value: row?.id ?? '' }
    })
    const entries = (await auditEntriesIn(database.db, team.workspace.id)).slice(before)

    expect(entries).toMatchObject([
      {
        action: 'extension.changed',
        targetType: 'extension_item',
        targetId: added.kind === 'ok' ? added.value : null,
        actorKind: 'account',
        actorAccountId: team.editor.actor.account.id,
        surface: 'api',
        details: { extension: 'bookings', action: 'booking_added' },
      },
    ])
  })

  it('undoes the change when its audit entry cannot be written', async () => {
    const team = await createRecordTeam(database.db, 'ext-audit-fails')
    const restore = await failAuditEntries(database.db, { workspaceId: team.workspace.id, action: 'extension.changed' })

    try {
      await expect(dataFor(team).write(CHANGE, async (tx) => (await tx.insert(fixtureBooking, newBooking('Unaudited')), done))).rejects.toThrow()
    } finally {
      await restore()
    }

    expect(await bookingsIn(database.db, team.workspace.id)).toEqual([])
  })

  it.each([
    ['no target id', { action: 'booking_added', targetId: '' }],
    ['a target id Postgres cannot hold', { action: 'booking_added', targetId: 'a\u0000b' }],
    ['an action that is a sentence', { action: 'Added a booking for Alex', targetId: 'booking' }],
  ] as const)('undoes a change described with %s', async (_case, change) => {
    const team = await createRecordTeam(database.db, 'ext-undescribed')

    await expect(dataFor(team).write(change, async (tx) => (await tx.insert(fixtureBooking, newBooking('Undescribed')), done))).rejects.toThrow('for the audit log')
    expect(await bookingsIn(database.db, team.workspace.id)).toEqual([])
  })

  it('writes no audit entry when it changed nothing', async () => {
    const team = await createRecordTeam(database.db, 'ext-unchanged')
    const before = await auditEntriesIn(database.db, team.workspace.id)

    expect(await dataFor(team).write({ action: 'booking_removed', targetId: '' }, async (tx) => (await tx.delete(fixtureBooking, sql`true`), done))).toEqual(done)
    expect(await auditEntriesIn(database.db, team.workspace.id)).toEqual(before)
  })

  it('undoes a change that ends in a refusal', async () => {
    const team = await createRecordTeam(database.db, 'ext-refused')
    const refused = await dataFor(team).write(CHANGE, async (tx) => {
      await tx.insert(fixtureBooking, newBooking('Refused'))

      return { kind: 'refused', refusal: 'too_many_places' }
    })

    expect(refused).toEqual({ kind: 'refused', refusal: 'too_many_places' })
    expect(await bookingsIn(database.db, team.workspace.id)).toEqual([])
  })

  it.each([
    ['lowered to viewer', 'forbidden'],
    ['removed', 'not_found'],
  ] as const)('refuses a caller %s after the operation read their role', async (change, refusal) => {
    const team = await createRecordTeam(database.db, 'ext-demoted')
    const ofEditor = eq(workspaceMember.userId, team.editor.actor.account.id)
    const db = withStepBeforeTransaction(database.db, async () => {
      await (change === 'removed' ? database.db.delete(workspaceMember).where(ofEditor) : database.db.update(workspaceMember).set({ role: 'viewer' }).where(ofEditor))
    })

    expect(await dataFor(team, {}, db).write(CHANGE, async (tx) => (await tx.insert(fixtureBooking, newBooking('Late')), done))).toEqual({ kind: 'refused', refusal })
    expect(await bookingsIn(database.db, team.workspace.id)).toEqual([])
  })

  it('undoes the change and its audit entry when the request is cancelled before the commit', async () => {
    const team = await createRecordTeam(database.db, 'ext-cancelled')
    const before = await auditEntriesIn(database.db, team.workspace.id)
    const controller = new AbortController()
    const cancelled = await dataFor(team, { signal: controller.signal }).write(CHANGE, async (tx) => {
      await tx.insert(fixtureBooking, newBooking('Cancelled'))
      controller.abort()

      return done
    })

    expect(cancelled).toEqual({ kind: 'refused', refusal: 'cancelled' })
    expect(await bookingsIn(database.db, team.workspace.id)).toEqual([])
    expect(await auditEntriesIn(database.db, team.workspace.id)).toEqual(before)
  })

  it('answers with the refusal declared for a constraint, and throws for one that is not', async () => {
    const team = await createRecordTeam(database.db, 'ext-constraint')
    await addBooking(database.db, team.workspace.id, 'Taken')
    const again = async (tx: ExtensionTransaction) => (await tx.insert(fixtureBooking, newBooking('Taken')), done)

    expect(await dataFor(team).write({ ...CHANGE, constraints: { fixture_booking_label_unique: 'label_taken' } }, again)).toEqual({ kind: 'refused', refusal: 'label_taken' })
    await expect(dataFor(team).write(CHANGE, again)).rejects.toThrow()
    // A check is a rule on one value, which belongs in the input. It is never a refusal.
    await expect(
      dataFor(team).write({ ...CHANGE, constraints: { fixture_booking_places_check: 'no_places' } }, async (tx) => (await tx.insert(fixtureBooking, newBooking('None', 0)), done)),
    ).rejects.toThrow()
  })

  it('does not say a write worked when the extension hid a failed statement', async () => {
    const team = await createRecordTeam(database.db, 'ext-hidden')
    await addBooking(database.db, team.workspace.id, 'Taken')

    await expect(
      dataFor(team).write(CHANGE, async (tx) => {
        await tx.insert(fixtureBooking, newBooking('Taken')).catch(() => undefined)

        return done
      }),
    ).rejects.toThrow()
  })

  it('undoes a write that ends before its statements do, and stops one kept for later', async () => {
    const team = await createRecordTeam(database.db, 'ext-late')
    let kept: ExtensionTransaction | undefined

    await expect(
      dataFor(team).write(CHANGE, async (tx) => {
        kept = tx
        void tx.insert(fixtureBooking, newBooking('Not awaited')).catch(() => undefined)

        return done
      }),
    ).rejects.toThrow('Await each one')
    await expect(kept?.insert(fixtureBooking, newBooking('Afterwards'))).rejects.toThrow('after its write had ended')
    expect(await bookingsIn(database.db, team.workspace.id)).toEqual([])
  })

  it('refuses to write in an operation declared read', async () => {
    const team = await createRecordTeam(database.db, 'ext-readonly')

    await expect(dataFor(team, { access: 'read' }).write(CHANGE, async (tx) => (await tx.insert(fixtureBooking, newBooking('Read')), done))).rejects.toThrow("declared 'read'")
    expect(await bookingsIn(database.db, team.workspace.id)).toEqual([])
  })

  it('needs a condition on an update and a delete, even without types', async () => {
    const team = await createRecordTeam(database.db, 'ext-nowhere')
    await addBooking(database.db, team.workspace.id, 'Kept')
    const nothing: { readonly where?: SQL } = {}

    // @ts-expect-error A condition is required.
    await expect(dataFor(team).write(CHANGE, async (tx) => (await tx.delete(fixtureBooking, nothing.where), done))).rejects.toThrow('needs a condition')
    // @ts-expect-error A condition is required.
    await expect(dataFor(team).write(CHANGE, async (tx) => (await tx.update(fixtureBooking, { places: 2 }, nothing.where), done))).rejects.toThrow('needs a condition')
    expect(await bookingsIn(database.db, team.workspace.id)).toMatchObject([{ places: 1 }])
  })

  it('takes an action written in the code only', () => {
    const fromInput: string = 'booking_added'
    const attempt = (data: ExtensionWrites) =>
      // @ts-expect-error A string that could be anything is not an action.
      data.write({ action: fromInput, targetId: 'booking' }, () => Promise.resolve(done))

    expect(attempt).toBeTypeOf('function')
  })
})
