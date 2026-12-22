import type { Hono } from 'hono'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { Database } from '../db/connection.ts'
import type { Extension } from '../extensions/extension.ts'
import type { Logger } from '../logger.ts'
import type { RecordView } from '../services/records.ts'
import type { WorkspaceRole } from '../workspaceRole.ts'
import { createTestApp, testApiKeyService } from './auth.ts'
import { silentLogger } from './logger.ts'
import { callTool, connectClient } from './oauth.ts'
import { createRecordTeam, okValue } from './records.ts'
import { addMembership, as, signInPerson } from './workspaces.ts'
import type { SignedInPerson, TestWorkspace } from './workspaces.ts'

/** Callers of an instance's extension through the real app and `/mcp`, for tests of extensions. */

export type Args = Readonly<Record<string, unknown>>

export interface Answer {
  /** 'ok', or the refusal's code. */
  readonly outcome: string
  readonly value: unknown
}

/** One credential calling the bookings extension, whichever surface it uses. */
export interface Client {
  readonly call: (operation: 'list' | 'add' | 'change' | 'remove', workspace: TestWorkspace, args?: Args) => Promise<Answer>
}

export const CREDENTIALS = ['a session cookie', 'an API key on REST', 'an API key on MCP', 'an OAuth connection'] as const
export type Credential = (typeof CREDENTIALS)[number]

export const BOOKINGS_PATH = '/v1/ext/bookings/workspaces'
export const EXTENSION_PROVENANCE = { change_summary: 'Booked as asked', sources: ['TICKET-1'] }
const errorSchema = z.object({ error: z.string() })

export function bookingsPath(workspace: TestWorkspace): string {
  return `${BOOKINGS_PATH}/${workspace.slug}/bookings`
}

export async function restAnswer(response: Response): Promise<Answer> {
  const value: unknown = await response.json()

  return { outcome: response.ok ? 'ok' : errorSchema.parse(value).error, value }
}

const METHODS = { list: 'GET', add: 'POST', change: 'PATCH', remove: 'DELETE' } as const

function restClient(app: Hono, send: (method: string, body: Args | undefined) => RequestInit): Client {
  return {
    call: async (operation, workspace, args = {}) => {
      const { id, ...body } = args
      const path = id === undefined ? bookingsPath(workspace) : `${bookingsPath(workspace)}/${String(id)}`

      return restAnswer(await app.request(path, send(METHODS[operation], operation === 'list' ? undefined : body)))
    },
  }
}

const toolResultSchema = z.object({ result: z.object({ content: z.tuple([z.object({ text: z.string() })]), isError: z.boolean().optional() }) })

/** What an MCP tool said. A tool error's text starts with its code. */
export async function toolAnswer(response: Response): Promise<Answer> {
  if (!response.ok) {
    return { outcome: errorSchema.parse(await response.json()).error, value: null }
  }

  const { result } = toolResultSchema.parse(await response.json())
  const text = result.content[0].text

  if (result.isError !== true) {
    return { outcome: 'ok', value: JSON.parse(text) }
  }

  // The one answer for a workspace out of reach, on every tool.
  return { outcome: text.startsWith('No workspace with that id') ? 'not_found' : (/^[a-z_]+/u.exec(text)?.[0] ?? text), value: text }
}

export function mcpClient(app: Hono, token: string): Client {
  return {
    call: async (operation, workspace, args = {}) =>
      toolAnswer(await callTool(app, token, `ext_bookings_${operation}`, { workspace_id: workspace.id, ...(operation === 'list' ? {} : EXTENSION_PROVENANCE), ...args })),
  }
}

export function bearer(secret: string): Record<string, string> {
  return { authorization: `Bearer ${secret}`, 'content-type': 'application/json' }
}

export function callerOf(person: SignedInPerson): Caller {
  return { actor: { kind: 'account', account: { id: person.accountId, name: 'Test Person', email: person.email } }, surface: 'ui' }
}

export async function keyOf(db: Database, person: SignedInPerson, role: 'editor' | 'viewer' = 'editor'): Promise<{ readonly id: string; readonly secret: string }> {
  const { key, secret } = okValue(await testApiKeyService(db).createMine(callerOf(person), { name: 'Bookings', role }))

  return { id: key.id, secret }
}

export async function clientFor(db: Database, app: Hono, credential: Credential, person: SignedInPerson, workspaces: readonly TestWorkspace[]): Promise<Client> {
  switch (credential) {
    case 'a session cookie':
      return restClient(app, (method, body) => as(person, { method, ...(body === undefined ? {} : { body }) }))
    case 'an API key on REST': {
      const { secret } = await keyOf(db, person)

      return restClient(app, (method, body) => ({ method, headers: bearer(secret), ...(body === undefined ? {} : { body: JSON.stringify(body) }) }))
    }
    case 'an API key on MCP':
      return mcpClient(app, (await keyOf(db, person)).secret)
    case 'an OAuth connection':
      return mcpClient(app, (await connectClient(app, person, { workspaceIds: workspaces.map(({ id }) => id), access: 'write' })).tokens.access_token)
  }
}

export interface ExtensionWorld {
  readonly app: Hono
  readonly person: SignedInPerson
  readonly home: TestWorkspace
  /** A record in each workspace. */
  readonly homeRecord: RecordView
  readonly other: TestWorkspace
  readonly otherRecord: RecordView
}

/** A signed-in person with `role` in `home` and nothing in `other`. */
export async function extensionWorld(
  db: Database,
  label: string,
  role: WorkspaceRole = 'editor',
  extensions?: readonly Extension[],
  logger: Logger = silentLogger,
): Promise<ExtensionWorld> {
  const app = createTestApp(db, logger, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, extensions)
  const person = await signInPerson(db, app, label)
  const { workspace: home, person: homeRecord } = await createRecordTeam(db, label)
  const { workspace: other, person: otherRecord } = await createRecordTeam(db, `${label}-other`)
  await addMembership(db, home.id, person.accountId, role)

  return { app, person, home, homeRecord, other, otherRecord }
}
