import { Readable } from 'node:stream'

import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { createMiddleware } from 'hono/factory'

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
 * parser holds the body, and the file's bytes are read from it once. So each
 * process runs at most MAX_CONCURRENT_UPLOADS at a time, and answers 429
 * `uploads_busy`, with `Retry-After`, past that.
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
export const ATTACHMENT_ROUTE_ERRORS = ['invalid_request', 'uploads_busy'] as const

/**
 * The most uploads one process handles at once. Each holds its whole file in
 * memory, so this and ATTACHMENT_MAX_BYTES bound what uploads can take.
 */
export const MAX_CONCURRENT_UPLOADS = 4

/** Seconds a client is asked to wait when every upload slot is taken. */
const UPLOADS_BUSY_RETRY_AFTER_SECONDS = 5

/** Counts the uploads in progress, up to a limit. In process memory, like the rate limits (ADR-0017). */
export interface UploadSlots {
  /** Takes a slot, or answers false when all are in use. */
  readonly take: () => boolean
  readonly release: () => void
}

/** Upload slots, `limit` at once. */
export function createUploadSlots(limit: number): UploadSlots {
  let inUse = 0

  return {
    take: () => {
      if (inUse >= limit) {
        return false
      }

      inUse += 1
      return true
    },
    release: () => {
      inUse = Math.max(0, inUse - 1)
    },
  }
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

/** The one file in a multipart body, or null when the body is not multipart with exactly one `file` field holding a file. */
async function readUploadedFile(c: Context): Promise<File | null> {
  const contentType = c.req.header('content-type') ?? ''

  if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
    return null
  }

  let form: Awaited<ReturnType<typeof c.req.parseBody>>

  try {
    form = await c.req.parseBody({ all: true })
  } catch (error: unknown) {
    // The platform's form parser throws a TypeError for a body that is not valid multipart.
    if (error instanceof TypeError) {
      return null
    }

    throw error
  }

  const keys = Object.keys(form)
  const file = form['file']

  return keys.length === 1 && file instanceof File ? file : null
}

export function attachmentRoutes(dependencies: AttachmentRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { attachments } = dependencies
  const slots = createUploadSlots(MAX_CONCURRENT_UPLOADS)
  const limitBody = bodyLimit({
    maxSize: dependencies.maxBytes + MULTIPART_OVERHEAD_BYTES,
    onError: (c) => refusal(c, 'too_large', [{ path: 'file', message: `Attach a file of at most ${dependencies.maxBytes} bytes` }]),
  })

  // `/*` also matches the bare path in Hono. requireCaller runs once per request.
  routes.use(`${ATTACHMENTS_PATH}/*`, privateNoStore, requireCaller(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)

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

    // Taken before the body is read, since reading it is what fills memory.
    if (!slots.take()) {
      c.header('Retry-After', String(UPLOADS_BUSY_RETRY_AFTER_SECONDS))
      return c.json({ error: 'uploads_busy' }, 429)
    }

    try {
      const file = await readUploadedFile(c)

      if (file === null) {
        return invalidRequest(c)
      }

      // `bytes()` gives the file's bytes as they are, with no second view to copy into.
      const outcome = await attachments.upload(caller(c), target.slug, target.id, { fileName: file.name, contentType: file.type, bytes: await file.bytes() })

      return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ attachment: attachmentJson(outcome.value) }, 201)
    } finally {
      slots.release()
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
