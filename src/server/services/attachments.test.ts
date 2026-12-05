import { buffer } from 'node:stream/consumers'

import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { grantPlatformAdmin } from '../auth/platformAdmins.ts'
import { attachment } from '../db/schema/index.ts'
import { ATTACHMENT_ORPHAN_GRACE_MS, sweepAttachmentOrphans } from '../jobs/attachmentOrphanSweep.ts'
import { createRecordTypeRegistry } from '../records/recordTypes.ts'
import { createMemoryObjectStore } from '../storage/memoryObjectStore.ts'
import type { MemoryObjectStore } from '../storage/memoryObjectStore.ts'
import type { ObjectStore } from '../storage/objectStore.ts'
import { auditEntriesAbout, failAuditEntries } from '../testing/audit.ts'
import { testApiKeyService } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { createRecordTeam, okValue, recordCaller, TEST_EVENT_TYPE, TEST_NOTE_TYPE, TEST_PERSON_TYPE, testNote, testRecordTypes } from '../testing/records.ts'
import type { RecordTeam } from '../testing/records.ts'
import { addMembership } from '../testing/workspaces.ts'
import { attachmentStorageKey, checkContentType, checkFileName, createAttachmentService, UNKNOWN_CONTENT_TYPE } from './attachments.ts'
import type { AttachmentService, UploadAttachmentInput } from './attachments.ts'
import { createRecordService } from './records.ts'
import type { RecordService, RecordView } from './records.ts'

/**
 * Attachments (VEL-530, ADR-0023) against real Postgres, with the bytes in a
 * memory store. The S3 store has its own contract test against the emulator
 * (`storage/s3ObjectStore.test.ts`).
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

/** The test types, with drafts of a note kept from viewers, as a Page's are (ADR-0011). */
const registry = createRecordTypeRegistry([{ ...TEST_NOTE_TYPE, editorOnlyStatuses: ['draft'] }, TEST_PERSON_TYPE, TEST_EVENT_TYPE], testRecordTypes.providers)

const MAX_BYTES = 1_000

interface World {
  readonly t: RecordTeam
  readonly store: MemoryObjectStore
  readonly attachments: AttachmentService
  readonly records: RecordService
  /** Published, so viewers see it. */
  readonly note: RecordView
}

async function world(label: string, now: () => Date = () => new Date()): Promise<World> {
  const t = await createRecordTeam(database.db, label)
  const store = createMemoryObjectStore(now)
  const records = createRecordService({ db: database.db, registry, logger: silentLogger, now })
  const attachments = createAttachmentService({ db: database.db, registry, store, maxBytes: MAX_BYTES, logger: silentLogger, now })
  const note = okValue(await records.create(t.editor, t.workspace.slug, testNote(t, { status: 'published' })))

  return { t, store, attachments, records, note }
}

/** The service over another store, such as one that does something mid-call, with the world's database and types. */
function serviceOver(store: ObjectStore): AttachmentService {
  return createAttachmentService({ db: database.db, registry, store, maxBytes: MAX_BYTES, logger: silentLogger, now: () => new Date() })
}

async function rowsOn(recordId: string) {
  return database.db.select().from(attachment).where(eq(attachment.recordId, recordId))
}

function pdf(overrides: Partial<UploadAttachmentInput> = {}): UploadAttachmentInput {
  return { fileName: 'Contract.pdf', contentType: 'application/pdf', bytes: new TextEncoder().encode('%PDF-1.7 test contract'), ...overrides }
}

describe('uploading', () => {
  it('stores the file under an id-only key, with a row, a SHA-256 and an audit entry that leaves the file name out', async () => {
    const w = await world('att-upload')
    const uploaded = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf({ fileName: '  Contract.pdf ' })))
    const key = attachmentStorageKey(w.t.workspace.id, w.note.id, uploaded.id)

    expect(uploaded).toMatchObject({
      recordId: w.note.id,
      fileName: 'Contract.pdf',
      contentType: 'application/pdf',
      sizeBytes: 22,
      uploader: { kind: 'account', accountId: w.t.editor.actor.account.id, name: w.t.editor.actor.account.name },
    })
    expect(uploaded.sha256).toMatch(/^[0-9a-f]{64}$/u)
    expect(key).not.toContain('Contract')
    expect(w.store.objects.get(key)?.contentType).toBe('application/pdf')
    expect(new TextDecoder().decode(w.store.objects.get(key)?.body)).toBe('%PDF-1.7 test contract')

    const [entry] = await auditEntriesAbout(database.db, uploaded.id)

    expect(entry).toMatchObject({
      action: 'attachment.uploaded',
      targetType: 'attachment',
      workspaceId: w.t.workspace.id,
      details: { recordId: w.note.id, sizeBytes: 22, contentType: 'application/pdf' },
    })
    expect(JSON.stringify(entry?.details)).not.toContain('Contract')
  })

  it('lets owners and editors upload, refuses a viewer, and answers not_found to a stranger', async () => {
    const w = await world('att-roles')
    const stranger = await recordCaller(database.db, 'att-roles-stranger')

    okValue(await w.attachments.upload(w.t.owner, w.t.workspace.slug, w.note.id, pdf()))
    okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))
    expect(await w.attachments.upload(w.t.viewer, w.t.workspace.slug, w.note.id, pdf())).toMatchObject({ refusal: 'forbidden' })
    expect(await w.attachments.upload(stranger, w.t.workspace.slug, w.note.id, pdf())).toMatchObject({ refusal: 'not_found' })
    expect(w.store.objects.size).toBe(2)
  })

  it('refuses a record in another workspace through this workspace slug, and an id holding a NUL', async () => {
    const w = await world('att-isolation')
    const other = await world('att-isolation-other')

    await addMembership(database.db, other.t.workspace.id, w.t.editor.actor.account.id, 'editor')
    expect(await w.attachments.upload(w.t.editor, w.t.workspace.slug, other.note.id, pdf())).toMatchObject({ refusal: 'not_found' })
    expect(await w.attachments.upload(w.t.editor, w.t.workspace.slug, 'bad\u0000id', pdf())).toMatchObject({ refusal: 'not_found' })
    expect(await w.attachments.download(w.t.editor, w.t.workspace.slug, w.note.id, 'bad\u0000id')).toMatchObject({ refusal: 'not_found' })
  })

  it('refuses a file over the limit, an empty file, and bad names and types, storing nothing', async () => {
    const w = await world('att-rules')
    const upload = (input: Partial<UploadAttachmentInput>) => w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf(input))

    expect(await upload({ bytes: new Uint8Array(MAX_BYTES + 1) })).toMatchObject({ refusal: 'too_large' })
    okValue(await upload({ bytes: new Uint8Array(MAX_BYTES) }))
    expect(await upload({ bytes: new Uint8Array(0) })).toMatchObject({ refusal: 'invalid_input', issues: [{ path: 'file' }] })
    expect(await upload({ fileName: '../etc/passwd' })).toMatchObject({ refusal: 'invalid_input', issues: [{ path: 'fileName' }] })
    expect(await upload({ fileName: 'a\\b.pdf' })).toMatchObject({ refusal: 'invalid_input' })
    expect(await upload({ fileName: 'tab\there.pdf' })).toMatchObject({ refusal: 'invalid_input' })
    expect(await upload({ fileName: '   ' })).toMatchObject({ refusal: 'invalid_input' })
    expect(await upload({ fileName: `${'x'.repeat(256)}` })).toMatchObject({ refusal: 'invalid_input' })
    expect(await upload({ contentType: 'not a type' })).toMatchObject({ refusal: 'invalid_input', issues: [{ path: 'contentType' }] })
    expect(w.store.objects.size).toBe(1)
  })

  it('refuses an archived record, and goes ahead once it is restored', async () => {
    const w = await world('att-archived')
    const archived = okValue(await w.records.archive(w.t.editor, w.t.workspace.slug, w.note.id, { expectedRevision: w.note.revision }))

    expect(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf())).toMatchObject({ refusal: 'archived' })
    okValue(await w.records.restore(w.t.editor, w.t.workspace.slug, w.note.id, { expectedRevision: archived.revision }))
    okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))
  })

  it('deletes the object again when the transaction fails, writing no row', async () => {
    const w = await world('att-rollback')
    const restore = await failAuditEntries(database.db, { workspaceId: w.t.workspace.id, action: 'attachment.uploaded' })

    try {
      await expect(w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf())).rejects.toThrow(/insert into "audit_entry"/u)
    } finally {
      await restore()
    }

    expect(w.store.objects.size).toBe(0)
    expect(await database.db.select().from(attachment).where(eq(attachment.recordId, w.note.id))).toEqual([])
  })

  it('deletes the object when the write is refused inside its transaction, such as an archive while the file was stored', async () => {
    const w = await world('att-refused-in-tx')
    const archiving: ObjectStore = {
      ...w.store,
      put: async (key, input) => {
        await w.store.put(key, input)
        okValue(await w.records.archive(w.t.editor, w.t.workspace.slug, w.note.id, { expectedRevision: w.note.revision }))
      },
    }

    expect(await serviceOver(archiving).upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf())).toMatchObject({ refusal: 'archived' })
    expect(w.store.objects.size).toBe(0)
    expect(await rowsOn(w.note.id)).toEqual([])
  })

  it('leaves the object to the sweep when its clean-up delete fails, and still answers the refusal', async () => {
    const w = await world('att-cleanup-fails')
    const archiving: ObjectStore = {
      ...w.store,
      put: async (key, input) => {
        await w.store.put(key, input)
        okValue(await w.records.archive(w.t.editor, w.t.workspace.slug, w.note.id, { expectedRevision: w.note.revision }))
        w.store.failNext('delete', new Error('store down'))
      },
    }

    expect(await serviceOver(archiving).upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf())).toMatchObject({ refusal: 'archived' })
    expect(w.store.objects.size).toBe(1)
    expect(await rowsOn(w.note.id)).toEqual([])
  })

  it('keeps the object when the commit landed but the call still failed, such as a connection lost after commit', async () => {
    const w = await world('att-ambiguous-commit')
    const lostAfterCommit = new Proxy(database.db, {
      get: (target, property, receiver) =>
        property === 'transaction'
          ? async (...args: Parameters<typeof target.transaction>) => {
              await target.transaction(...args)
              throw new Error('connection lost after commit')
            }
          : Reflect.get(target, property, receiver),
    })
    const attachments = createAttachmentService({ db: lostAfterCommit, registry, store: w.store, maxBytes: MAX_BYTES, logger: silentLogger, now: () => new Date() })

    await expect(attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf())).rejects.toThrow('connection lost after commit')
    const [row] = await rowsOn(w.note.id)

    // The row committed, so its object must stay: a download of it still works.
    expect(row).toBeDefined()
    expect(w.store.objects.has(row?.storageKey ?? '')).toBe(true)
  })

  it('writes no row when the store refuses the file', async () => {
    const w = await world('att-put-fails')

    w.store.failNext('put', new Error('store down'))
    await expect(w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf())).rejects.toThrow('store down')
    expect(w.store.objects.size).toBe(0)
    expect(await rowsOn(w.note.id)).toEqual([])
  })

  it('refuses a file on a type that takes none, such as a Person', async () => {
    const w = await world('att-person')

    expect(await w.attachments.upload(w.t.directoryOwner, w.t.directory.slug, w.t.person.id, pdf())).toMatchObject({ refusal: 'attachments_not_accepted' })
    expect(w.store.objects.size).toBe(0)
  })

  it('records the key an upload came through', async () => {
    const w = await world('att-key')
    const created = okValue(await testApiKeyService(database.db).createMine(w.t.editor, { name: 'Upload key', role: 'editor' }))
    const keyCaller = { actor: { kind: 'api_key', key: { keyId: created.key.id, accountId: w.t.editor.actor.account.id, role: 'editor' } }, surface: 'api' } as const
    const uploaded = okValue(await w.attachments.upload(keyCaller, w.t.workspace.slug, w.note.id, pdf()))
    const [row] = await database.db.select().from(attachment).where(eq(attachment.id, uploaded.id))

    expect(row).toMatchObject({ actorKind: 'api_key', actorAccountId: w.t.editor.actor.account.id, actorCredentialId: created.key.id, surface: 'api' })
    expect(uploaded.uploader.name).toBe(w.t.editor.actor.account.name)
  })
})

describe('listing and downloading', () => {
  it('lets every member read, oldest first, and keeps the bytes the same', async () => {
    const w = await world('att-read')
    const first = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf({ fileName: 'first.pdf' })))
    okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf({ fileName: 'second.pdf' })))

    for (const reader of [w.t.owner, w.t.editor, w.t.viewer]) {
      const listed = okValue(await w.attachments.list(reader, w.t.workspace.slug, w.note.id))

      expect(listed.attachments.map((item) => item.fileName)).toEqual(['first.pdf', 'second.pdf'])
      expect(listed.truncated).toBe(false)
    }

    const download = okValue(await w.attachments.download(w.t.viewer, w.t.workspace.slug, w.note.id, first.id))

    expect(new TextDecoder().decode(await buffer(download.object.body))).toBe('%PDF-1.7 test contract')
    expect(download.object.contentLength).toBe(22)
    expect(download.attachment.fileName).toBe('first.pdf')
  })

  it('answers not_found to a stranger, and for an attachment on another record', async () => {
    const w = await world('att-read-stranger')
    const stranger = await recordCaller(database.db, 'att-read-stranger-person')
    const uploaded = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))
    const second = okValue(await w.records.create(w.t.editor, w.t.workspace.slug, testNote(w.t, { title: 'Second', status: 'published' })))

    expect(await w.attachments.list(stranger, w.t.workspace.slug, w.note.id)).toMatchObject({ refusal: 'not_found' })
    expect(await w.attachments.download(stranger, w.t.workspace.slug, w.note.id, uploaded.id)).toMatchObject({ refusal: 'not_found' })
    expect(await w.attachments.download(w.t.editor, w.t.workspace.slug, second.id, uploaded.id)).toMatchObject({ refusal: 'not_found' })
  })

  it('keeps a draft’s attachments from viewers, as the draft itself is (ADR-0011)', async () => {
    const w = await world('att-draft')
    const draft = okValue(await w.records.create(w.t.editor, w.t.workspace.slug, testNote(w.t, { title: 'Draft', status: 'draft' })))
    const uploaded = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, draft.id, pdf()))

    expect(await w.attachments.list(w.t.viewer, w.t.workspace.slug, draft.id)).toMatchObject({ refusal: 'not_found' })
    expect(await w.attachments.download(w.t.viewer, w.t.workspace.slug, draft.id, uploaded.id)).toMatchObject({ refusal: 'not_found' })
    expect(okValue(await w.attachments.list(w.t.editor, w.t.workspace.slug, draft.id)).attachments).toHaveLength(1)
  })

  it('fails loudly when the row names an object the store does not have', async () => {
    const w = await world('att-missing')
    const uploaded = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))

    w.store.objects.clear()
    await expect(w.attachments.download(w.t.editor, w.t.workspace.slug, w.note.id, uploaded.id)).rejects.toThrow(/no object in the store/u)
  })

  it('answers not_found when the file is removed between reading its row and reading its bytes', async () => {
    const w = await world('att-download-race')
    const uploaded = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))
    const removing: ObjectStore = {
      ...w.store,
      get: async (key) => {
        okValue(await w.attachments.remove(w.t.editor, w.t.workspace.slug, w.note.id, uploaded.id))
        return w.store.get(key)
      },
    }

    expect(await serviceOver(removing).download(w.t.viewer, w.t.workspace.slug, w.note.id, uploaded.id)).toMatchObject({ refusal: 'not_found' })
  })
})

describe('deleting', () => {
  it('removes the row and the object, with an audit entry, for editors and owners only', async () => {
    const w = await world('att-delete')
    const uploaded = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))

    expect(await w.attachments.remove(w.t.viewer, w.t.workspace.slug, w.note.id, uploaded.id)).toMatchObject({ refusal: 'forbidden' })
    okValue(await w.attachments.remove(w.t.owner, w.t.workspace.slug, w.note.id, uploaded.id))
    expect(w.store.objects.size).toBe(0)
    expect((await auditEntriesAbout(database.db, uploaded.id)).map((entry) => entry.action)).toEqual(['attachment.uploaded', 'attachment.deleted'])
    expect(await w.attachments.remove(w.t.owner, w.t.workspace.slug, w.note.id, uploaded.id)).toMatchObject({ refusal: 'not_found' })
  })

  it('refuses on an archived record', async () => {
    const w = await world('att-delete-archived')
    const uploaded = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))

    okValue(await w.records.archive(w.t.editor, w.t.workspace.slug, w.note.id, { expectedRevision: w.note.revision }))
    expect(await w.attachments.remove(w.t.editor, w.t.workspace.slug, w.note.id, uploaded.id)).toMatchObject({ refusal: 'archived' })
    expect(w.store.objects.size).toBe(1)
  })

  it('still deletes the row when the object delete fails, leaving the object to the sweep', async () => {
    const w = await world('att-delete-fail')
    const uploaded = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))

    w.store.failNext('delete', new Error('store unavailable'))
    okValue(await w.attachments.remove(w.t.editor, w.t.workspace.slug, w.note.id, uploaded.id))
    expect(await database.db.select().from(attachment).where(eq(attachment.id, uploaded.id))).toEqual([])
    expect(w.store.objects.size).toBe(1)
  })
})

describe('the orphan sweep', () => {
  it('deletes old objects no row names, keeps young ones and named ones, and runs again safely', async () => {
    let clock = Date.now() - ATTACHMENT_ORPHAN_GRACE_MS - 60_000
    const now = () => new Date(clock)
    const w = await world('att-sweep', now)
    const kept = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))
    const keptKey = attachmentStorageKey(w.t.workspace.id, w.note.id, kept.id)
    const orphanKey = attachmentStorageKey(w.t.workspace.id, w.note.id, 'old-orphan')

    await w.store.put(orphanKey, { body: new Uint8Array([1]), contentLength: 1, contentType: UNKNOWN_CONTENT_TYPE })
    clock = Date.now()
    const youngKey = attachmentStorageKey(w.t.workspace.id, w.note.id, 'young-orphan')

    await w.store.put(youngKey, { body: new Uint8Array([1]), contentLength: 1, contentType: UNKNOWN_CONTENT_TYPE })
    const sweep = () => sweepAttachmentOrphans({ db: database.db, store: w.store, logger: silentLogger, now: () => new Date() })

    expect(await sweep()).toEqual({ checked: 2, deleted: 1, failed: 0 })
    expect([...w.store.objects.keys()].sort()).toEqual([keptKey, youngKey].sort())
    expect(await sweep()).toEqual({ checked: 1, deleted: 0, failed: 0 })
  })

  it('removes the objects of a hard-deleted record, whose rows went by cascade', async () => {
    let clock = Date.now() - ATTACHMENT_ORPHAN_GRACE_MS - 60_000
    const w = await world('att-hard-delete', () => new Date(clock))
    const uploaded = okValue(await w.attachments.upload(w.t.editor, w.t.workspace.slug, w.note.id, pdf()))
    const archived = okValue(await w.records.archive(w.t.editor, w.t.workspace.slug, w.note.id, { expectedRevision: w.note.revision }))

    await grantPlatformAdmin(database.db, w.t.owner.actor.account.id)
    okValue(await w.records.hardDelete(w.t.owner, w.note.id, { expectedRevision: archived.revision }))
    expect(await database.db.select().from(attachment).where(eq(attachment.id, uploaded.id))).toEqual([])
    expect(w.store.objects.size).toBe(1)

    clock = Date.now()
    const result = await sweepAttachmentOrphans({ db: database.db, store: w.store, logger: silentLogger, now: () => new Date() })

    expect(result.deleted).toBe(1)
    expect(w.store.objects.size).toBe(0)
  })

  it('counts a failed object delete and goes on', async () => {
    const w = await world('att-sweep-fail', () => new Date(Date.now() - ATTACHMENT_ORPHAN_GRACE_MS - 60_000))

    await w.store.put(attachmentStorageKey(w.t.workspace.id, w.note.id, 'a'), { body: new Uint8Array([1]), contentLength: 1, contentType: UNKNOWN_CONTENT_TYPE })
    await w.store.put(attachmentStorageKey(w.t.workspace.id, w.note.id, 'b'), { body: new Uint8Array([1]), contentLength: 1, contentType: UNKNOWN_CONTENT_TYPE })
    w.store.failNext('delete', new Error('store unavailable'))

    expect(await sweepAttachmentOrphans({ db: database.db, store: w.store, logger: silentLogger, now: () => new Date() })).toEqual({ checked: 2, deleted: 1, failed: 1 })
  })
})

describe('the name and type rules', () => {
  it('normalises names and types, and stores an unknown type as application/octet-stream', () => {
    expect(checkFileName('  Café.pdf ')).toEqual({ kind: 'ok', value: 'Café.pdf' })
    expect(checkFileName('..').kind).toBe('refused')
    expect(checkContentType('')).toEqual({ kind: 'ok', value: UNKNOWN_CONTENT_TYPE })
    expect(checkContentType('Text/Plain; charset=UTF-8')).toEqual({ kind: 'ok', value: 'text/plain' })
    expect(checkContentType('application/vnd.openxmlformats-officedocument.wordprocessingml.document').kind).toBe('ok')
    expect(checkContentType('text/plain\u0000').kind).toBe('refused')
  })
})
