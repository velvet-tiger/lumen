import { randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'

import { createMemoryObjectStore } from '../storage/memoryObjectStore.ts'
import type { MemoryObjectStore } from '../storage/memoryObjectStore.ts'
import { createTestApp, noRateLimits, testApiKeyService, testAuthConfig, testRateLimits } from '../testing/auth.ts'
import type { RateLimiting } from '../rateLimit/rateLimitRefusal.ts'
import type { ObjectStore } from '../storage/objectStore.ts'
import { attachment } from '../db/schema/index.ts'
import { CREDENTIAL_RATE_LIMITS } from '../rateLimit/credentialLimiter.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { silentLogger } from '../testing/logger.ts'
import { recordCaller, testRecordTypes } from '../testing/records.ts'
import { addMembership, as, createTestWorkspace, ensureDirectoryWorkspace, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'
import { contentDisposition, isAttachmentPath, MAX_CONCURRENT_UPLOADS, MAX_UPLOADS_PER_CALLER, MULTIPART_OVERHEAD_BYTES } from './attachments.ts'
import { ATTACHMENTS_LIST_MAX } from '../services/attachments.ts'
import { RECORD_REQUEST_MAX_BYTES } from './records.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

afterEach(() => {
  vi.unstubAllGlobals()
})

/** A small limit, so a test of it sends little. */
const MAX_BYTES = 2_048

const attachmentSchema = z
  .object({
    id: z.string(),
    recordId: z.string(),
    fileName: z.string(),
    contentType: z.string(),
    sizeBytes: z.number(),
    sha256: z.string(),
    createdAt: z.string(),
    uploader: z.object({ kind: z.string(), accountId: z.string().nullable(), name: z.string().nullable() }).strict(),
  })
  .strict()
const uploadedSchema = z.object({ attachment: attachmentSchema }).strict()
const listSchema = z.object({ attachments: z.array(attachmentSchema), truncated: z.boolean(), maxBytes: z.number().int().positive() }).strict()
const createdRecordSchema = z.object({ record: z.object({ id: z.string() }) })

interface World {
  readonly app: Hono
  readonly store: MemoryObjectStore
  readonly workspace: TestWorkspace
  readonly editor: SignedInPerson
  readonly viewer: SignedInPerson
  readonly stranger: SignedInPerson
  readonly directoryOwner: SignedInPerson
  readonly directorySlug: string
  readonly personId: string
  readonly noteId: string
}

function attachmentsPath(slug: string, recordId: string, suffix = ''): string {
  return `/v1/workspaces/${slug}/records/${recordId}/attachments${suffix}`
}

interface WorldOptions {
  /** Wraps the world's memory store, such as to hold uploads open. */
  readonly storeOver?: (store: MemoryObjectStore) => ObjectStore
  readonly rateLimits?: RateLimiting
  readonly uploadReadTimeoutMs?: number
}

async function world(label: string, maxBytes: number = MAX_BYTES, options: WorldOptions = {}): Promise<World> {
  const store = createMemoryObjectStore()
  const app = createTestApp(database.db, silentLogger, testAuthConfig, testRecordTypes, options.rateLimits ?? noRateLimits, () => new Date(), {
    store: options.storeOver === undefined ? store : options.storeOver(store),
    maxBytes,
    ...(options.uploadReadTimeoutMs === undefined ? {} : { uploadReadTimeoutMs: options.uploadReadTimeoutMs }),
  })
  const editor = await signInPerson(database.db, app, `${label}-editor`)
  const viewer = await signInPerson(database.db, app, `${label}-viewer`)
  const stranger = await signInPerson(database.db, app, `${label}-stranger`)
  const directoryOwner = await signInPerson(database.db, app, `${label}-directory-owner`)
  const workspace = await createTestWorkspace(database.db, label)
  const directory = await ensureDirectoryWorkspace(database.db)

  // The workspace needs an owner before anyone else joins; the editor of these tests is it.
  await addMembership(database.db, workspace.id, editor.accountId, 'owner')
  await addMembership(database.db, workspace.id, viewer.accountId, 'viewer')
  await addMembership(database.db, directory.id, directoryOwner.accountId, 'owner')

  const person = await app.request(
    `/v1/workspaces/${directory.slug}/records`,
    as(directoryOwner, { method: 'POST', body: { type: 'person', title: `Owner ${label}`, slug: `owner-${randomUUID()}`, status: 'current', body: '', fields: { role: 'Engineer' } } }),
  )
  const personId = createdRecordSchema.parse(await person.json()).record.id
  const note = await app.request(
    `/v1/workspaces/${workspace.slug}/records`,
    as(editor, { method: 'POST', body: { type: 'test_note', title: 'Supplier contract', status: 'published', ownerId: personId, body: '', fields: { topic: 'contracts' }, classification: 'internal' } }),
  )

  expect(note.status, await note.clone().text()).toBe(201)
  return {
    app,
    store,
    workspace,
    editor,
    viewer,
    stranger,
    directoryOwner,
    directorySlug: directory.slug,
    personId,
    noteId: createdRecordSchema.parse(await note.json()).record.id,
  }
}

/** A multipart upload as a browser on Lumen sends it, with the session cookie. */
function upload(person: SignedInPerson, file: File, origin: string = testAuthConfig.url): RequestInit {
  const form = new FormData()

  form.append('file', file)
  return { method: 'POST', body: form, headers: { cookie: person.cookie, origin } }
}

function pdfFile(name = 'Contract.pdf', bytes = '%PDF-1.7 contract'): File {
  return new File([bytes], name, { type: 'application/pdf' })
}

async function uploadOk(w: World, file: File): Promise<z.infer<typeof attachmentSchema>> {
  const response = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), upload(w.editor, file))

  expect(response.status, await response.clone().text()).toBe(201)
  return uploadedSchema.parse(await response.json()).attachment
}

describe('attachment routes without a session', () => {
  it('answer 401', async () => {
    const w = await world('att-route-signed-out')

    for (const method of ['GET', 'POST']) {
      expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), { method })).status).toBe(401)
    }

    for (const method of ['GET', 'DELETE']) {
      expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId, `/${randomUUID()}`), { method })).status).toBe(401)
    }
  })
})

describe('uploading, listing, downloading and deleting', () => {
  it('stores a PDF, lists it privately, serves it as a download with safe headers, and deletes it', async () => {
    const w = await world('att-route-basic')
    const uploaded = await uploadOk(w, pdfFile())

    expect(uploaded).toMatchObject({ fileName: 'Contract.pdf', contentType: 'application/pdf', sizeBytes: 17, uploader: { kind: 'account', accountId: w.editor.accountId } })

    const listed = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), as(w.viewer))

    expect(listed.status).toBe(200)
    expect(listed.headers.get('cache-control')).toBe('private, no-store')
    const list = listSchema.parse(await listed.json())
    expect(list.attachments.map((item) => item.id)).toEqual([uploaded.id])
    expect(list.maxBytes).toBe(MAX_BYTES)

    const downloaded = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId, `/${uploaded.id}`), as(w.viewer))

    expect(downloaded.status).toBe(200)
    expect(Object.fromEntries(['content-type', 'content-disposition', 'content-length', 'x-content-type-options', 'content-security-policy', 'cache-control'].map((name) => [name, downloaded.headers.get(name)]))).toEqual({
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="Contract.pdf"; filename*=UTF-8''Contract.pdf`,
      'content-length': '17',
      'x-content-type-options': 'nosniff',
      'content-security-policy': "sandbox; default-src 'none'",
      'cache-control': 'private, no-store',
    })
    expect(await downloaded.text()).toBe('%PDF-1.7 contract')

    const deleted = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId, `/${uploaded.id}`), as(w.editor, { method: 'DELETE' }))

    expect(deleted.status).toBe(204)
    expect(w.store.objects.size).toBe(0)
    expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId, `/${uploaded.id}`), as(w.viewer))).status).toBe(404)
  })

  it('serves PNG, JPEG, GIF and WebP inline with their type, and SVG and HTML only as downloads', async () => {
    const w = await world('att-route-inline')

    for (const [name, type, disposition, served] of [
      ['pasted.png', 'image/png', 'inline', 'image/png'],
      ['photo.jpg', 'image/jpeg', 'inline', 'image/jpeg'],
      ['moving.gif', 'image/gif', 'inline', 'image/gif'],
      ['picture.webp', 'image/webp', 'inline', 'image/webp'],
      ['drawing.svg', 'image/svg+xml', 'attachment', 'application/octet-stream'],
      ['page.html', 'text/html', 'attachment', 'application/octet-stream'],
    ] as const) {
      const uploaded = await uploadOk(w, new File(['bytes'], name, { type }))
      const downloaded = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId, `/${uploaded.id}`), as(w.viewer))

      expect(uploaded.contentType).toBe(type)
      expect(downloaded.headers.get('content-type'), name).toBe(served)
      expect(downloaded.headers.get('content-disposition')?.startsWith(`${disposition};`), name).toBe(true)
      expect(downloaded.headers.get('x-content-type-options')).toBe('nosniff')
    }
  })

  it('encodes a file name outside ASCII for Content-Disposition', () => {
    expect(contentDisposition('attachment', 'Résumé "final" (2).pdf')).toBe(`attachment; filename="R_sum_ _final_ (2).pdf"; filename*=UTF-8''R%C3%A9sum%C3%A9%20%22final%22%20%282%29.pdf`)
  })

  it('lets a viewer read but not write, and answers 404 to someone outside the workspace', async () => {
    const w = await world('att-route-roles')
    const uploaded = await uploadOk(w, pdfFile())

    const viewerUpload = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), upload(w.viewer, pdfFile()))

    expect(viewerUpload.status).toBe(403)
    expect(await viewerUpload.json()).toEqual({ error: 'forbidden' })
    expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId, `/${uploaded.id}`), as(w.viewer, { method: 'DELETE' }))).status).toBe(403)

    for (const path of [attachmentsPath(w.workspace.slug, w.noteId), attachmentsPath(w.workspace.slug, w.noteId, `/${uploaded.id}`)]) {
      const response = await w.app.request(path, as(w.stranger))

      expect(response.status).toBe(404)
      expect(await response.json()).toEqual({ error: 'not_found' })
    }

    expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId, '/bad%00id'), as(w.editor))).status).toBe(404)
    expect((await w.app.request(attachmentsPath(w.workspace.slug, 'bad%00id'), as(w.editor))).status).toBe(404)
  })

  it('refuses an upload from another origin with the session cookie', async () => {
    const w = await world('att-route-origin')
    const response = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), upload(w.editor, pdfFile(), 'https://elsewhere.example'))

    expect(response.status).toBe(403)
    expect(w.store.objects.size).toBe(0)
  })

  it('takes an upload with an API key, recorded on the api surface', async () => {
    const w = await world('att-route-key')
    const owner = await recordCaller(database.db, 'att-route-key-owner')

    await addMembership(database.db, w.workspace.id, owner.actor.account.id, 'owner')
    const created = await testApiKeyService(database.db).createMine(owner, { name: 'Contracts', role: 'editor' })

    if (created.kind !== 'ok') {
      throw new Error('The key was not created')
    }

    const form = new FormData()

    form.append('file', pdfFile())
    const response = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), { method: 'POST', body: form, headers: { authorization: `Bearer ${created.value.secret}` } })

    expect(response.status, await response.clone().text()).toBe(201)
    expect(uploadedSchema.parse(await response.json()).attachment.uploader).toMatchObject({ kind: 'api_key', accountId: owner.actor.account.id })
  })
})

describe('upload limits and shape', () => {
  it('answers 413 to a file over the limit, whether the body limit or the service catches it', async () => {
    const w = await world('att-route-limit')
    const justOver = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), upload(w.editor, pdfFile('big.pdf', 'x'.repeat(MAX_BYTES + 1))))

    expect(justOver.status).toBe(413)
    expect(await justOver.json()).toMatchObject({ error: 'too_large' })

    const farOver = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), upload(w.editor, pdfFile('huge.pdf', 'x'.repeat(MAX_BYTES + MULTIPART_OVERHEAD_BYTES + 1))))

    expect(farOver.status).toBe(413)
    expect(await farOver.json()).toMatchObject({ error: 'too_large' })
    expect(w.store.objects.size).toBe(0)

    await uploadOk(w, pdfFile('exact.pdf', 'x'.repeat(MAX_BYTES)))
  })

  it('takes a file larger than the record routes’ own body limit, which sits on the same paths', async () => {
    const w = await world('att-route-large', RECORD_REQUEST_MAX_BYTES * 2)
    const uploaded = await uploadOk(w, new File([new Uint8Array(RECORD_REQUEST_MAX_BYTES + 1)], 'large.bin', { type: 'application/octet-stream' }))

    expect(uploaded.sizeBytes).toBe(RECORD_REQUEST_MAX_BYTES + 1)
    expect(isAttachmentPath(`/v1/workspaces/${w.workspace.slug}/records/${w.noteId}/attachments`)).toBe(true)
    expect(isAttachmentPath(`/v1/workspaces/${w.workspace.slug}/records/${w.noteId}/links`)).toBe(false)
  })

  it('answers 400 to a body that is not multipart, or has no file or another field', async () => {
    const w = await world('att-route-shape')
    const json = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), as(w.editor, { method: 'POST', body: { file: 'x' } }))

    expect(json.status).toBe(400)
    expect(await json.json()).toEqual({ error: 'invalid_request' })

    const extra = new FormData()

    extra.append('file', pdfFile())
    extra.append('note', 'extra')
    expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), { method: 'POST', body: extra, headers: { cookie: w.editor.cookie, origin: testAuthConfig.url } })).status).toBe(400)

    const text = new FormData()

    text.append('file', 'not a file')
    expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), { method: 'POST', body: text, headers: { cookie: w.editor.cookie, origin: testAuthConfig.url } })).status).toBe(400)

    const badName = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), upload(w.editor, pdfFile('tab\there.pdf')))

    expect(badName.status).toBe(400)
    expect(await badName.json()).toMatchObject({ error: 'invalid_input', issues: [{ path: 'fileName' }] })
  })
})

describe('more upload rules (VEL-530 review)', () => {
  it('answers 400, not 500, to a body that claims multipart but is broken', async () => {
    const w = await world('att-route-broken')
    const response = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), {
      method: 'POST',
      body: '--not-the-boundary\r\nContent-Disposition: form-data; name="file"\r\n\r\nno end',
      headers: { cookie: w.editor.cookie, origin: testAuthConfig.url, 'content-type': 'multipart/form-data; boundary=expected' },
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ error: 'invalid_request' })
  })

  it('refuses an upload with a viewer-role API key', async () => {
    const w = await world('att-route-viewer-key')
    const owner = await recordCaller(database.db, 'att-route-viewer-key-owner')

    await addMembership(database.db, w.workspace.id, owner.actor.account.id, 'owner')
    const created = await testApiKeyService(database.db).createMine(owner, { name: 'Reader', role: 'viewer' })

    if (created.kind !== 'ok') {
      throw new Error('The key was not created')
    }

    const form = new FormData()

    form.append('file', pdfFile())
    const response = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), { method: 'POST', body: form, headers: { authorization: `Bearer ${created.value.secret}` } })

    expect(response.status).toBe(403)
    expect(await response.json()).toEqual({ error: 'forbidden' })
    expect(w.store.objects.size).toBe(0)
  })

  it('counts an upload against the write limit', async () => {
    // The editor spends one write making the note in world(), so two allows one upload.
    const limits = { ...CREDENTIAL_RATE_LIMITS, account: { requests: 100, writes: 2 } }
    const w = await world('att-route-limited', MAX_BYTES, { rateLimits: testRateLimits(database.db, limits) })

    await uploadOk(w, pdfFile())
    const second = await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), upload(w.editor, pdfFile()))

    expect(second.status).toBe(429)
    expect(await second.json()).toMatchObject({ error: 'rate_limited' })
    expect(w.store.objects.size).toBe(1)
  })

  it('lists and downloads on an archived record, and refuses a change there', async () => {
    const w = await world('att-route-archived')
    const uploaded = await uploadOk(w, pdfFile())
    const archived = await w.app.request(`/v1/workspaces/${w.workspace.slug}/records/${w.noteId}/archive`, as(w.editor, { method: 'POST', headers: { 'if-match': '"1"' } }))

    expect(archived.status, await archived.clone().text()).toBe(200)
    expect(listSchema.parse(await (await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), as(w.viewer))).json()).attachments).toHaveLength(1)
    expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId, `/${uploaded.id}`), as(w.viewer))).status).toBe(200)
    expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), upload(w.editor, pdfFile()))).status).toBe(409)
    expect((await w.app.request(attachmentsPath(w.workspace.slug, w.noteId, `/${uploaded.id}`), as(w.editor, { method: 'DELETE' }))).status).toBe(409)
  })

  it('says when the list is cut short', async () => {
    const w = await world('att-route-truncated')
    const [workspaceId, recordId] = [w.workspace.id, w.noteId]

    await database.db.insert(attachment).values(
      Array.from({ length: ATTACHMENTS_LIST_MAX + 1 }, (_, index) => ({
        id: `bulk-${w.noteId}-${index}`,
        workspaceId,
        recordId,
        fileName: `file-${index}.txt`,
        contentType: 'text/plain',
        sizeBytes: 1,
        sha256: '0'.repeat(64),
        storageKey: `attachments/${workspaceId}/${recordId}/bulk-${index}`,
        actorKind: 'operator' as const,
        actorAccountId: null,
        actorCredentialId: null,
        surface: 'cli' as const,
        createdAt: new Date(),
      })),
    )

    const list = listSchema.parse(await (await w.app.request(attachmentsPath(w.workspace.slug, w.noteId), as(w.viewer))).json())

    expect(list.attachments).toHaveLength(ATTACHMENTS_LIST_MAX)
    expect(list.truncated).toBe(true)
  })

  it('answers 429 uploads_busy while every upload slot is taken, and takes uploads again after', async () => {
    const gate = heldUploads()
    const w = await world('att-route-busy', MAX_BYTES, { storeOver: gate.storeOver })
    const writers = [w.editor, w.editor, ...(await extraEditors(w, 'att-route-busy', 2)).flatMap((person) => [person])]
    const path = attachmentsPath(w.workspace.slug, w.noteId)
    const pending = writers.map((person) => w.app.request(path, upload(person, pdfFile())))

    expect(writers).toHaveLength(MAX_CONCURRENT_UPLOADS)
    await vi.waitFor(() => expect(gate.held).toHaveLength(MAX_CONCURRENT_UPLOADS))
    const [fifth] = await extraEditors(w, 'att-route-busy-fifth', 1)
    const busy = await w.app.request(path, upload(fifth!, pdfFile()))

    expect(busy.status).toBe(429)
    expect(busy.headers.get('retry-after')).toBe('5')
    expect(await busy.json()).toEqual({ error: 'uploads_busy' })

    gate.releaseAll()
    expect((await Promise.all(pending)).map((response) => response.status)).toEqual(Array.from({ length: MAX_CONCURRENT_UPLOADS }, () => 201))
    const after = w.app.request(path, upload(fifth!, pdfFile()))

    await vi.waitFor(() => expect(gate.held).toHaveLength(1))
    gate.releaseAll()
    expect((await after).status).toBe(201)
  })

  it('lets one caller run at most MAX_UPLOADS_PER_CALLER uploads, and others carry on', async () => {
    const gate = heldUploads()
    const w = await world('att-route-per-caller', MAX_BYTES, { storeOver: gate.storeOver })
    const [other] = await extraEditors(w, 'att-route-per-caller', 1)
    const path = attachmentsPath(w.workspace.slug, w.noteId)
    const mine = Array.from({ length: MAX_UPLOADS_PER_CALLER }, () => w.app.request(path, upload(w.editor, pdfFile())))

    await vi.waitFor(() => expect(gate.held).toHaveLength(MAX_UPLOADS_PER_CALLER))
    const refused = await w.app.request(path, upload(w.editor, pdfFile()))

    expect(refused.status).toBe(429)
    expect(refused.headers.get('retry-after')).toBe('5')
    expect(await refused.json()).toEqual({ error: 'too_many_uploads' })

    const theirs = w.app.request(path, upload(other!, pdfFile()))

    await vi.waitFor(() => expect(gate.held).toHaveLength(MAX_UPLOADS_PER_CALLER + 1))
    gate.releaseAll()
    expect((await Promise.all([...mine, theirs])).map((response) => response.status)).toEqual(Array.from({ length: MAX_UPLOADS_PER_CALLER + 1 }, () => 201))
  })

  it('refuses a viewer, a non-member and a Person record before taking a slot, even when every slot is taken', async () => {
    const gate = heldUploads()
    const w = await world('att-route-precheck', MAX_BYTES, { storeOver: gate.storeOver })
    const writers = [w.editor, w.editor, ...(await extraEditors(w, 'att-route-precheck', 1)).flatMap((person) => [person, person])]
    const path = attachmentsPath(w.workspace.slug, w.noteId)
    const pending = writers.map((person) => w.app.request(path, upload(person, pdfFile())))

    await vi.waitFor(() => expect(gate.held).toHaveLength(MAX_CONCURRENT_UPLOADS))

    const viewer = await w.app.request(path, upload(w.viewer, pdfFile()))
    const stranger = await w.app.request(path, upload(w.stranger, pdfFile()))
    const person = await w.app.request(attachmentsPath(w.directorySlug, w.personId), upload(w.directoryOwner, pdfFile()))

    expect([viewer.status, stranger.status, person.status]).toEqual([403, 404, 409])
    expect(await viewer.json()).toEqual({ error: 'forbidden' })
    expect(await stranger.json()).toEqual({ error: 'not_found' })
    expect(await person.json()).toEqual({ error: 'attachments_not_accepted' })

    gate.releaseAll()
    expect((await Promise.all(pending)).map((response) => response.status)).toEqual(Array.from({ length: MAX_CONCURRENT_UPLOADS }, () => 201))
  })

  it('answers 408 upload_timeout to a body that does not arrive in time, and frees its slot', async () => {
    const w = await world('att-route-timeout', MAX_BYTES, { uploadReadTimeoutMs: 50 })
    const path = attachmentsPath(w.workspace.slug, w.noteId)
    const stalled = await Promise.all(Array.from({ length: MAX_UPLOADS_PER_CALLER }, () => w.app.request(path, stalledUpload(w.editor))))

    for (const response of stalled) {
      expect(response.status).toBe(408)
      expect(await response.json()).toEqual({ error: 'upload_timeout' })
    }

    expect(w.store.objects.size).toBe(0)
    // Both of the editor's slots were given back, so this one is not refused too_many_uploads.
    await uploadOk(w, pdfFile())
  })

  it('answers 413 to a body with no Content-Length once it passes the limit, and frees its slot', async () => {
    const w = await world('att-route-chunked')
    const path = attachmentsPath(w.workspace.slug, w.noteId)
    const boundary = 'chunked-boundary'
    const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Big.pdf"\r\nContent-Type: application/pdf\r\n\r\n`
    const filler = new Uint8Array(MULTIPART_OVERHEAD_BYTES)
    let sent = 0
    // Never ends by itself: only the route's limit stops it.
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => controller.enqueue(new TextEncoder().encode(head)),
      pull: (controller) => {
        sent += filler.byteLength
        controller.enqueue(filler)
      },
    })
    const response = await w.app.request(path, {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { cookie: w.editor.cookie, origin: testAuthConfig.url, 'content-type': `multipart/form-data; boundary=${boundary}` },
    })

    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ error: 'too_large' })
    expect(sent).toBeLessThan(MAX_BYTES + 4 * MULTIPART_OVERHEAD_BYTES)
    expect(w.store.objects.size).toBe(0)
    await uploadOk(w, pdfFile())
    await uploadOk(w, pdfFile())
  })
})

/** A store whose puts wait until the test lets them go, to hold uploads open. */
function heldUploads(): { readonly held: (() => void)[]; readonly storeOver: (store: MemoryObjectStore) => ObjectStore; readonly releaseAll: () => void } {
  const held: (() => void)[] = []

  return {
    held,
    storeOver: (store) => ({
      ...store,
      put: async (key, input) => {
        await new Promise<void>((resolve) => held.push(resolve))
        await store.put(key, input)
      },
    }),
    releaseAll: () => {
      for (const release of held.splice(0)) {
        release()
      }
    },
  }
}

/** More signed-in editors of the world's workspace. */
async function extraEditors(w: World, label: string, count: number): Promise<SignedInPerson[]> {
  const people: SignedInPerson[] = []

  for (let index = 0; index < count; index += 1) {
    const person = await signInPerson(database.db, w.app, `${label}-extra-${index}`)

    await addMembership(database.db, w.workspace.id, person.accountId, 'editor')
    people.push(person)
  }

  return people
}

/** A multipart upload whose body starts and then stops arriving, never ending. */
function stalledUpload(person: SignedInPerson): RequestInit {
  const boundary = 'stalled-boundary'
  const start = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="Slow.pdf"\r\nContent-Type: application/pdf\r\n\r\n%PDF-1.7 the first part`
  const body = new ReadableStream<Uint8Array>({
    start: (controller) => {
      controller.enqueue(new TextEncoder().encode(start))
    },
  })

  return {
    method: 'POST',
    body,
    duplex: 'half',
    headers: { cookie: person.cookie, origin: testAuthConfig.url, 'content-type': `multipart/form-data; boundary=${boundary}` },
  }
}
