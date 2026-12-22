import { z } from 'zod'

/**
 * Reads the audit log from `GET /v1/audit`, the same endpoint an agent would
 * use. Read-only: the API has no way to change or delete an entry.
 */

export const AUDIT_LOG_PATH = '/audit'
export const AUDIT_API_URL = '/v1/audit'

const entrySchema = z.object({
  id: z.string().min(1),
  occurredAt: z.iso.datetime(),
  action: z.string().min(1),
  actor: z.object({
    kind: z.string().min(1),
    accountId: z.string().nullable(),
    credentialId: z.string().nullable(),
    email: z.string().nullable(),
  }),
  surface: z.string().min(1),
  workspace: z.object({ id: z.string(), slug: z.string().nullable() }).nullable(),
  target: z.object({ type: z.string(), id: z.string() }).nullable(),
  details: z.record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.null()])),
  // Whatever IP the client claimed, until VEL-511 configures trusted proxies.
  clientReportedIp: z.string().nullable(),
})

const pageSchema = z.object({
  entries: z.array(entrySchema).readonly(),
  nextCursor: z.string().min(1).nullable(),
})

export type AuditLogEntry = Readonly<z.infer<typeof entrySchema>>
export type AuditLogPage = Readonly<z.infer<typeof pageSchema>>

export type AuditLogLookup =
  | { readonly kind: 'loaded'; readonly page: AuditLogPage }
  /** The caller may not read the log, or that workspace's part of it. */
  | { readonly kind: 'not_found' }

export interface AuditLogQuery {
  readonly workspace: string | null
  readonly cursor: string | null
}

/** Resolves with a page, or `not_found` on 404. Rejects on anything else. */
export async function fetchAuditLog(query: AuditLogQuery, signal: AbortSignal): Promise<AuditLogLookup> {
  const params = new URLSearchParams()

  if (query.workspace !== null) {
    params.set('workspace', query.workspace)
  }

  if (query.cursor !== null) {
    params.set('cursor', query.cursor)
  }

  const search = params.toString()
  const response = await fetch(search.length === 0 ? AUDIT_API_URL : `${AUDIT_API_URL}?${search}`, {
    signal,
    credentials: 'same-origin',
    headers: { accept: 'application/json' },
  })

  if (response.status === 404) {
    return { kind: 'not_found' }
  }

  if (!response.ok) {
    throw new Error(`${AUDIT_API_URL} answered HTTP ${response.status}`)
  }

  const parsed = pageSchema.safeParse(await response.json())

  if (!parsed.success) {
    throw new Error(`${AUDIT_API_URL} returned an unexpected body`)
  }

  return { kind: 'loaded', page: parsed.data }
}

/** Who acted, in a few words. */
export function describeActor(entry: AuditLogEntry): string {
  switch (entry.actor.kind) {
    case 'operator':
      return 'Command line'
    case 'anonymous':
      return entry.actor.email === null ? 'Unknown' : `${entry.actor.email} (not signed in)`
    default:
      return entry.actor.email ?? entry.actor.accountId ?? entry.actor.kind
  }
}

/**
 * The details as `key: value` pairs, in the order the server sent them. An
 * extension's change ends with the item's id: the action alone does not say
 * which item, and core has no screen to link to for one.
 */
export function describeDetails(entry: AuditLogEntry): string {
  const item = entry.action === 'extension.changed' && entry.target !== null ? [['item', entry.target.id] as const] : []

  return [...Object.entries(entry.details), ...item].map(([key, value]) => `${key}: ${value === null ? '–' : String(value)}`).join(', ')
}
