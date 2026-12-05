import { Readable } from 'node:stream'

import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'

import type { Actor } from '../actor.ts'
import { credentialOf } from '../rateLimit/rateLimitRefusal.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import type { AttachmentRefusal, AttachmentService, AttachmentView } from '../services/attachments.ts'
import type { RecordCaller } from '../services/records.ts'
import { requireCaller, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, requireSameOriginForCookies, slugSchema } from './requestRules.ts'
import { WORKSPACES_PATH } from './workspaces.ts'

/**
 * Attachment routes: thin adapters over `services/attachments.ts` (VEL-530,
 * ADR-0023).
 *
 *   GET    /v1/workspaces/:slug/records/:id/attachments                  the record's attachments, oldest first, with the size limit
 *   POST   /v1/workspaces/:slug/records/:id/attachments                  upload one file: multipart/form-data, one `file` field
 *   GET    /v1/workspaces/:slug/records/:id/attachments/:attachmentId    download the file
 *   DELETE /v1/workspaces/:slug/records/:id/attachments/:attachmentId    remove it
 *
 * Like the record routes: a session cookie or an API key, and a change made
 * with the cookie must come from Lumen's origin. A workspace, record or
 * attachment the caller cannot reach answers 404, like one that does not
 * exist. Uploads and deletes count as writes against the rate limits.
 *
 * An upload is buffered whole in memory before it is stored: the multipart
 * parser holds the body, and the file's bytes are read from it once. So an
 * upload takes a slot before its body is read:
 *
 * - The record is checked first (reachable, writable, its type takes files,
 *   not archived), so a caller who may not upload never takes a slot.
 * - Each process runs at most MAX_CONCURRENT_UPLOADS at once (429
 *   `uploads_busy` past that), and each credential at most
 *   MAX_UPLOADS_PER_CALLER (429 `too_many_uploads`), so one caller cannot take
 *   them all. Both say `Retry-After`.
 * - A body not read within the time limit, 60 seconds unless a test passes
 *   another, is cancelled and answers 408 `upload_timeout`, which frees its
 *   slot, so a slow sender cannot hold one.
 *
 * Downloads are served by Lumen, never from the bucket, so the record's
 * permissions decide who gets the file. Every download says
 * `X-Content-Type-Options: nosniff` and a sandboxing Content-Security-Policy,
 * and is never cached outside the browser. A PNG, JPEG, GIF or WebP image is
 * served inline with its type, so the record page can show it. Every other
 * file, SVG included, is served as `application/octet-stream` with
 * `Content-Disposition: attachment`: the browser saves it and never renders
 * it in Lumen's origin. The stored type stays in the list.
 */

const ATTACHMENTS_PATH = `${WORKSPACES_PATH}/:slug/records/:id/attachments`

/** An attachment path: the list and upload, or one attachment. The record routes leave these bodies to this file's limit. */
const ATTACHMENT_PATH_PATTERN = new RegExp(`^${WORKSPACES_PATH}/[^/]+/records/[^/]+/attachments(?:/[^/]+)?/?$`, 'u')

/** True for a path the attachment routes serve. Pure. */
export function isAttachmentPath(path: string): boolean {
  return ATTACHMENT_PATH_PATTERN.test(path)
}

/** Room for the multipart boundaries and part headers around the one file, past the file limit. */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024

/** Image types a browser may show inline from Lumen's origin. Never SVG, which can carry script. */
export const INLINE_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** What every other download is served as, whatever its stored type. */
const DOWNLOAD_CONTENT_TYPE = 'application/octet-stream'

export interface AttachmentRouteDependencies extends SessionCheckDependencies {
  readonly attachments: AttachmentService
  /** The largest file, in bytes (ATTACHMENT_MAX_BYTES). The request body may be this plus MULTIPART_OVERHEAD_BYTES. */
  readonly maxBytes: number
  /** The public origin. Changes made with a session cookie must come from it. */
  readonly publicOrigin: string
  /** Milliseconds an upload's body may take to arrive. Left out: UPLOAD_READ_TIMEOUT_MS. Tests pass a short one. */
  readonly uploadReadTimeoutMs?: number
}

type Env = { Variables: SessionVariables }

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const ATTACHMENT_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  too_large: 413,
  archived: 409,
  attachments_not_accepted: 409,
} as const satisfies Record<AttachmentRefusal, number>

/** Codes the attachment routes answer with besides the service's refusals. Exported for the UI messages test. */
export const ATTACHMENT_ROUTE_ERRORS = ['invalid_request', 'uploads_busy', 'too_many_uploads', 'upload_timeout'] as const

/**
 * The most uploads one process handles at once. Each holds its whole file in
 * memory, so this and ATTACHMENT_MAX_BYTES bound what uploads can take.
 */
export const MAX_CONCURRENT_UPLOADS = 4

/** The most uploads one credential runs at once, so it cannot take every slot. */
export const MAX_UPLOADS_PER_CALLER = 2

/** How long an upload's body may take to arrive before it is cancelled. */
export const UPLOAD_READ_TIMEOUT_MS = 60_000

/** Seconds a client is asked to wait when it cannot take an upload slot. */
const UPLOADS_BUSY_RETRY_AFTER_SECONDS = 5

/** Why a slot was not given. */
export type SlotRefusal = 'uploads_busy' | 'too_many_uploads'

/** Counts the uploads in progress, in all and per caller. In process memory, like the rate limits (ADR-0017). */
export interface UploadSlots {
  /** Takes a slot for `caller`, or says why it cannot. */
  readonly take: (caller: string) => { readonly kind: 'taken' } | { readonly kind: 'refused'; readonly refusal: SlotRefusal }
  /** Gives back a slot `caller` took. */
  readonly release: (caller: string) => void
}

/** Upload slots: `limit` at once, at most `perCaller` of them for one caller. */
export function createUploadSlots(limit: number, perCaller: number): UploadSlots {
  let inUse = 0
  const byCaller = new Map<string, number>()

  return {
    take: (caller) => {
      const callerCount = byCaller.get(caller) ?? 0

      if (callerCount >= perCaller) {
        return { kind: 'refused', refusal: 'too_many_uploads' }
      }

      if (inUse >= limit) {
        return { kind: 'refused', refusal: 'uploads_busy' }
      }

      inUse += 1
      byCaller.set(caller, callerCount + 1)
      return { kind: 'taken' }
    },
    release: (caller) => {
      const callerCount = byCaller.get(caller) ?? 0

      if (callerCount === 0) {
        throw new Error('An upload slot was released that its caller had not taken')
      }

      inUse -= 1

      if (callerCount === 1) {
        // Dropped at zero, so the map holds only callers with an upload running.
        byCaller.delete(caller)
      } else {
        byCaller.set(caller, callerCount - 1)
      }
    },
  }
}

/** The key one caller's slots are counted under: the same credential the rate limits count. Ids only. */
function slotKeyOf(actor: Actor): string {
  const credential = credentialOf(actor)

  return JSON.stringify([credential.kind, credential.id])
}

function refusal(c: Context, reason: AttachmentRefusal, issues: readonly RecordIssue[] = []): Response {
  return c.json(issues.length === 0 ? { error: reason } : { error: reason, issues }, ATTACHMENT_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): RecordCaller {
  return { actor: c.get('actor'), surface: surfaceOf(c.get('credential')) }
}

export function attachmentJson(view: AttachmentView) {
  return {
    id: view.id,
    recordId: view.recordId,
    fileName: view.fileName,
    contentType: view.contentType,
    sizeBytes: view.sizeBytes,
    sha256: view.sha256,
    createdAt: view.createdAt.toISOString(),
    uploader: { kind: view.uploader.kind, accountId: view.uploader.accountId, name: view.uploader.name },
  }
}

type Target = { readonly kind: 'target'; readonly slug: string; readonly id: string } | { readonly kind: 'response'; readonly response: Response }

/** The workspace slug and record id from the path. A malformed one is 404, like a missing record. */
function recordTarget(c: Context): Target {
  const slug = slugSchema.safeParse(c.req.param('slug'))
  const id = idSchema.safeParse(c.req.param('id'))

  return slug.success && id.success ? { kind: 'target', slug: slug.data, id: id.data } : { kind: 'response', response: refusal(c, 'not_found') }
}

/** Files and lists are private to the people who can see the record: no shared cache keeps them, and the browser does not store them. */
const privateNoStore = createMiddleware(async (c, next) => {
  await next()
  c.header('Cache-Control', 'private, no-store')
})

/** The characters a quoted `filename` parameter can hold as is: printable ASCII less `"` and `\`. */
const PLAIN_FILE_NAME_CHARACTER = /[\x20-\x21\x23-\x5b\x5d-\x7e]/u

/**
 * A Content-Disposition value naming the file (RFC 6266). `filename` is an
 * ASCII stand-in, with every other character as `_`, for old clients.
 * `filename*` carries the real name in UTF-8, percent-encoded (RFC 5987). Pure.
 */
export function contentDisposition(disposition: 'inline' | 'attachment', fileName: string): string {
  const fallback = [...fileName].map((character) => (PLAIN_FILE_NAME_CHARACTER.test(character) ? character : '_')).join('')
  const encoded = encodeURIComponent(fileName).replace(/['()*]/gu, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)

  return `${disposition}; filename="${fallback}"; filename*=UTF-8''${encoded}`
}

type FileRead =
  | { readonly kind: 'file'; readonly file: File }
  | { readonly kind: 'invalid' }
  | { readonly kind: 'too_large' }
  | { readonly kind: 'timed_out' }

/** Why a guarded body was cut off. */
type CutOff = 'too_large' | 'timed_out'

interface GuardedBody {
  readonly stream: ReadableStream<Uint8Array>
  /** Ends the read: a pending read resolves as done, and the source is cancelled. */
  readonly cutOff: (reason: CutOff) => void
  /** Why the read was cut off, or null when it was not. */
  readonly cutOffReason: () => CutOff | null
}

/**
 * The request body, passed through a reader this route controls. The
 * platform's form parser locks the body it reads, so the size limit and the
 * deadline cancel this reader instead, which ends the parse. Bytes are
 * counted as they arrive, so a body with no Content-Length is stopped at the
 * limit too.
 */
function guardedBody(body: ReadableStream<Uint8Array>, maxBytes: number): GuardedBody {
  const reader = body.getReader()
  let reason: CutOff | null = null
  let size = 0
  const cutOff = (why: CutOff): void => {
    reason ??= why
    // A cancel that fails leaves nothing to undo: the read ends either way.
    reader.cancel(why).catch(() => undefined)
  }
  const stream = new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      const chunk = await reader.read()

      if (chunk.done || reason !== null) {
        controller.close()
        return
      }

      size += chunk.value.byteLength

      if (size > maxBytes) {
        cutOff('too_large')
        controller.close()
        return
      }

      controller.enqueue(chunk.value)
    },
    cancel: (why: unknown) => reader.cancel(why),
  })

  return { stream, cutOff, cutOffReason: () => reason }
}

interface ReadLimits {
  readonly maxBodyBytes: number
  readonly timeoutMs: number
}

/**
 * The one file in a multipart body. `invalid` when the body is not multipart
 * with exactly one `file` field holding a file. `too_large` when it passes
 * `maxBodyBytes`, and `timed_out` when it did not arrive within `timeoutMs`;
 * either way the read has been cancelled.
 */
async function readUploadedFile(c: Context, limits: ReadLimits): Promise<FileRead> {
  const contentType = c.req.header('content-type') ?? ''
  const body = c.req.raw.body

  if (!contentType.toLowerCase().startsWith('multipart/form-data') || body === null) {
    return { kind: 'invalid' }
  }

  const guarded = guardedBody(body, limits.maxBodyBytes)
  const timer = setTimeout(() => guarded.cutOff('timed_out'), limits.timeoutMs)
  let form: FormData

  try {
    form = await new Request(c.req.url, { method: 'POST', headers: c.req.raw.headers, body: guarded.stream, duplex: 'half' }).formData()
  } catch (error: unknown) {
    // The platform's form parser throws a TypeError for a body that is not valid multipart, a cut-off one included.
    if (error instanceof TypeError) {
      return { kind: guarded.cutOffReason() ?? 'invalid' }
    }

    throw error
  } finally {
    clearTimeout(timer)
  }

  const keys = [...new Set(form.keys())]
  const files = form.getAll('file')
  const file = files[0]

  return keys.length === 1 && files.length === 1 && file instanceof File ? { kind: 'file', file } : { kind: 'invalid' }
}

/** The body size the request declares, or 0 when it declares none or sends it chunked. The read counts bytes either way. */
function declaredLength(c: Context): number {
  const declared = c.req.header('content-length')

  if (declared === undefined || c.req.header('transfer-encoding') !== undefined) {
    return 0
  }

  const length = Number(declared)

  return Number.isSafeInteger(length) && length >= 0 ? length : 0
}

export function attachmentRoutes(dependencies: AttachmentRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { attachments } = dependencies
  const slots = createUploadSlots(MAX_CONCURRENT_UPLOADS, MAX_UPLOADS_PER_CALLER)
  const readLimits: ReadLimits = {
    maxBodyBytes: dependencies.maxBytes + MULTIPART_OVERHEAD_BYTES,
    timeoutMs: dependencies.uploadReadTimeoutMs ?? UPLOAD_READ_TIMEOUT_MS,
  }
  const tooLarge = (c: Context): Response => refusal(c, 'too_large', [{ path: 'file', message: `Attach a file of at most ${dependencies.maxBytes} bytes` }])
  const limitBody = bodyLimit({ maxSize: readLimits.maxBodyBytes, onError: tooLarge })
  // Hono's limit reads a body with no Content-Length whole before the handler
  // runs, ahead of the upload's checks, slot and deadline. The upload counts
  // its own bytes instead; the other routes take no body, and keep the limit.
  const limitBodyUnlessUpload = createMiddleware(async (c, next) => (c.req.method === 'POST' ? next() : limitBody(c, next)))

  // `/*` also matches the bare path in Hono. requireCaller runs once per request.
  routes.use(`${ATTACHMENTS_PATH}/*`, privateNoStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBodyUnlessUpload)

  routes.get(ATTACHMENTS_PATH, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    const outcome = await attachments.list(caller(c), target.slug, target.id)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal, outcome.issues)
    }

    return c.json({ attachments: outcome.value.attachments.map(attachmentJson), truncated: outcome.value.truncated, maxBytes: dependencies.maxBytes }, 200)
  })

  routes.post(ATTACHMENTS_PATH, async (c) => {
    const target = recordTarget(c)

    if (target.kind === 'response') {
      return target.response
    }

    // Checked before a slot is taken, so a caller who may not upload here never holds one.
    const allowed = await attachments.checkUpload(caller(c), target.slug, target.id)

    if (allowed.kind === 'refused') {
      return refusal(c, allowed.refusal, allowed.issues)
    }

    if (declaredLength(c) > readLimits.maxBodyBytes) {
      return tooLarge(c)
    }

    // Taken before the body is read, since reading it is what fills memory.
    const slotKey = slotKeyOf(c.get('actor'))
    const slot = slots.take(slotKey)

    if (slot.kind === 'refused') {
      c.header('Retry-After', String(UPLOADS_BUSY_RETRY_AFTER_SECONDS))
      return c.json({ error: slot.refusal }, 429)
    }

    try {
      const read = await readUploadedFile(c, readLimits)

      if (read.kind === 'timed_out') {
        return c.json({ error: 'upload_timeout' }, 408)
      }

      if (read.kind === 'too_large') {
        return tooLarge(c)
      }

      if (read.kind === 'invalid') {
        return invalidRequest(c)
      }

      const { file } = read
      // `bytes()` gives the file's bytes as they are, with no second view to copy into.
      const outcome = await attachments.upload(caller(c), target.slug, target.id, { fileName: file.name, contentType: file.type, bytes: await file.bytes() })

      return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ attachment: attachmentJson(outcome.value) }, 201)
    } finally {
      slots.release(slotKey)
    }
  })

  routes.get(`${ATTACHMENTS_PATH}/:attachmentId`, async (c) => {
    const target = recordTarget(c)
    const attachmentId = idSchema.safeParse(c.req.param('attachmentId'))

    if (target.kind === 'response') {
      return target.response
    }

    if (!attachmentId.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await attachments.download(caller(c), target.slug, target.id, attachmentId.data)

    if (outcome.kind === 'refused') {
      return refusal(c, outcome.refusal, outcome.issues)
    }

    const { attachment, object } = outcome.value
    const inline = INLINE_IMAGE_TYPES.has(attachment.contentType)

    c.header('Content-Type', inline ? attachment.contentType : DOWNLOAD_CONTENT_TYPE)
    c.header('Content-Disposition', contentDisposition(inline ? 'inline' : 'attachment', attachment.fileName))
    c.header('Content-Length', String(object.contentLength))
    c.header('X-Content-Type-Options', 'nosniff')
    c.header('Content-Security-Policy', "sandbox; default-src 'none'")
    return c.body(Readable.toWeb(object.body), 200)
  })

  routes.delete(`${ATTACHMENTS_PATH}/:attachmentId`, async (c) => {
    const target = recordTarget(c)
    const attachmentId = idSchema.safeParse(c.req.param('attachmentId'))

    if (target.kind === 'response') {
      return target.response
    }

    if (!attachmentId.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await attachments.remove(caller(c), target.slug, target.id, attachmentId.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.body(null, 204)
  })

  return routes
}
