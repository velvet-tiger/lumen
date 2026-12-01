import { createHash } from 'node:crypto'

import { cimd } from '@better-auth/cimd'
import { fetchClientMetadataResource } from '@better-auth/cimd/node'
import { oauthProvider } from '@better-auth/oauth-provider'

/**
 * OAuth 2.1 for MCP clients (LIT-44, ADR-0019) on Better Auth's OAuth provider
 * plugin and its Client ID Metadata Document plugin, both pinned at 1.7.28
 * with `better-auth`.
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

/**
 * Lumen's redirect rule, run by the plugin on every authorisation request.
 * The plugin's own match stays in force (`defaultResult`): the URI must equal
 * one the client registered, except that a native client's loopback http URI
 * may use any port (RFC 8252 §7.3). On top of that, the schemes above are
 * refused. Pure.
 */
export function isAllowedRedirectUri(redirectUri: string, defaultResult: boolean): boolean {
  if (!defaultResult) {
    return false
  }

  const parsed = URL.parse(redirectUri)

  return parsed !== null && !REFUSED_REDIRECT_SCHEMES.has(parsed.protocol)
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
    // A rotated refresh token used again ends the whole family at once.
    refreshTokenReuseInterval: 0,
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
    validateRedirectUri: (redirectUri, _registered, defaultResult) => isAllowedRedirectUri(redirectUri, defaultResult),
    prefix: { opaqueAccessToken: OAUTH_ACCESS_TOKEN_PREFIX, refreshToken: OAUTH_REFRESH_TOKEN_PREFIX },
    // Per client IP, in memory, like sign-in (see IP_ADDRESS in createAuth.ts
    // for the LIT-5 caveat). Registration is open, so it gets the tightest.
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

  return { provider, clientMetadataDocuments, resource }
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
