import { z } from 'zod'

/**
 * Who is signed in, and which workspaces they can see.
 *
 * The UI never decides which workspaces a person may see. It shows what the
 * session source returns. Once sign-in (LIT-12) and workspaces (LIT-15) exist,
 * the server decides, and a real source reads it from `/v1`.
 */

const workspaceSchema = z.object({
  id: z.string().min(1),
  // Slugs appear in URLs, so keep them to lower-case letters, digits and hyphens.
  slug: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  name: z.string().min(1),
})

const accountSchema = z.object({
  name: z.string().min(1),
  email: z.email(),
})

export const sessionSchema = z.object({
  account: accountSchema,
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

/**
 * Where the UI gets its session from. The app takes one as a dependency, so
 * tests pass a fake and the real source can replace the placeholder without
 * touching any screen.
 *
 * Every implementation must run what it receives through `parseSession`
 * before returning it. The `Session` return type only describes the shape. It
 * cannot stop a source from casting an unchecked response body to `Session`,
 * and the UI trusts the workspace list it gets.
 */
export interface SessionSource {
  /**
   * True for a stand-in that is not backed by sign-in. The UI shows a badge
   * while it is true, so nobody mistakes the data for real.
   */
  readonly isPlaceholder: boolean

  /** Resolves with the current session, or rejects if it cannot be read. */
  getSession(signal: AbortSignal): Promise<Session>

  /** Ends the session. Resolves once the person is signed out. */
  signOut(): Promise<void>
}
