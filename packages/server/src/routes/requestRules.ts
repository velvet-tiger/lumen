import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'

import { WORKSPACE_SLUG_PATTERN } from '../db/schema/workspaces.ts'
import { isStorableId, STORED_ID_MAX_CHARACTERS } from '../records/textRules.ts'
import type { SessionVariables } from './requireSession.ts'

/**
 * Checks shared by the routes that change workspaces and accounts: the
 * workspace routes (`routes/workspaces.ts`) and the platform admin routes
 * (`routes/admin.ts`). Each is the same rule in both places, so it lives here
 * once.
 */

type Env = { Variables: SessionVariables }

// The slug rule in packages/web/src/session/session.ts is the same.
export const slugSchema = z.string().regex(new RegExp(WORKSPACE_SLUG_PATTERN, 'u')).max(100)
/** An id from a path. One Postgres cannot store, such as one holding a NUL, is refused like a malformed one. */
export const idSchema = z.string().min(1).max(STORED_ID_MAX_CHARACTERS).refine(isStorableId)

/** The request's JSON body checked against `schema`, or null when it is not JSON or does not match. */
export async function readBody<Schema extends z.ZodType>(c: Context, schema: Schema): Promise<z.infer<Schema> | null> {
  let body: unknown

  try {
    body = await c.req.json()
  } catch (error: unknown) {
    // Only a body that is not JSON is expected here.
    if (!(error instanceof SyntaxError)) {
      throw error
    }

    return null
  }

  const parsed = schema.safeParse(body)

  return parsed.success ? parsed.data : null
}

export function invalidRequest(c: Context): Response {
  return c.json({ error: 'invalid_request' }, 400)
}

/**
 * Methods that change nothing: GET, HEAD and OPTIONS. Every other method is a
 * change. The rate limits count the same methods as reads (VEL-549).
 */
const SAFE_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS'])

/** True for a method that changes nothing. Hono gives the method in upper case. */
export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method)
}

/** The answer to a cookie change from another origin. */
function forbiddenOrigin(c: Context): Response {
  c.header('Cache-Control', 'no-store')
  return c.json({ error: 'forbidden_origin' }, 403)
}

/**
 * True for a change, made with a session cookie, whose Origin is not
 * `ownOrigin`: what `requireSameOriginForCookies` refuses. The session guards
 * use it too, so a change about to be refused is not counted against the
 * person's rate limits (VEL-549).
 */
export function refusesCookieChange(method: string, originHeader: string | undefined, ownOrigin: string): boolean {
  return !isSafeMethod(method) && originHeader !== ownOrigin
}

/**
 * Refuses a change made with a session cookie unless its Origin is Lumen's
 * own. A browser sends the cookie whatever page started the request, so the
 * Origin is what shows the page was Lumen's. A missing Origin, or the literal
 * "null" a sandboxed page sends, is refused too. Other credentials, such as
 * API keys (VEL-542), are not sent by browsers on their own, so they skip this.
 */
export function requireSameOriginForCookies(publicOrigin: string) {
  const origin = new URL(publicOrigin).origin

  return createMiddleware<Env>(async (c, next) => {
    if (c.get('credential') === 'session_cookie' && refusesCookieChange(c.req.method, c.req.header('origin'), origin)) {
      return forbiddenOrigin(c)
    }

    await next()
  })
}

export const noStore = createMiddleware(async (c, next) => {
  await next()
  c.header('Cache-Control', 'no-store')
})
