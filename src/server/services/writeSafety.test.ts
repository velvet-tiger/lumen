import { and, count, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import type { Database } from '../db/connection.ts'
import { auditEntry, idempotencyKey, record, recordLink, recordLinkChange, recordRevision } from '../db/schema/index.ts'
import { findPostgresError } from '../db/workspaceConstraints.ts'
import { auditEntriesAbout } from '../testing/audit.ts'
import { testApiKeyService } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, testNote, testRecordTypes, withTransactionSteps } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { addMembership } from '../testing/workspaces.ts'
import { IDEMPOTENCY_KEY_LIFETIME_MS } from './idempotency.ts'
import { createLinkService } from './links.ts'
import type { LinkService } from './links.ts'
import { createRecordService } from './records.ts'
import type { CreateRecordInput, RecordService } from './records.ts'

/**
 * The write safety VEL-545 adds to the record and link services: an abort
 * signal checked before commit, idempotency keys on create, and the
 * provenance of link changes in `record_link_change` with its trigger
 * (ADR-0018).
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

function records(db: Database = database.db, now: () => Date = () => new Date()): RecordService {
  return createRecordService({ db, registry: testRecordTypes, logger: silentLogger, now })
}

function links(db: Database = database.db): LinkService {
  return createLinkService({ db, registry: testRecordTypes, logger: silentLogger, now: () => new Date() })
}

/**
 * The database, with `controller` aborted when the service's write
 * transaction starts its insert into `lastTable`: the last write before the
 * commit (the audit entry for a record write, the link change for a link
 * write). The insert still runs. A cancellation check placed anywhere before
 * that insert would miss the abort, and the write would commit.
 */
function abortingOnLastWrite(db: Database, controller: AbortController, lastTable: typeof auditEntry | typeof recordLinkChange): Database {
  return new Proxy(db, {
    get(target, property, receiver) {
      if (property !== 'transaction') {
        return Reflect.get(target, property, receiver)
      }

      return (...[work, config]: Parameters<Database['transaction']>) =>
        target.transaction(
          (tx) =>
            work(
              new Proxy(tx, {
                get(txTarget, txProperty, txReceiver) {
                  if (txProperty !== 'insert') {
                    return Reflect.get(txTarget, txProperty, txReceiver)
                  }

                  return (table: Parameters<typeof txTarget.insert>[0]) => {
                    if (table === lastTable) {
                      controller.abort()
                    }

                    return txTarget.insert(table)
                  }
                },
              }),
            ),
          config,
        )
    },
  })
}

function aborted(): AbortSignal {
  const controller = new AbortController()
  controller.abort()
  return controller.signal
}

/** An editor API key of the team's editor, acting on the MCP surface. */
async function editorKeyCaller(team: RecordTeam, name = 'Agent key'): Promise<Caller> {
  const created = okValue(await testApiKeyService(database.db).createMine(team.editor, { name, role: 'editor' }))

  return { actor: { kind: 'api_key', key: { keyId: created.key.id, accountId: team.editor.actor.account.id, role: 'editor' } }, surface: 'mcp' }
}

const PROVENANCE = { summary: 'Record the backup policy', sources: ['https://example.com/policies/backups'] } as const

function note(team: RecordTeam, title: string): CreateRecordInput {
  return testNote(team, { title, ...PROVENANCE })
}

async function recordsTitled(workspaceId: string, title: string): Promise<number> {
  const [row] = await database.db.select({ n: count() }).from(record).where(and(eq(record.workspaceId, workspaceId), eq(record.title, title)))

  return row?.n ?? 0
}

async function revisionsOf(recordId: string): Promise<number> {
  const [row] = await database.db.select({ n: count() }).from(recordRevision).where(eq(recordRevision.recordId, recordId))

  return row?.n ?? 0
}

async function keyRows(credentialId: string): Promise<readonly (typeof idempotencyKey.$inferSelect)[]> {
  return database.db.select().from(idempotencyKey).where(eq(idempotencyKey.credentialId, credentialId))
}

function keyIdOf(caller: Caller): string {
  if (caller.actor.kind !== 'api_key') {
    throw new Error('Expected an API key caller')
  }

  return caller.actor.key.keyId
}

describe('an aborted signal (VEL-545)', () => {
  it('rolls back a create, an idempotent create, an update and an archive, writing nothing', async () => {
    const t = await createRecordTeam(database.db, 'abort-records')
    const agent = await editorKeyCaller(t)

    expect(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Never made' }), { signal: aborted() })).toEqual({
      kind: 'refused',
      refusal: 'cancelled',
      issues: [],
    })
    expect(await records().createIdempotent(agent, t.workspace.slug, note(t, 'Never made either'), { idempotencyKey: 'abort-1', signal: aborted() })).toMatchObject({
      kind: 'refused',
      refusal: 'cancelled',
    })
    expect(await recordsTitled(t.workspace.id, 'Never made')).toBe(0)
    expect(await recordsTitled(t.workspace.id, 'Never made either')).toBe(0)
    expect(await keyRows(keyIdOf(agent))).toEqual([])

    const kept = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Kept as it is' })))
    const update = await records().update(t.editor, t.workspace.slug, kept.id, { expectedRevision: 1, changes: { title: 'Renamed' } }, { signal: aborted() })
    const archive = await records().archive(t.editor, t.workspace.slug, kept.id, { expectedRevision: 1 }, { signal: aborted() })

    expect(update).toMatchObject({ kind: 'refused', refusal: 'cancelled' })
    expect(archive).toMatchObject({ kind: 'refused', refusal: 'cancelled' })
    expect(okValue(await records().get(t.editor, t.workspace.slug, kept.id))).toMatchObject({ title: 'Kept as it is', revision: 1, archivedAt: null })
    expect(await revisionsOf(kept.id)).toBe(1)
    expect((await auditEntriesAbout(database.db, kept.id)).map((entry) => entry.action)).toEqual(['record.created'])
  })

  it('rolls back a create, an idempotent create, an update and an archive whose signal aborts at the last write (VEL-545)', async () => {
    const t = await createRecordTeam(database.db, 'abort-last-write')
    const agent = await editorKeyCaller(t)
    const atLastWrite = (): { readonly service: RecordService; readonly signal: AbortSignal } => {
      const controller = new AbortController()

      return { service: records(abortingOnLastWrite(database.db, controller, auditEntry)), signal: controller.signal }
    }

    const plain = atLastWrite()
    expect(await plain.service.create(t.editor, t.workspace.slug, testNote(t, { title: 'Half made' }), { signal: plain.signal })).toMatchObject({ refusal: 'cancelled' })
    const keyed = atLastWrite()
    expect(
      await keyed.service.createIdempotent(agent, t.workspace.slug, note(t, 'Half keyed'), { idempotencyKey: 'midway', signal: keyed.signal }),
    ).toMatchObject({ refusal: 'cancelled' })
    expect(await recordsTitled(t.workspace.id, 'Half made')).toBe(0)
    expect(await recordsTitled(t.workspace.id, 'Half keyed')).toBe(0)
    expect(await keyRows(keyIdOf(agent))).toEqual([])

    const kept = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Kept as it is' })))
    const update = atLastWrite()
    expect(
      await update.service.update(t.editor, t.workspace.slug, kept.id, { expectedRevision: 1, changes: { title: 'Renamed' } }, { signal: update.signal }),
    ).toMatchObject({ refusal: 'cancelled' })
    const archive = atLastWrite()
    expect(await archive.service.archive(t.editor, t.workspace.slug, kept.id, { expectedRevision: 1 }, { signal: archive.signal })).toMatchObject({
      refusal: 'cancelled',
    })

    expect(okValue(await records().get(t.editor, t.workspace.slug, kept.id))).toMatchObject({ title: 'Kept as it is', revision: 1, archivedAt: null })
    expect(await revisionsOf(kept.id)).toBe(1)
    expect((await auditEntriesAbout(database.db, kept.id)).map((entry) => entry.action)).toEqual(['record.created'])

    // Nothing was kept, so the same key then creates.
    const retried = okValue(await records().createIdempotent(agent, t.workspace.slug, note(t, 'Half keyed'), { idempotencyKey: 'midway' }))
    expect(retried.replayed).toBe(false)
  })

  it('rolls back a link create and a link removal whose signal aborts at the last write, with no link change and no audit entry (VEL-545)', async () => {
    const t = await createRecordTeam(database.db, 'abort-links')
    const from = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'From' })))
    const to = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'To' })))
    const making = new AbortController()

    const made = await links(abortingOnLastWrite(database.db, making, recordLinkChange)).create(
      t.editor,
      t.workspace.slug,
      from.id,
      { targetId: to.id, kind: 'relates_to' },
      { signal: making.signal },
    )
    expect(made).toMatchObject({ kind: 'refused', refusal: 'cancelled' })
    expect(await database.db.select().from(recordLink).where(eq(recordLink.sourceId, from.id))).toEqual([])
    expect(await database.db.select().from(recordLinkChange).where(eq(recordLinkChange.recordId, from.id))).toEqual([])
    expect(await database.db.select().from(auditEntry).where(and(eq(auditEntry.workspaceId, t.workspace.id), eq(auditEntry.action, 'link.created')))).toEqual([])

    const link = okValue(await links().create(t.editor, t.workspace.slug, from.id, { targetId: to.id, kind: 'relates_to' }))
    const removing = new AbortController()
    const removed = await links(abortingOnLastWrite(database.db, removing, recordLinkChange)).remove(
      t.editor,
      t.workspace.slug,
      from.id,
      link.id ?? '',
      {},
      { signal: removing.signal },
    )

    expect(removed).toMatchObject({ kind: 'refused', refusal: 'cancelled' })
    expect(await database.db.select().from(recordLink).where(eq(recordLink.sourceId, from.id))).toHaveLength(1)
    expect((await database.db.select().from(recordLinkChange).where(eq(recordLinkChange.recordId, from.id))).map((row) => row.action)).toEqual(['created'])
    expect((await auditEntriesAbout(database.db, link.id ?? '')).map((entry) => entry.action)).toEqual(['link.created'])
  })
})

describe('idempotency keys on create (VEL-545, ADR-0018)', () => {
  it('answers a repeat with the record it made, writing nothing, and refuses the key with other arguments', async () => {
    const t = await createRecordTeam(database.db, 'idem-repeat')
    const agent = await editorKeyCaller(t)
    const first = okValue(await records().createIdempotent(agent, t.workspace.slug, note(t, 'Backups'), { idempotencyKey: 'key-1' }))
    const again = okValue(await records().createIdempotent(agent, t.workspace.slug, note(t, 'Backups'), { idempotencyKey: 'key-1' }))

    expect(first.replayed).toBe(false)
    expect(again).toEqual({ record: first.record, replayed: true })
    expect(await recordsTitled(t.workspace.id, 'Backups')).toBe(1)
    expect(await revisionsOf(first.record.id)).toBe(1)
    expect((await auditEntriesAbout(database.db, first.record.id)).map((entry) => entry.action)).toEqual(['record.created'])

    const reused = await records().createIdempotent(agent, t.workspace.slug, note(t, 'Restores'), { idempotencyKey: 'key-1' })
    expect(reused).toMatchObject({ kind: 'refused', refusal: 'idempotency_key_reused', issues: [{ path: 'idempotencyKey' }] })
    expect(await recordsTitled(t.workspace.id, 'Restores')).toBe(0)
  })

  it('keeps each credential’s keys apart, and frees a key after 24 hours', async () => {
    const t = await createRecordTeam(database.db, 'idem-apart')
    const agent = await editorKeyCaller(t, 'First key')
    const other = await editorKeyCaller(t, 'Second key')
    const first = okValue(await records().createIdempotent(agent, t.workspace.slug, note(t, 'Alpha'), { idempotencyKey: 'shared' }))
    const second = okValue(await records().createIdempotent(other, t.workspace.slug, note(t, 'Beta'), { idempotencyKey: 'shared' }))

    expect(second.replayed).toBe(false)
    expect(second.record.id).not.toBe(first.record.id)

    // A day and a second later, the same key with other arguments makes a new record.
    const later = new Date(Date.now() + IDEMPOTENCY_KEY_LIFETIME_MS + 1_000)
    const fresh = okValue(await records(database.db, () => later).createIdempotent(agent, t.workspace.slug, note(t, 'Gamma'), { idempotencyKey: 'shared' }))

    expect(fresh.replayed).toBe(false)
    const [row] = await keyRows(keyIdOf(agent))
    expect(row).toMatchObject({ recordId: fresh.record.id, createdAt: later })
  })

  it('answers not_found on a repeat once the record is out of the caller’s reach', async () => {
    const t = await createRecordTeam(database.db, 'idem-reach')
    const agent = await editorKeyCaller(t)
    const made = okValue(await records().createIdempotent(agent, t.workspace.slug, note(t, 'Short lived'), { idempotencyKey: 'gone' }))
    const admin = await recordCaller(database.db, 'idem-reach-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    okValue(await records().archive(t.editor, t.workspace.slug, made.record.id, { expectedRevision: 1 }))
    okValue(await records().hardDelete(admin, made.record.id, { expectedRevision: 2 }))

    expect(await records().createIdempotent(agent, t.workspace.slug, note(t, 'Short lived'), { idempotencyKey: 'gone' })).toMatchObject({
      kind: 'refused',
      refusal: 'not_found',
    })
  })

  it('refuses a key from a person’s session, and a key that is blank or too long', async () => {
    const t = await createRecordTeam(database.db, 'idem-refuse')
    const agent = await editorKeyCaller(t)

    expect(await records().createIdempotent(t.editor, t.workspace.slug, note(t, 'From a session'), { idempotencyKey: 'k' })).toMatchObject({
      kind: 'refused',
      refusal: 'invalid_input',
      issues: [{ path: 'idempotencyKey' }],
    })

    for (const key of ['', '   ', 'x'.repeat(201), 'a​b']) {
      expect(await records().createIdempotent(agent, t.workspace.slug, note(t, 'Bad key'), { idempotencyKey: key }), JSON.stringify(key)).toMatchObject({
        kind: 'refused',
        refusal: 'invalid_input',
      })
    }
  })

  it('makes one record when two creates with one key race, and the second answers as a replay', async () => {
    const t = await createRecordTeam(database.db, 'idem-race')
    const agent = await editorKeyCaller(t)
    let second: ReturnType<RecordService['createIdempotent']> | null = null

    // While the first create holds its key, uncommitted, the second starts and waits on it.
    const first = await records(
      withTransactionSteps(database.db, {
        beforeCommit: async () => {
          second = records().createIdempotent(agent, t.workspace.slug, note(t, 'Raced'), { idempotencyKey: 'race' })
          await waitForKeyClaim()
        },
      }),
    ).createIdempotent(agent, t.workspace.slug, note(t, 'Raced'), { idempotencyKey: 'race' })

    if (second === null) {
      throw new Error('The second create never started')
    }

    const made = okValue(first)
    expect(made.replayed).toBe(false)
    expect(okValue(await second)).toEqual({ record: made.record, replayed: true })
    expect(await recordsTitled(t.workspace.id, 'Raced')).toBe(1)
  })
})

/** Waits until some backend is blocked on a lock while taking an idempotency key. Fails after five seconds. */
async function waitForKeyClaim(): Promise<void> {
  const deadline = Date.now() + 5_000

  while (Date.now() < deadline) {
    const [row] = await database.db.execute(
      sql`select count(*)::int as waiting from pg_stat_activity where wait_event_type = 'Lock' and query ilike 'insert into "idempotency_key"%'`,
    )

    if (z.object({ waiting: z.number() }).parse(row).waiting > 0) {
      return
    }

    await new Promise((resolve) => setTimeout(resolve, 10))
  }

  throw new Error('No create waited on the idempotency key within five seconds')
}

describe('link changes (VEL-545, ADR-0018)', () => {
  it('keeps who made and removed each link, from where, why and from what', async () => {
    const t = await createRecordTeam(database.db, 'linkchange-rows')
    const agent = await editorKeyCaller(t)
    const from = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'From' })))
    const to = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'To' })))

    const third = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Third' })))
    const viaRest = okValue(await links().create(t.editor, t.workspace.slug, from.id, { targetId: third.id, kind: 'relates_to' }))
    const viaMcp = okValue(await links().create(agent, t.workspace.slug, from.id, { targetId: to.id, kind: 'relates_to', ...PROVENANCE }))
    okValue(
      await links().remove(agent, t.workspace.slug, from.id, viaMcp.id ?? '', { summary: 'The two notes are not related', sources: ['VEL-545'] }),
    )

    const rows = await database.db.select().from(recordLinkChange).where(eq(recordLinkChange.recordId, from.id))
    const shown = rows.map((row) => [row.linkId, row.action, row.surface, row.actorKind, row.summary, row.sources])
    expect(shown).toHaveLength(3)
    // Two changes can share a millisecond, so the rows are matched, not ordered.
    expect(shown).toEqual(
      expect.arrayContaining([
        [viaRest.id, 'created', 'api', 'account', null, []],
        [viaMcp.id, 'created', 'mcp', 'api_key', PROVENANCE.summary, PROVENANCE.sources],
        [viaMcp.id, 'deleted', 'mcp', 'api_key', 'The two notes are not related', ['VEL-545']],
      ]),
    )
    expect(rows.find((row) => row.linkId === viaMcp.id && row.action === 'created')).toMatchObject({ workspaceId: t.workspace.id, targetId: to.id, kind: 'relates_to', actorAccountId: t.editor.actor.account.id, actorCredentialId: keyIdOf(agent) })
  })

  it('refuses an MCP link write without a summary and a source, naming what is missing', async () => {
    const t = await createRecordTeam(database.db, 'linkchange-provenance')
    const agent = await editorKeyCaller(t)
    const from = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'From' })))
    const to = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'To' })))

    expect(await links().create(agent, t.workspace.slug, from.id, { targetId: to.id, kind: 'relates_to' })).toEqual({
      kind: 'refused',
      refusal: 'provenance_required',
      issues: [
        { path: 'summary', message: 'Say what this change does' },
        { path: 'sources', message: 'Cite at least one source: a URL, a file path or a ticket id' },
      ],
    })

    const link = okValue(await links().create(t.editor, t.workspace.slug, from.id, { targetId: to.id, kind: 'relates_to' }))
    expect(await links().remove(agent, t.workspace.slug, from.id, link.id ?? '', { summary: 'Unrelated' })).toMatchObject({
      kind: 'refused',
      refusal: 'provenance_required',
      issues: [{ path: 'sources' }],
    })
    expect(await database.db.select().from(recordLink).where(eq(recordLink.sourceId, from.id))).toHaveLength(1)
  })

  it('refuses an update, a delete and a TRUNCATE made by hand, and goes with the source record on a hard delete', async () => {
    const t = await createRecordTeam(database.db, 'linkchange-kept')
    const from = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'From' })))
    const to = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'To' })))
    okValue(await links().create(t.editor, t.workspace.slug, from.id, { targetId: to.id, kind: 'relates_to' }))
    const ofFrom = eq(recordLinkChange.recordId, from.id)

    const changing = await database.db.update(recordLinkChange).set({ summary: 'Rewritten' }).where(ofFrom).then(() => null, (error: unknown) => error)
    const deleting = await database.db.delete(recordLinkChange).where(ofFrom).then(() => null, (error: unknown) => error)
    const truncating = await database.db.execute(sql`truncate record_link_change`).then(() => null, (error: unknown) => error)

    for (const error of [changing, deleting, truncating]) {
      expect(findPostgresError(error)?.code).toBe('23001')
      expect(findPostgresError(error)?.constraint_name).toBe('record_link_change_kept')
    }

    // A temporary table named record does not hide the real one: the function's search path is fixed.
    const hidden = await database.db
      .transaction(async (tx) => {
        await tx.execute(sql`create temporary table record (id text) on commit drop`)
        await tx.delete(recordLinkChange).where(ofFrom)
      })
      .then(() => null, (error: unknown) => error)
    expect(findPostgresError(hidden)?.constraint_name).toBe('record_link_change_kept')
    expect(await database.db.select().from(recordLinkChange).where(ofFrom)).toHaveLength(1)

    const admin = await recordCaller(database.db, 'linkchange-kept-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    okValue(await records().archive(t.editor, t.workspace.slug, from.id, { expectedRevision: 1 }))
    expect(await records().hardDelete(admin, from.id, { expectedRevision: 2 })).toEqual({ kind: 'ok', value: null })

    expect(await database.db.select().from(recordLinkChange).where(ofFrom)).toEqual([])
  })

  it('records the removal of each link to a hard-deleted record from another record, in its own workspace, with no admin text (VEL-545)', async () => {
    const t = await createRecordTeam(database.db, 'linkchange-target')
    const elsewhere = await createRecordTeam(database.db, 'linkchange-target-elsewhere')
    // An editor in the other workspace who may view this one, so they can link to a record here.
    await addMembership(database.db, t.workspace.id, elsewhere.editor.actor.account.id, 'viewer')
    const from = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'From' })))
    const to = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'To' })))
    const third = okValue(await records().create(t.editor, t.workspace.slug, testNote(t, { title: 'Third' })))
    const far = okValue(await records().create(elsewhere.editor, elsewhere.workspace.slug, testNote(elsewhere, { title: 'Far' })))
    const near = okValue(await links().create(t.editor, t.workspace.slug, from.id, { targetId: to.id, kind: 'relates_to' }))
    const across = okValue(await links().create(elsewhere.editor, elsewhere.workspace.slug, far.id, { targetId: to.id, kind: 'relates_to' }))
    const outgoing = okValue(await links().create(t.editor, t.workspace.slug, to.id, { targetId: third.id, kind: 'relates_to' }))
    const admin = await recordCaller(database.db, 'linkchange-target-admin')
    await grantPlatformAdmin(database.db, admin.actor.account.id)
    okValue(await records().archive(t.editor, t.workspace.slug, to.id, { expectedRevision: 1 }))
    const deletedRows = async () => database.db.select().from(recordLinkChange).where(and(eq(recordLinkChange.targetId, to.id), eq(recordLinkChange.action, 'deleted')))

    // A delete based on an old revision matches no row, and records nothing.
    expect(await records().hardDelete(admin, to.id, { expectedRevision: 1 })).toMatchObject({ kind: 'stale' })
    expect(await deletedRows()).toEqual([])

    const adminText = { summary: 'Remove the duplicate note', sources: ['VEL-545'] }
    okValue(await records().hardDelete(admin, to.id, { expectedRevision: 2, ...adminText }))

    // Each surviving source keeps a deleted row, by the admin, with none of the admin's text.
    const rows = await deletedRows()
    expect(rows.map((row) => [row.linkId, row.recordId, row.workspaceId, row.actorAccountId, row.surface, row.summary, row.sources]).sort()).toEqual(
      [
        [near.id, from.id, t.workspace.id, admin.actor.account.id, 'api', null, []],
        [across.id, far.id, elsewhere.workspace.id, admin.actor.account.id, 'api', null, []],
      ].sort(),
    )
    // The deleted record's own link went with its own history: no row is left for it.
    expect(await database.db.select().from(recordLinkChange).where(eq(recordLinkChange.linkId, outgoing.id ?? ''))).toEqual([])
    expect(await database.db.select().from(recordLinkChange).where(eq(recordLinkChange.recordId, to.id))).toEqual([])
  })
})
