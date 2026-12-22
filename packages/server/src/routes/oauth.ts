import type { Context } from 'hono'
import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { z } from 'zod'

import type { Caller } from '../actor.ts'
import type { OAuthAuthority } from '../auth/createAuth.ts'
import { mcpResourceOf, OAUTH_SCOPES, oauthIssuerOf } from '../auth/oauthProviderPlugin.ts'
import type { RecordIssue } from '../records/recordRules.ts'
import type { ConsentView, OAuthConnectionRefusal, OAuthConnectionService, OAuthConnectionView } from '../services/oauthConnections.ts'
import { accountOf, requireSession, surfaceOf } from './requireSession.ts'
import type { SessionCheckDependencies, SessionVariables } from './requireSession.ts'
import { idSchema, invalidRequest, noStore, readBody, requireSameOriginForCookies } from './requestRules.ts'

/**
 * OAuth routes for MCP clients (VEL-550, ADR-0019). Thin adapters over
 * `services/oauthConnections.ts`.
 *
 * The consent and connected apps routes serve the UI. Only a signed-in person
 * reaches them, through a session cookie: an API key or an OAuth token is
 * refused, as on every other session-only route.
 *
 *   GET    /v1/oauth/consent?query=<signed query>   what the consent page shows
 *   POST   /v1/oauth/consent/approve                record the approval; answers where to send the browser
 *   POST   /v1/oauth/consent/deny                   tell the client no; answers where to send the browser
 *   GET    /v1/oauth/connections                    the person's connected apps
 *   DELETE /v1/oauth/connections/:id                revoke one
 *
 * The discovery documents are public, as their RFCs need:
 *
 *   GET /.well-known/oauth-protected-resource/mcp            RFC 9728, for `/mcp`
 *   GET /.well-known/oauth-protected-resource                the same, for clients that look at the root
 *   GET /.well-known/oauth-authorization-server/v1/auth      RFC 8414, the issuer's path inserted
 *   GET /.well-known/oauth-authorization-server              the same, for clients that look at the root
 */

export const OAUTH_CONSENT_PATH = '/v1/oauth/consent'
export const OAUTH_CONNECTIONS_PATH = '/v1/oauth/connections'

/** A consent body is a signed query, a list of workspace ids and a level. Anything near this size is not one. */
export const OAUTH_REQUEST_MAX_BYTES = 32 * 1024

/** The HTTP status for each refusal. Exported so a test can check the UI has a message for each. */
export const OAUTH_REFUSAL_STATUSES = {
  not_found: 404,
  forbidden: 403,
  invalid_input: 400,
  invalid_request: 400,
  request_expired: 400,
  no_lumen_access: 400,
  wrong_resource: 400,
  unsupported_prompt: 400,
  consent_refused: 400,
} as const satisfies Record<OAuthConnectionRefusal, number>

export interface OAuthRouteDependencies extends SessionCheckDependencies {
  readonly oauthConnections: OAuthConnectionService
  readonly oauth: Pick<OAuthAuthority, 'serverMetadata'>
  readonly publicOrigin: string
}

type Env = { Variables: SessionVariables }

const bodySchema = z.record(z.string(), z.unknown())

function refusal(c: Context, reason: OAuthConnectionRefusal, issues: readonly RecordIssue[] = []): Response {
  return c.json(issues.length === 0 ? { error: reason } : { error: reason, issues }, OAUTH_REFUSAL_STATUSES[reason])
}

function caller(c: Context<Env>): Caller {
  return { actor: { kind: 'account', account: accountOf(c) }, surface: surfaceOf(c.get('credential')) }
}

function consentJson(view: ConsentView) {
  return { client: view.client, requestedAccess: view.requestedAccess, workspaces: view.workspaces, existingConnections: view.existingConnections.map(connectionJson) }
}

/** A connection as JSON: times are ISO 8601. */
export function connectionJson(view: OAuthConnectionView) {
  return {
    id: view.id,
    client: view.client,
    access: view.access,
    workspaces: view.workspaces,
    createdAt: view.createdAt.toISOString(),
    lastUsedAt: view.lastUsedAt?.toISOString() ?? null,
    status: view.status,
  }
}

/** The protected resource metadata for `/mcp` (RFC 9728 §2). Pure. */
export function protectedResourceMetadata(publicUrl: URL) {
  return {
    resource: mcpResourceOf(publicUrl),
    authorization_servers: [oauthIssuerOf(publicUrl)],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ['header'],
    resource_name: 'Lumen',
  }
}

/**
 * The plugin's metadata, adjusted to what Lumen accepts. Pure.
 *
 * - The introspection endpoint is closed, so it is not advertised.
 * - DPoP is not advertised: `/mcp` does not check DPoP proofs, and refuses a
 *   token bound to a key (`cnf`).
 * - A public client may revoke its own tokens with no client authentication
 *   (`none`), as the plugin's revocation endpoint accepts (tested).
 */
export function authorizationServerMetadata(pluginMetadata: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  const kept = Object.entries(pluginMetadata).filter(([key, value]) => !key.startsWith('introspection_') && !key.startsWith('dpop_') && value !== undefined)
  const revocationMethods = z.array(z.string()).safeParse(pluginMetadata.revocation_endpoint_auth_methods_supported)
  const methods = revocationMethods.success ? revocationMethods.data : []

  return {
    ...Object.fromEntries(kept),
    revocation_endpoint_auth_methods_supported: methods.includes('none') ? methods : ['none', ...methods],
  }
}

/** The discovery documents. Public, cacheable for a short while, and open to any origin, as browser-based clients fetch them. */
function wellKnownRoutes(dependencies: Pick<OAuthRouteDependencies, 'oauth' | 'publicOrigin'>): Hono {
  const routes = new Hono()
  const publicUrl = new URL(dependencies.publicOrigin)
  const issuerPath = new URL(oauthIssuerOf(publicUrl)).pathname

  const discovery = (c: Context, body: unknown): Response => {
    c.header('Cache-Control', 'public, max-age=300')
    c.header('Access-Control-Allow-Origin', '*')
    return c.json(body, 200)
  }

  for (const path of ['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource']) {
    routes.get(path, (c) => discovery(c, protectedResourceMetadata(publicUrl)))
  }

  for (const path of [`/.well-known/oauth-authorization-server${issuerPath}`, '/.well-known/oauth-authorization-server']) {
    routes.get(path, async (c) => discovery(c, authorizationServerMetadata(await dependencies.oauth.serverMetadata())))
  }

  return routes
}

export function oauthRoutes(dependencies: OAuthRouteDependencies): Hono<Env> {
  const routes = new Hono<Env>()
  const { oauthConnections } = dependencies
  const limitBody = bodyLimit({ maxSize: OAUTH_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'too_large' }, 413) })

  routes.route('/', wellKnownRoutes(dependencies))

  // `/*` also matches the bare path in Hono. requireSession runs once per request.
  for (const path of [OAUTH_CONSENT_PATH, `${OAUTH_CONSENT_PATH}/*`, OAUTH_CONNECTIONS_PATH, `${OAUTH_CONNECTIONS_PATH}/*`]) {
    routes.use(path, noStore, requireSession(dependencies), requireSameOriginForCookies(dependencies.publicOrigin), limitBody)
  }

  routes.get(OAUTH_CONSENT_PATH, async (c) => {
    const outcome = await oauthConnections.describeConsent(caller(c), c.req.query('query'))

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json(consentJson(outcome.value), 200)
  })

  routes.post(`${OAUTH_CONSENT_PATH}/approve`, async (c) => {
    const body = await readBody(c, bodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    // The plugin re-reads the session from these headers to finish its consent.
    const outcome = await oauthConnections.approve(caller(c), { headers: c.req.raw.headers }, body)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ redirectUrl: outcome.value.redirectUrl }, 200)
  })

  routes.post(`${OAUTH_CONSENT_PATH}/deny`, async (c) => {
    const body = await readBody(c, bodySchema)

    if (body === null) {
      return invalidRequest(c)
    }

    const outcome = await oauthConnections.deny(caller(c), { headers: c.req.raw.headers }, body)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ redirectUrl: outcome.value.redirectUrl }, 200)
  })

  routes.get(OAUTH_CONNECTIONS_PATH, async (c) => {
    const outcome = await oauthConnections.listMine(caller(c))

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.json({ connections: outcome.value.map(connectionJson) }, 200)
  })

  routes.delete(`${OAUTH_CONNECTIONS_PATH}/:id`, async (c) => {
    const id = idSchema.safeParse(c.req.param('id'))

    if (!id.success) {
      return refusal(c, 'not_found')
    }

    const outcome = await oauthConnections.revokeMine(caller(c), id.data)

    return outcome.kind === 'refused' ? refusal(c, outcome.refusal, outcome.issues) : c.body(null, 204)
  })

  return routes
}
