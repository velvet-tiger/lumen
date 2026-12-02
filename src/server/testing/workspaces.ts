import { randomUUID } from 'node:crypto'

import { and, eq, isNull } from 'drizzle-orm'
import type { Hono } from 'hono'
import { expect } from 'vitest'

import { createInvitation } from '../auth/invitations.ts'
import type { Database } from '../db/connection.ts'
import { record, workspace, workspaceMember } from '../db/schema/index.ts'
import { serverInstance } from '../../instance/server/settings.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { signInWithGoogle, testAuthConfig, uniqueEmail, workspaceClaims } from './auth.ts'

/**
 * Workspaces for tests. Set-up writes rows directly, so a test of one route
 * does not depend on another. The behaviour under test always goes through
 * the real routes, services and plugin.
 */

export interface SignedInPerson {
  readonly accountId: string
  readonly email: string
  /** The Cookie header that carries the session. */
  readonly cookie: string
}

/** Invites a fresh address, signs it in through the real Google flow, and returns its session. */
export async function signInPerson(db: Database, app: Hono, label: string): Promise<SignedInPerson> {
  const email = uniqueEmail(label)
  await createInvitation(db, { email, invitedBy: null })
  const attempt = await signInWithGoogle(app, workspaceClaims(email, { name: label }))

  expect(attempt.location.searchParams.get('error')).toBeNull()

  const session = await app.request('/v1/session', { headers: { cookie: attempt.jar.header() } })
  expect(session.status).toBe(200)

  const [row] = await db.query.user.findMany({ where: (table, { eq }) => eq(table.email, email), limit: 1 })

  if (row === undefined) {
    throw new Error(`Signing in ${email} created no account`)
  }

  return { accountId: row.id, email, cookie: attempt.jar.header() }
}

export interface TestWorkspace {
  readonly id: string
  readonly slug: string
  readonly name: string
}

/** A workspace with a unique slug, written directly. */
export async function createTestWorkspace(db: Database, label: string): Promise<TestWorkspace> {
  const created = { id: randomUUID(), slug: `${label}-${randomUUID()}`, name: `${label} workspace` }

  await db.insert(workspace).values(created)
  return created
}

/** The instance's person directory workspace, created when missing. It is the one `make seed` creates, matched by slug. */
export async function ensureDirectoryWorkspace(db: Database): Promise<TestWorkspace> {
  await db.insert(workspace).values({ id: randomUUID(), ...serverInstance.personDirectory }).onConflictDoNothing({ target: workspace.slug })

  const [row] = await db.select({ id: workspace.id, slug: workspace.slug, name: workspace.name }).from(workspace).where(eq(workspace.slug, serverInstance.personDirectory.slug)).limit(1)

  if (row === undefined) {
    throw new Error(`The ${serverInstance.personDirectory.slug} workspace is missing after it was created`)
  }

  return row
}

/**
 * Archives every current Person in the person directory, written straight to the table.
 * The test database outlives a run, and every test team adds a Person there,
 * so a test of the capped owner-candidate list starts from none. Archived
 * Persons still own their records. Only for tests that need the list short.
 */
export async function archiveDirectoryPersons(db: Database): Promise<void> {
  const directory = await ensureDirectoryWorkspace(db)

  await db
    .update(record)
    .set({ archivedAt: new Date() })
    .where(and(eq(record.workspaceId, directory.id), eq(record.type, 'person'), isNull(record.archivedAt)))
}

export async function addMembership(db: Database, workspaceId: string, accountId: string, role: WorkspaceRole): Promise<void> {
  await db.insert(workspaceMember).values({ id: randomUUID(), workspaceId, userId: accountId, role })
}

/** Request options for `person`, with the Origin a browser on Lumen would send, and any other `headers`. */
export function as(
  person: SignedInPerson,
  init: { readonly method?: string; readonly body?: unknown; readonly headers?: Readonly<Record<string, string>> } = {},
): RequestInit {
  const headers: Record<string, string> = { ...init.headers, cookie: person.cookie, origin: testAuthConfig.url }

  if (init.body !== undefined) {
    headers['content-type'] = 'application/json'
  }

  return {
    method: init.method ?? 'GET',
    headers,
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  }
}
