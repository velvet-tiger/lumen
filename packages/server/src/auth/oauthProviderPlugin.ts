import { createHash } from 'node:crypto'

import { cimd } from '@better-auth/cimd'
import { fetchClientMetadataResource } from '@better-auth/cimd/node'
import { oauthProvider } from '@better-auth/oauth-provider'
import type { BetterAuthPlugin } from 'better-auth'
import { APIError, createAuthMiddleware } from 'better-auth/api'
import { z } from 'zod'

/**
 * OAuth 2.1 for MCP clients (VEL-550, ADR-0019) on Better Auth's OAuth provider
 * plugin and its Client ID Metadata Document plugin, both at 1.7.28 with
 * `better-auth`.
 *
 * Lumen is its own authorisation server. Its issuer is `<public URL>/v1/auth`,
 * where Better Auth is mounted. It issues opaque access tokens for one
 * resource, `<public URL>/mcp` (RFC 8707). There is no JWT plugin, so no
 * signing keys to manage; the MCP endpoint looks each token up instead.
 *
 * Clients register themselves: by a Client ID Metadata Document, or by open
 * dynamic client registration (RFC 7591), rate limited per IP. Registration
 * grants nothing. A client acts only once a person has approved it on Lumen's
 * consent page, and only as far as that approval reaches.
 */

/** What a client may ask for. `lumen:write` includes reading. `offline_access` gets a refresh token. */
export const OAUTH_SCOPES = ['lumen:read', 'lumen:write', 'offline_access'] as const

export type OAuthScope = (typeof OAUTH_SCOPES)[number]

/**
 * The UI page that signs a person in and asks for their approval. One page
 * does both. Not under `/oauth`, which is an API prefix (webBundle.ts).
 */
export const OAUTH_CONSENT_PAGE = '/connect'

/** The start of every access and refresh token, so a token is easy to spot in a log or a secret scanner. */
export const OAUTH_ACCESS_TOKEN_PREFIX = 'lumat_'
export const OAUTH_REFRESH_TOKEN_PREFIX = 'lumrt_'

/** How long a rotated refresh token may be sent again and get the same answer (the plugin's `refreshTokenReuseInterval`). */
export const OAUTH_REFRESH_REPLAY_SECONDS = 30

/** An access token lasts an hour. A refresh token lasts 30 days, and each use replaces it. */
export const OAUTH_ACCESS_TOKEN_SECONDS = 60 * 60
export const OAUTH_REFRESH_TOKEN_SECONDS = 30 * 24 * 60 * 60

/** Where Better Auth is mounted, which is also the issuer. Matches AUTH_BASE_PATH in createAuth.ts. */
const ISSUER_PATH = '/v1/auth'

/** The one resource Lumen issues tokens for. */
export function mcpResourceOf(publicUrl: URL): string {
  return new URL('/mcp', publicUrl.origin).toString()
}

/**
 * The issuer: Better Auth's base URL, which the plugin uses as the issuer
 * when there is no JWT plugin (1.7.28, `getIssuer`). It is the `iss` in every
 * authorisation response, so the metadata documents must say the same.
 */
export function oauthIssuerOf(publicUrl: URL): string {
  return `${publicUrl.origin}${ISSUER_PATH}`
}

/** The protected resource metadata document for `/mcp` (RFC 9728 §3.1: the path is inserted after `.well-known/...`). */
export function protectedResourceMetadataUrlOf(publicUrl: URL): string {
  return `${publicUrl.origin}/.well-known/oauth-protected-resource/mcp`
}

/**
 * The hash the plugin stores for a token, without its prefix: SHA-256, as
 * unpadded base64url (1.7.28, `defaultHasher` with `storeTokens: 'hashed'`).
 * Lumen looks tokens up by it; a test pins that the two agree. Pure.
 */
export function oauthTokenHash(token: string): string {
  return createHash('sha256').update(token).digest('base64url')
}

/**
 * Schemes a redirect may never use, whatever a client registered. The plugin
 * already refuses `javascript:`, `data:` and `vbscript:` (`@better-auth/core`
 * 1.7.28, `utils/redirect-uri.mjs`); Lumen refuses the rest of the schemes a
 * browser would treat as local or as script.
 */
const REFUSED_REDIRECT_SCHEMES = new Set(['javascript:', 'data:', 'vbscript:', 'file:', 'blob:', 'about:', 'filesystem:'])

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * The host a redirect URI sends a code to, as one key: the hostname for
 * http and https, `loopback` for any loopback address and port (RFC 8252
 * §7.3), and `scheme://host` (or the scheme alone) for a private-use scheme,
 * so `x-claude://claude.ai` is not the same host as `https://claude.ai`.
 * Null for a URI that does not parse. Pure.
 */
export function redirectHostKey(redirectUri: string): string | null {
  const parsed = URL.parse(redirectUri)

  if (parsed === null) {
    return null
  }

  if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
    return LOOPBACK_HOSTNAMES.has(parsed.hostname) ? 'loopback' : parsed.hostname.toLowerCase()
  }

  return parsed.host === '' ? parsed.protocol.toLowerCase() : `${parsed.protocol}//${parsed.host}`.toLowerCase()
}

/**
 * True when every URI sends codes to one host (`redirectHostKey`). A client
 * that listed several hosts could be approved for one and later send codes
 * to another the person never saw. Pure.
 */
export function redirectUrisShareOneHost(redirectUris: readonly string[]): boolean {
  const keys = redirectUris.map(redirectHostKey)

  return !keys.includes(null) && new Set(keys).size <= 1
}

/**
 * How a redirect URI's host reads on the consent page: the host alone for
 * https, and the scheme with it for anything else, so a private-use scheme
 * cannot pose as a web host. Null for a URI that does not parse. Pure.
 */
export function redirectDisplayOf(redirectUri: string): string | null {
  const parsed = URL.parse(redirectUri)

  if (parsed === null) {
    return null
  }

  if (parsed.protocol === 'https:') {
    return parsed.host
  }

  return parsed.host === '' ? parsed.protocol : `${parsed.protocol}//${parsed.host}`
}

/**
 * Lumen's redirect rule, run by the plugin on every authorisation request.
 * The plugin's own match stays in force (`defaultResult`): the URI must equal
 * one the client registered, except that a native client's loopback http URI
 * may use any port (RFC 8252 §7.3). On top of that, the schemes above are
 * refused, and so is a client whose registered URIs span more than one host
 * (for a CIMD client, whose document registration cannot check). Pure.
 */
export function isAllowedRedirectUri(redirectUri: string, registeredUris: readonly string[], defaultResult: boolean): boolean {
  if (!defaultResult || !redirectUrisShareOneHost(registeredUris)) {
    return false
  }

  const parsed = URL.parse(redirectUri)

  return parsed !== null && !REFUSED_REDIRECT_SCHEMES.has(parsed.protocol)
}

/** The most bytes a registration body may have. Read by the route in app.ts before Better Auth sees it. */
export const OAUTH_REGISTRATION_MAX_BYTES = 16 * 1024

/**
 * The most bytes a token or revocation body may have. Both are open to
 * anyone, and Lumen's log hook hashes the presented token before the client
 * is checked, so a large body is refused first.
 */
export const OAUTH_TOKEN_REQUEST_MAX_BYTES = 16 * 1024

const MAX_URI_CHARACTERS = 2_000
const uriField = z.string().max(MAX_URI_CHARACTERS)

/**
 * Caps on what open registration stores (RFC 7591 metadata). Registration
 * needs no sign-in, so nothing it writes may be large. Fields not named are
 * left to the plugin's own checks.
 */
const registrationCapsSchema = z.looseObject({
  redirect_uris: z.array(uriField).min(1).max(10).optional(),
  client_name: z.string().max(200).optional(),
  client_uri: uriField.optional(),
  logo_uri: uriField.optional(),
  tos_uri: uriField.optional(),
  policy_uri: uriField.optional(),
  jwks_uri: uriField.optional(),
  post_logout_redirect_uris: z.array(uriField).max(10).optional(),
  contacts: z.array(z.string().max(320)).max(10).optional(),
  software_id: z.string().max(200).optional(),
  software_version: z.string().max(200).optional(),
  software_statement: z.string().max(8_192).optional(),
  scope: z.string().max(500).optional(),
})

/**
 * Checks a registration before the plugin stores it: the caps above, and
 * that its redirect URIs share one host (`redirectUrisShareOneHost`).
 * Answers `invalid_client_metadata` or `invalid_redirect_uri` (RFC 7591 §3.2.2).
 */
export function oauthRegistrationGuard() {
  return {
    id: 'lumen-oauth-registration-guard',
    hooks: {
      before: [
        {
          matcher: (context: { readonly path?: string }) => context.path === '/oauth2/register',
          handler: createAuthMiddleware(async (ctx) => {
            const capped = registrationCapsSchema.safeParse(ctx.body)

            if (!capped.success) {
              throw new APIError('BAD_REQUEST', { error: 'invalid_client_metadata', error_description: 'A field is too long, or there are too many of one.' })
            }

            const redirectUris = capped.data.redirect_uris ?? []

            if (!redirectUrisShareOneHost(redirectUris)) {
              throw new APIError('BAD_REQUEST', { error: 'invalid_redirect_uri', error_description: 'Every redirect URI must send codes to the same host.' })
            }
          }),
        },
      ],
    },
  } satisfies BetterAuthPlugin
}

/** The OAuth provider and CIMD plugins, configured for `publicUrl`. */
export function oauthProviderPlugins(publicUrl: URL) {
  const resource = mcpResourceOf(publicUrl)

  const provider = oauthProvider({
    scopes: [...OAUTH_SCOPES],
    advertisedMetadata: { scopes_supported: [...OAUTH_SCOPES] },
    // No client credentials grant: every token acts for a person.
    grantTypes: ['authorization_code', 'refresh_token'],
    loginPage: OAUTH_CONSENT_PAGE,
    consentPage: OAUTH_CONSENT_PAGE,
    // Opaque access tokens, looked up on each request. No signing keys.
    disableJwtPlugin: true,
    storeTokens: 'hashed',
    // The plugin refuses hashed client secrets without its JWT plugin, because
    // it would sign ID tokens with them (1.7.28, `oauthProvider` options
    // check). Lumen issues no ID tokens. A secret alone grants nothing: a
    // token needs a person's approval too (ADR-0019).
    storeClientSecret: 'encrypted',
    accessTokenExpiresIn: OAUTH_ACCESS_TOKEN_SECONDS,
    refreshTokenExpiresIn: OAUTH_REFRESH_TOKEN_SECONDS,
    // A client that lost the answer to a refresh may send the same refresh
    // again within this many seconds and gets the same answer back, with no
    // new tokens (owner decision, 2026-12-01). Used again after that, or with
    // other scopes or resources, it is refused; after the window the plugin
    // also ends every refresh-linked token of that token's connection, through
    // Lumen's fork of the plugin (VEL-582, ADR-0019), which the name
    // `@better-auth/oauth-provider` is an alias for.
    refreshTokenReuseInterval: OAUTH_REFRESH_REPLAY_SECONDS,
    allowDynamicClientRegistration: true,
    allowUnauthenticatedClientRegistration: true,
    // Native clients such as Claude Code often leave out application_type and
    // register a loopback redirect. "infer" lets them, without loosening the
    // rule for web clients.
    clientRegistrationDefaultApplicationType: 'infer',
    // Every client is linked to the MCP resource when it registers, and may
    // ask for no other.
    resources: [{ identifier: resource, name: 'Lumen MCP', allowedScopes: [...OAUTH_SCOPES] }],
    clientRegistrationDefaultResources: [resource],
    enforcePerClientResources: true,
    validateRedirectUri: (redirectUri, registered, defaultResult) => isAllowedRedirectUri(redirectUri, registered, defaultResult),
    prefix: { opaqueAccessToken: OAUTH_ACCESS_TOKEN_PREFIX, refreshToken: OAUTH_REFRESH_TOKEN_PREFIX },
    // Per client IP, in memory, like sign-in (see IP_ADDRESS in createAuth.ts
    // for the VEL-511 caveat). Registration is open, so it gets the tightest.
    rateLimit: {
      register: { window: 60, max: 5 },
      token: { window: 60, max: 20 },
      authorize: { window: 60, max: 30 },
      revoke: { window: 60, max: 30 },
    },
  })

  const clientMetadataDocuments = cimd({
    // Resolves each host once, refuses private addresses and pins the
    // connection, as the plugin requires of its transport.
    fetchClientMetadataResource,
    metadataProfile: 'mcp-2026-07-28',
  })

  return { provider, clientMetadataDocuments, registrationGuard: oauthRegistrationGuard(), resource }
}

export type OAuthProviderPlugin = ReturnType<typeof oauthProviderPlugins>['provider']

/**
 * The plugin's HTTP paths an MCP client needs. Everything else the plugin
 * registers is closed. Consent is given through Lumen's own route, which
 * records the approval, and then calls the plugin in-process.
 */
export const OAUTH_OPEN_PATHS = ['/oauth2/authorize', '/oauth2/token', '/oauth2/register', '/oauth2/revoke'] as const

/**
 * Every other HTTP path the plugin registers, read from the plugin itself, so
 * a new endpoint in a later version is closed without a change here. Better
 * Auth answers each with 404 through `disabledPaths`. Server-side calls
 * through `auth.api` still work.
 */
export function oauthClosedPaths(plugin: OAuthProviderPlugin): readonly string[] {
  const open: ReadonlySet<string> = new Set(OAUTH_OPEN_PATHS)

  return Object.values(plugin.endpoints)
    .map((endpoint): string => endpoint.path)
    .filter((path) => !open.has(path))
}
