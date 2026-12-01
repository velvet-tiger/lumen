import { sql } from 'drizzle-orm'
import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'

import { session, user } from './auth.ts'
import { workspace } from './workspaces.ts'

/**
 * OAuth for MCP clients (VEL-550, ADR-0019).
 *
 * The `oauth_*` tables up to `oauth_client_assertion` belong to Better Auth's
 * OAuth provider plugin, pinned at 1.7.28 with `better-auth`. Their columns
 * match the plugin's schema in 1.7.28 (`@better-auth/oauth-provider`,
 * `dist/authorize-*.mjs`, `const schema`). Better Auth's adapter drops any
 * field its schema does not declare, so a column the plugin writes must be
 * here. When the pinned version changes, compare again before migrating.
 *
 * Access tokens, refresh tokens and authorisation codes are stored hashed
 * (`storeTokens: 'hashed'`: SHA-256, base64url). A client secret of a
 * confidential client is stored encrypted with Lumen's auth secret, because
 * the plugin refuses hashed client secrets without its JWT plugin (ADR-0019).
 *
 * `oauth_connection` and `oauth_connection_workspace` are Lumen's own: one row
 * for each approval a person gives a client, and the workspaces it reaches.
 */

/** What a person lets a client do. `write` includes reading. */
export const OAUTH_ACCESS_LEVELS = ['read', 'write'] as const

export type OAuthAccessLevel = (typeof OAUTH_ACCESS_LEVELS)[number]

const timestampColumn = () => timestamp({ withTimezone: true })

export const oauthClient = pgTable('oauth_client', {
  id: text().primaryKey(),
  clientId: text().notNull().unique(),
  // Encrypted, never plain (see above). Null for a public client.
  clientSecret: text(),
  clientDiscoveryId: text(),
  disabled: boolean().default(false),
  skipConsent: boolean(),
  enableEndSession: boolean(),
  subjectType: text(),
  scopes: text().array(),
  clientCredentialsScopes: text().array().default(sql`'{}'::text[]`),
  // The person who registered the client with a session cookie, if any.
  // Set null, not cascade, when that account is deleted: other people may
  // have connected to the client. Lumen closes the plugin's client
  // management paths, so this owner grants nothing.
  userId: text().references(() => user.id, { onDelete: 'set null' }),
  createdAt: timestampColumn(),
  updatedAt: timestampColumn(),
  name: text(),
  uri: text(),
  icon: text(),
  contacts: text().array(),
  tos: text(),
  policy: text(),
  softwareId: text(),
  softwareVersion: text(),
  softwareStatement: text(),
  redirectUris: text().array().notNull(),
  postLogoutRedirectUris: text().array(),
  backchannelLogoutUri: text(),
  backchannelLogoutSessionRequired: boolean(),
  tokenEndpointAuthMethod: text(),
  applicationType: text(),
  jwks: text(),
  jwksUri: text(),
  grantTypes: text().array(),
  responseTypes: text().array(),
  requirePKCE: boolean('require_pkce'),
  dpopBoundAccessTokens: boolean().default(false),
  referenceId: text(),
  metadata: jsonb(),
})

/** A protected resource tokens are issued for (RFC 8707). Lumen has one: `<public URL>/mcp`. */
export const oauthResource = pgTable('oauth_resource', {
  id: text().primaryKey(),
  identifier: text().notNull().unique(),
  name: text().notNull(),
  accessTokenTtl: integer(),
  refreshTokenTtl: integer(),
  signingAlgorithm: text(),
  signingKeyId: text(),
  allowedScopes: text().array(),
  customClaims: jsonb(),
  dpopBoundAccessTokensRequired: boolean().default(false),
  disabled: boolean().default(false),
  createdAt: timestampColumn(),
  updatedAt: timestampColumn(),
  policyVersion: integer().default(1),
  metadata: jsonb(),
})

/** Which clients may ask for which resources. The plugin links every registered client to `/mcp`. */
export const oauthClientResource = pgTable(
  'oauth_client_resource',
  {
    id: text().primaryKey(),
    clientId: text()
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    resourceId: text()
      .notNull()
      .references(() => oauthResource.identifier, { onDelete: 'cascade' }),
    metadata: jsonb(),
    createdAt: timestampColumn(),
  },
  (table) => [
    index('oauth_client_resource_client_id_idx').on(table.clientId),
    index('oauth_client_resource_resource_id_idx').on(table.resourceId),
    uniqueIndex('oauth_client_resource_client_resource_idx').on(table.clientId, table.resourceId),
  ],
)

export const oauthRefreshToken = pgTable(
  'oauth_refresh_token',
  {
    id: text().primaryKey(),
    // The hash of the token. The token itself is never stored.
    token: text().notNull().unique(),
    clientId: text()
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text().references(() => session.id, { onDelete: 'set null' }),
    userId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text(),
    authorizationCodeId: text(),
    resources: text().array(),
    requestedUserInfoClaims: text().array(),
    expiresAt: timestampColumn(),
    createdAt: timestampColumn(),
    revoked: timestampColumn(),
    rotatedAt: timestampColumn(),
    rotationReplayResponse: text(),
    rotationReplayExpiresAt: timestampColumn(),
    authTime: timestampColumn(),
    confirmation: jsonb(),
    scopes: text().array().notNull(),
  },
  (table) => [
    index('oauth_refresh_token_client_id_idx').on(table.clientId),
    index('oauth_refresh_token_session_id_idx').on(table.sessionId),
    index('oauth_refresh_token_user_id_idx').on(table.userId),
    index('oauth_refresh_token_authorization_code_id_idx').on(table.authorizationCodeId),
    // Lumen's own, for the job that clears stored rotation answers (jobs/refreshReplayPurge.ts).
    index('oauth_refresh_token_replay_expires_idx').on(table.rotationReplayExpiresAt).where(sql`rotation_replay_response is not null`),
  ],
)

export const oauthAccessToken = pgTable(
  'oauth_access_token',
  {
    id: text().primaryKey(),
    // The hash of the token. The token itself is never stored.
    token: text().unique(),
    clientId: text()
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text().references(() => session.id, { onDelete: 'set null' }),
    userId: text().references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text(),
    authorizationCodeId: text(),
    resources: text().array(),
    requestedUserInfoClaims: text().array(),
    refreshId: text().references(() => oauthRefreshToken.id, { onDelete: 'cascade' }),
    expiresAt: timestampColumn(),
    createdAt: timestampColumn(),
    revoked: timestampColumn(),
    confirmation: jsonb(),
    scopes: text().array().notNull(),
  },
  (table) => [
    index('oauth_access_token_client_id_idx').on(table.clientId),
    index('oauth_access_token_session_id_idx').on(table.sessionId),
    index('oauth_access_token_user_id_idx').on(table.userId),
    index('oauth_access_token_authorization_code_id_idx').on(table.authorizationCodeId),
    index('oauth_access_token_refresh_id_idx').on(table.refreshId),
  ],
)

export const oauthConsent = pgTable(
  'oauth_consent',
  {
    id: text().primaryKey(),
    clientId: text()
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    userId: text().references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text(),
    resources: text().array(),
    requestedUserInfoClaims: text().array(),
    scopes: text().array().notNull(),
    createdAt: timestampColumn(),
    updatedAt: timestampColumn(),
  },
  (table) => [index('oauth_consent_client_id_idx').on(table.clientId), index('oauth_consent_user_id_idx').on(table.userId)],
)

/** Single-use `private_key_jwt` assertion ids. Lumen does not turn that method on, but the plugin declares the table. */
export const oauthClientAssertion = pgTable('oauth_client_assertion', {
  id: text().primaryKey(),
  expiresAt: timestampColumn().notNull(),
})

const oneOfAccessLevels = sql.raw(`access in (${OAUTH_ACCESS_LEVELS.map((level) => `'${level}'`).join(', ')})`)

/**
 * One approval a person gave a client (ADR-0019): the access level and, in
 * `oauth_connection_workspace`, the workspaces ticked. A token the plugin
 * issued to that client for that person acts through the live connection.
 *
 * Each approval is its own connection, even of a client the person already
 * approved (another device, or a step-up to write). Each is revoked on its
 * own. Revoking keeps the row, so the history of who connected what stays.
 */
export const oauthConnection = pgTable(
  'oauth_connection',
  {
    id: text().primaryKey(),
    accountId: text()
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    // No action, not cascade: a client someone approved is never deleted from
    // under the connection (the purge job skips it; a race makes the delete
    // fail). "No action" is checked at the end of the statement, so deleting
    // an account still works when its cascade removes both the account's
    // connection and a client it registered.
    clientId: text()
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'no action' }),
    access: text().notNull(),
    // The host the consent page showed and the person approved: the client id
    // URL's host for a CIMD client, or else the host of the redirect URI in
    // that authorisation request. Kept so the connected apps page names the
    // same host, whatever else the client registered.
    clientHost: text(),
    // The hash of the authorisation code this approval issued (the plugin's
    // `authorizationCodeId`, SHA-256 base64url). The plugin copies it onto
    // every access and refresh token descended from the code, refreshed ones
    // included, so a token acts only through the connection whose code issued
    // it. Null only on a revoked row made before migration 0025: migration
    // 0026 revoked any live one, and a CHECK keeps every live row bound.
    authorizationCodeId: text(),
    createdAt: timestampColumn().notNull(),
    // Set by the first request a token of this connection authenticates.
    firstUsedAt: timestampColumn(),
    lastUsedAt: timestampColumn(),
    revokedAt: timestampColumn(),
  },
  (table) => [
    check('oauth_connection_access_check', oneOfAccessLevels),
    check('oauth_connection_bound_check', sql`revoked_at is not null or authorization_code_id is not null`),
    index('oauth_connection_account_id_idx').on(table.accountId),
    // A person may have several connections to one client: each approval is its own (ADR-0019).
    index('oauth_connection_account_client_idx').on(table.accountId, table.clientId),
    uniqueIndex('oauth_connection_authorization_code_id_idx').on(table.authorizationCodeId),
  ],
)

/** The workspaces a connection reaches. A workspace not listed is not reachable through it. */
export const oauthConnectionWorkspace = pgTable(
  'oauth_connection_workspace',
  {
    connectionId: text()
      .notNull()
      .references(() => oauthConnection.id, { onDelete: 'cascade' }),
    workspaceId: text()
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ name: 'oauth_connection_workspace_pkey', columns: [table.connectionId, table.workspaceId] }),
    index('oauth_connection_workspace_workspace_id_idx').on(table.workspaceId),
  ],
)
