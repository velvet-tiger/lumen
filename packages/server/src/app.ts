import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'

import { AUTH_BASE_PATH } from './auth/createAuth.ts'
import type { Authenticator } from './auth/createAuth.ts'
import { OAUTH_REGISTRATION_MAX_BYTES, OAUTH_TOKEN_REQUEST_MAX_BYTES } from './auth/oauthProviderPlugin.ts'
import type { Logger } from './logger.ts'
import { MCP_REQUEST_TIMEOUT_MS, mcpRoutes } from './mcp/mcpRoutes.ts'
import { shippedMcpTools } from './mcp/tools/shippedTools.ts'
import { extensionTools } from './mcp/tools/extensionTools.ts'
import type { RateLimiting } from './rateLimit/rateLimitRefusal.ts'
import type { RunningExtension } from './extensions/runExtension.ts'
import type { InstanceSections } from './instance/sections.ts'
import type { RecordTypeRegistry } from './records/recordTypes.ts'
import { activityRoutes } from './routes/activity.ts'
import { adminRoutes } from './routes/admin.ts'
import { apiKeyRoutes } from './routes/apiKeys.ts'
import { attachmentRoutes } from './routes/attachments.ts'
import { auditRoutes } from './routes/audit.ts'
import { contractingEntityRoutes } from './routes/contractingEntities.ts'
import { coverageRoutes } from './routes/coverage.ts'
import { extensionRoutes } from './routes/extensions.ts'
import { externalRefRoutes } from './routes/externalRefs.ts'
import { handbookRoutes } from './routes/handbook.ts'
import { healthRoutes } from './routes/health.ts'
import { kelpieRoutes } from './routes/kelpieConnections.ts'
import { kelpieWebhookRoutes } from './routes/kelpieWebhooks.ts'
import { linkRoutes } from './routes/links.ts'
import { oauthRoutes } from './routes/oauth.ts'
import { recordRoutes } from './routes/records.ts'
import { searchRoutes } from './routes/search.ts'
import { guardAuthEndpoints } from './routes/requireSession.ts'
import { sectionRoutes } from './routes/sections.ts'
import { sessionRoutes } from './routes/session.ts'
import { tagRoutes } from './routes/tags.ts'
import { workspaceRoutes } from './routes/workspaces.ts'
import { safeErrorMessage } from './safeErrorMessage.ts'
import type { ActivityService } from './services/activity.ts'
import type { ApiKeyService } from './services/apiKeys.ts'
import type { AttachmentService } from './services/attachments.ts'
import type { AuditService } from './services/audit.ts'
import type { ContractingEntityService } from './services/contractingEntities.ts'
import type { CoverageService } from './services/coverage.ts'
import type { ExternalRefService } from './services/externalRefs.ts'
import type { HandbookService } from './services/handbook.ts'
import type { DatabaseProbe } from './services/health.ts'
import type { KelpieConnectionService } from './services/kelpieConnections.ts'
import type { KelpieMemberService } from './services/kelpieMembers.ts'
import type { KelpieWebhookService } from './services/kelpieWebhooks.ts'
import type { LinkService } from './services/links.ts'
import type { OAuthConnectionService } from './services/oauthConnections.ts'
import type { PlatformAdminService } from './services/platformAdmin.ts'
import type { RecordService } from './services/records.ts'
import type { SearchService } from './services/search.ts'
import type { SessionAccessRules } from './services/session.ts'
import type { TagService } from './services/tags.ts'
import type { WorkspaceService } from './services/workspaces.ts'
import { serveWebBundle } from './webBundle.ts'

/** How long /healthz gives the database before reporting it unavailable. */
export const HEALTH_TIMEOUT_MS = 2_000

export interface AppDependencies {
  readonly logger: Logger
  readonly probe: DatabaseProbe
  /** Sign-in. Owns every path under AUTH_BASE_PATH. */
  readonly auth: Authenticator
  /** Who may keep a session: checked on every session read. */
  readonly sessionAccess: SessionAccessRules
  /** Workspaces, members and workspace invitations. */
  readonly workspaces: WorkspaceService
  /** Workspace API keys: created by owners, checked on each request that carries one (VEL-542). */
  readonly apiKeys: ApiKeyService
  /** MCP clients a person connected with OAuth: consent, connected apps, and token checks on `/mcp` (VEL-550). */
  readonly oauthConnections: OAuthConnectionService
  /** Reading the audit log. Writing it is part of each change, never a route. */
  readonly audit: AuditService
  /** A workspace's activity feed: its changes in a time window, newest first (VEL-551). */
  readonly activity: ActivityService
  /** What a platform admin does from the admin screens. */
  readonly admin: PlatformAdminService
  /** The organisation's contracting entities: anyone reads them, a platform admin changes them (ADR-0025). */
  readonly contractingEntities: ContractingEntityService
  /** Records of every type in `recordTypes`. */
  readonly records: RecordService
  /** The types the record routes describe. The same registry the record service checks writes against. */
  readonly recordTypes: RecordTypeRegistry
  /** Links between records, checked against `recordTypes`. */
  readonly links: LinkService
  /** How ready a Framework's obligations are, from its records and links (VEL-567, decision 131). */
  readonly coverage: CoverageService
  /** External references on records, such as a Vendor's Kelpie company (VEL-557, ADR-0026). */
  readonly externalRefs: ExternalRefService
  /** Full-text search and title suggestions over every record the caller can read (VEL-538). */
  readonly search: SearchService
  /** Files on records, stored in object storage and served through Lumen (VEL-530, ADR-0023). */
  readonly attachments: AttachmentService
  /** The largest attachment, in bytes (ATTACHMENT_MAX_BYTES). The upload route caps its body from it. */
  readonly attachmentMaxBytes: number
  /** Milliseconds an upload's body may take to arrive. Left out: the route's 60-second default. Tests pass a short one. */
  readonly attachmentUploadReadTimeoutMs?: number
  /** Each workspace's tags. A record's tags change through `records`. */
  readonly tags: TagService
  /** A workspace's Kelpie Cloud connection, for owners (VEL-556, ADR-0024). Session cookie only. */
  readonly kelpie: KelpieConnectionService
  /** Persons matched to the members of each connected Kelpie workspace, read live (VEL-561). */
  readonly kelpieMembers: KelpieMemberService
  /** Signed deliveries from Lumen's webhook in Kelpie, which queue reference refreshes (VEL-562, ADR-0028). No session: the signature is the credential. */
  readonly kelpieWebhooks: KelpieWebhookService
  /** Each workspace's handbook tree. A Page's content changes through `records`. */
  readonly handbook: HandbookService
  /** The instance's rail sections, which `/v1/sections` serves to the UI (VEL-586). */
  readonly sections: InstanceSections
  /** The instance's own routes and tools, connected to core's services (VEL-762, ADR-0033). */
  readonly extensions: readonly RunningExtension[]
  /**
   * Per-credential request limits on `/v1` and `/mcp` (VEL-549). Not on
   * /healthz, and not on Better Auth's own paths, which have sign-in limits of
   * their own.
   */
  readonly rateLimits: RateLimiting
  /** The public origin (BETTER_AUTH_URL). Changes with a session cookie must come from it. */
  readonly publicOrigin: string
  /** Directory of the built UI to serve, or null to serve the API only (development, tests). */
  readonly webDirectory: string | null
}

/**
 * Builds the HTTP app. Routes are thin adapters over `services/`; anything that
 * touches the outside world arrives in `dependencies`.
 */
export function createApp(dependencies: AppDependencies): Hono {
  const app = new Hono()

  app.onError((error, c) => {
    dependencies.logger.error('unhandled request error', {
      method: c.req.method,
      path: c.req.path,
      // Never the raw message: a failed query's message holds its parameters.
      error: safeErrorMessage(error),
    })
    return c.json({ error: 'internal_error' }, 500)
  })

  app.route('/', healthRoutes({ probe: dependencies.probe, logger: dependencies.logger, timeoutMs: HEALTH_TIMEOUT_MS }))
  const sessionChecks = {
    auth: dependencies.auth,
    access: dependencies.sessionAccess,
    logger: dependencies.logger,
    apiKeys: dependencies.apiKeys,
    rateLimits: dependencies.rateLimits,
    publicOrigin: dependencies.publicOrigin,
  }

  app.route('/', sessionRoutes({ ...sessionChecks, workspaces: dependencies.workspaces, audit: dependencies.audit, admin: dependencies.admin }))
  app.route('/', auditRoutes({ ...sessionChecks, audit: dependencies.audit }))
  app.route('/', activityRoutes({ ...sessionChecks, activity: dependencies.activity }))
  app.route('/', workspaceRoutes({ ...sessionChecks, workspaces: dependencies.workspaces, publicOrigin: dependencies.publicOrigin }))
  app.route('/', apiKeyRoutes({ ...sessionChecks, apiKeys: dependencies.apiKeys, publicOrigin: dependencies.publicOrigin }))
  app.route(
    '/',
    oauthRoutes({ ...sessionChecks, oauthConnections: dependencies.oauthConnections, oauth: dependencies.auth.oauth, publicOrigin: dependencies.publicOrigin }),
  )
  app.route(
    '/',
    adminRoutes({ ...sessionChecks, admin: dependencies.admin, contractingEntities: dependencies.contractingEntities, publicOrigin: dependencies.publicOrigin }),
  )
  app.route('/', contractingEntityRoutes({ ...sessionChecks, contractingEntities: dependencies.contractingEntities, publicOrigin: dependencies.publicOrigin }))
  // Before the record routes, whose paths include these: the attachment group's
  // middleware then wraps theirs, so its Cache-Control is the one sent.
  app.route(
    '/',
    attachmentRoutes({
      ...sessionChecks,
      attachments: dependencies.attachments,
      maxBytes: dependencies.attachmentMaxBytes,
      publicOrigin: dependencies.publicOrigin,
      ...(dependencies.attachmentUploadReadTimeoutMs === undefined ? {} : { uploadReadTimeoutMs: dependencies.attachmentUploadReadTimeoutMs }),
    }),
  )
  app.route(
    '/',
    recordRoutes({
      ...sessionChecks,
      records: dependencies.records,
      registry: dependencies.recordTypes,
      kelpieMembers: dependencies.kelpieMembers,
      externalRefs: dependencies.externalRefs,
      publicOrigin: dependencies.publicOrigin,
    }),
  )
  app.route(
    '/',
    sectionRoutes({
      ...sessionChecks,
      sections: dependencies.sections,
      publicOrigin: dependencies.publicOrigin,
    }),
  )
  app.route('/', searchRoutes({ ...sessionChecks, search: dependencies.search, publicOrigin: dependencies.publicOrigin }))
  app.route('/', linkRoutes({ ...sessionChecks, links: dependencies.links, publicOrigin: dependencies.publicOrigin }))
  app.route('/', coverageRoutes({ ...sessionChecks, coverage: dependencies.coverage, publicOrigin: dependencies.publicOrigin }))
  app.route('/', externalRefRoutes({ ...sessionChecks, externalRefs: dependencies.externalRefs, publicOrigin: dependencies.publicOrigin }))
  app.route('/', tagRoutes({ ...sessionChecks, tags: dependencies.tags, publicOrigin: dependencies.publicOrigin }))
  // Kelpie's deliveries carry a signature, not a session or key, so this group takes none of the checks the others do.
  app.route('/', kelpieWebhookRoutes({ kelpieWebhooks: dependencies.kelpieWebhooks }))
  app.route('/', kelpieRoutes({ ...sessionChecks, kelpie: dependencies.kelpie, kelpieMembers: dependencies.kelpieMembers, publicOrigin: dependencies.publicOrigin }))
  app.route('/', handbookRoutes({ ...sessionChecks, handbook: dependencies.handbook, publicOrigin: dependencies.publicOrigin }))
  app.route('/', extensionRoutes({ ...sessionChecks, extensions: dependencies.extensions, workspaces: dependencies.workspaces }))
  // MCP takes a bearer token only, never the session cookie (ADR-0016).
  app.route(
    '/',
    mcpRoutes({
      logger: dependencies.logger,
      apiKeys: dependencies.apiKeys,
      oauthConnections: dependencies.oauthConnections,
      workspaces: dependencies.workspaces,
      tools: [
        ...shippedMcpTools({
          workspaces: dependencies.workspaces,
          registry: dependencies.recordTypes,
          records: dependencies.records,
          links: dependencies.links,
          coverage: dependencies.coverage,
          search: dependencies.search,
          attachments: dependencies.attachments,
          contractingEntities: dependencies.contractingEntities,
          externalRefs: dependencies.externalRefs,
        }),
        ...extensionTools(dependencies.extensions),
      ],
      publicOrigin: dependencies.publicOrigin,
      requestTimeoutMs: MCP_REQUEST_TIMEOUT_MS,
      rateLimits: dependencies.rateLimits,
    }),
  )
  // Better Auth routes its own paths: sign-in, the Google callback, sign-out,
  // and its session endpoints. The guard first ends any session whose access
  // was withdrawn, which Better Auth itself would still accept.
  // Open client registration needs no sign-in, so its body is capped before Better Auth reads it (VEL-550).
  app.use(`${AUTH_BASE_PATH}/oauth2/register`, bodyLimit({ maxSize: OAUTH_REGISTRATION_MAX_BYTES, onError: (c) => c.json({ error: 'invalid_client_metadata', error_description: 'The request is too large.' }, 413) }))
  // The token and revocation endpoints need no sign-in either, so their bodies are capped the same way.
  for (const path of ['oauth2/token', 'oauth2/revoke']) {
    app.use(`${AUTH_BASE_PATH}/${path}`, bodyLimit({ maxSize: OAUTH_TOKEN_REQUEST_MAX_BYTES, onError: (c) => c.json({ error: 'invalid_request', error_description: 'The request is too large.' }, 413) }))
  }
  app.on(['GET', 'POST'], `${AUTH_BASE_PATH}/*`, guardAuthEndpoints(sessionChecks), (c) => dependencies.auth.handle(c.req.raw))

  if (dependencies.webDirectory === null) {
    app.notFound((c) => c.json({ error: 'not_found' }, 404))
  } else {
    serveWebBundle(app, dependencies.webDirectory)
  }

  return app
}
