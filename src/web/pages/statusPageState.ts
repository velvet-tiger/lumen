import { z } from 'zod'

import type { Workspace } from '../session/session.ts'

/*
 * Pages outside a workspace section need to know where the person came from.
 * The account menu passes that path in router location state. The status page
 * uses it for "Back to Lumen". The account pages use it to pick the workspace
 * the rail shows.
 */

/** `.` and `..`, and their percent-encoded forms. A router or browser resolves these, so a path must not carry one. */
const dotSegments: ReadonlySet<string> = new Set(['.', '..', '%2e', '%2e%2e', '.%2e', '%2e.'])

function hasDotSegment(path: string): boolean {
  return path.split('/').some((segment) => dotSegments.has(segment.toLowerCase()))
}

/**
 * A control character, including tab, line feed and carriage return. Browsers
 * strip some of these before they resolve dot segments, so `.<tab>.` would
 * otherwise read as `..`.
 */
function hasControlCharacter(path: string): boolean {
  return [...path].some((character) => {
    const code = character.charCodeAt(0)

    return code <= 0x1f || code === 0x7f
  })
}

// Only paths inside a workspace are accepted, so the link can never point
// anywhere but a Lumen screen. A backslash is refused too, because a browser
// reads it as a slash and so could resolve the path somewhere else.
const fromStateSchema = z.object({
  from: z
    .string()
    .startsWith('/w/')
    .refine((path) => !hasDotSegment(path) && !path.includes('\\') && !hasControlCharacter(path)),
})

export type FromState = z.infer<typeof fromStateSchema>

/**
 * The location state for a link from the account menu. Inside a workspace it
 * records the current path. Anywhere else it passes on the `from` the person
 * arrived with, so moving between account pages keeps the same rail workspace.
 */
export function carriedFromState(pathname: string, locationState: unknown): FromState | undefined {
  if (pathname.startsWith('/w/')) {
    return { from: pathname }
  }

  const parsed = fromStateSchema.safeParse(locationState)

  return parsed.success ? parsed.data : undefined
}

/**
 * Where "Back to Lumen" should go. Location state is whatever the last
 * navigation carried, so it is parsed. Without a usable path the link goes
 * to `/`, which opens the first workspace.
 */
export function returnPathFrom(locationState: unknown): string {
  const parsed = fromStateSchema.safeParse(locationState)

  return parsed.success ? parsed.data.from : '/'
}

/**
 * The workspace slug in a `/w/:slug...` path, decoded. Undefined for any other
 * path, so a malformed `from` never picks a workspace.
 */
export function workspaceSlugFromPath(path: string): string | undefined {
  // Only the path names a workspace. A query string or fragment does not.
  const [pathOnly = ''] = path.split(/[?#]/u, 1)
  // `/w/beta/people` splits into ['', 'w', 'beta', 'people'].
  const [leading, prefix, rawSlug] = pathOnly.split('/')

  if (leading !== '' || prefix !== 'w' || rawSlug === undefined || rawSlug === '') {
    return undefined
  }

  try {
    return decodeURIComponent(rawSlug)
  } catch (error: unknown) {
    // A bad percent-escape makes the path malformed. Any other error is a bug, so it is rethrown.
    if (error instanceof URIError) {
      return undefined
    }

    throw error
  }
}

/**
 * The workspace an account page's rail shows: the one `from` names, when the
 * person is in it, otherwise the first workspace. Undefined when the person
 * has no workspace, who gets no rail.
 */
export function railWorkspaceFor(workspaces: readonly Workspace[], from: string): Workspace | undefined {
  const slug = workspaceSlugFromPath(from)

  return workspaces.find((workspace) => workspace.slug === slug) ?? workspaces[0]
}
