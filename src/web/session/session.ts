import { z } from 'zod'

/**
 * Who is signed in, and which workspaces they can see.
 *
 * The UI never decides which workspaces a person may see. It shows what the
 * session source returns. The server decides, and `apiSessionSource.ts` reads
 * its answer from `/v1/session`.
 */

const workspaceSchema = z.object({
  id: z.string().min(1),
  // Slugs appear in URLs, so keep them to lower-case letters, digits and hyphens.
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().min(1),
  // The person's role there. Only decides what the UI offers; the server checks every request.
  role: z.enum(['owner', 'editor', 'viewer']),
})

const accountSchema = z.object({
  name: z.string().min(1),
  email: z.email(),
})

export const sessionSchema = z.object({
  account: accountSchema,
  // Whether to offer the audit log. The server decides what it shows.
  canViewAuditLog: z.boolean(),
  // Whether to offer the admin screens. The server answers 404 to anyone else.
  platformAdmin: z.boolean(),
  workspaces: z
    .array(workspaceSchema)
    .readonly()
    .refine((workspaces) => new Set(workspaces.map((workspace) => workspace.slug)).size === workspaces.length, {
      message: 'Workspace slugs must be unique',
    }),
})

export type Workspace = Readonly<z.infer<typeof workspaceSchema>>
export type Account = Readonly<z.infer<typeof accountSchema>>
export type Session = Readonly<z.infer<typeof sessionSchema>>

/** Thrown when a session source returns something that is not a session. */
export class SessionParseError extends Error {
  override readonly name = 'SessionParseError'
}

/** Checks an untrusted value and returns it as a session, or throws. */
export function parseSession(input: unknown): Session {
  const parsed = sessionSchema.safeParse(input)

  if (!parsed.success) {
    throw new SessionParseError(`The session is not in the expected shape: ${z.prettifyError(parsed.error)}`)
  }

  return parsed.data
}

/** The answer to "who is signed in?": a session, or nobody. */
export type SessionLookup =
  | { readonly kind: 'signedIn'; readonly session: Session }
  | { readonly kind: 'signedOut' }

/**
 * Where the UI gets its session from. The app takes one as a dependency, so
 * tests pass a fake and no screen knows about HTTP.
 *
 * Every implementation must run what it receives through `parseSession`
 * before returning it. The `Session` type only describes the shape. It cannot
 * stop a source from casting an unchecked response body to `Session`, and the
 * UI trusts the workspace list it gets.
 */
export interface SessionSource {
  /**
   * Resolves with the current session, or with `signedOut` when nobody is
   * signed in. Rejects only when the answer cannot be read.
   */
  getSession(signal: AbortSignal): Promise<SessionLookup>

  /**
   * Starts Google sign-in. On success the browser leaves the app for Google,
   * so the promise may never settle. Rejects if sign-in could not start.
   * `oauthQuery` is the signed query of an MCP client's authorisation request
   * (VEL-550), so that after Google the browser comes back to its consent page.
   */
  signIn(oauthQuery?: string): Promise<void>

  /** Ends the session. Resolves once the person is signed out. */
  signOut(): Promise<void>
}
