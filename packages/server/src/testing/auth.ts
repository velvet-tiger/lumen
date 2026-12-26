import { randomInt, randomUUID } from 'node:crypto'

import type { Hono } from 'hono'
import { vi } from 'vitest'
import { z } from 'zod'

import type { InstanceSections } from '../instance/sections.ts'
import { createApp } from '../app.ts'
import { createAuth } from '../auth/createAuth.ts'
import type { Authenticator } from '../auth/createAuth.ts'
import { mcpResourceOf } from '../auth/oauthProviderPlugin.ts'
import { createInvitationLookup } from '../auth/invitations.ts'
import type { AccessChangeActor } from '../auth/revocation.ts'
import type { AuthConfig } from '../config.ts'
import type { Database } from '../db/connection.ts'
import { createDatabaseProbe } from '../db/probe.ts'
import type { Extension } from '../extensions/extension.ts'
import { checkExtensions } from '../extensions/extensionChecks.ts'
import { startExtensions } from '../extensions/runExtension.ts'
import type { Logger } from '../logger.ts'
import { CREDENTIAL_RATE_LIMITS, createCredentialLimiter } from '../rateLimit/credentialLimiter.ts'
import type { CredentialLimitTable } from '../rateLimit/credentialLimiter.ts'
import { databaseRateLimitRecorder } from '../rateLimit/rateLimitRefusal.ts'
import type { RateLimiting } from '../rateLimit/rateLimitRefusal.ts'
import { createRecordTypeRegistry } from '../records/recordTypes.ts'
import type { RecordTypeRegistry } from '../records/recordTypes.ts'
import { createActivityService } from '../services/activity.ts'
import type { ActivityService } from '../services/activity.ts'
import { createApiKeyService } from '../services/apiKeys.ts'
import type { ClientIpSource } from '../auth/clientIp.ts'
import { createAuditService } from '../services/audit.ts'
import type { ApiKeyService } from '../services/apiKeys.ts'
import { createAttachmentService } from '../services/attachments.ts'
import type { AttachmentService } from '../services/attachments.ts'
import type { AuditService } from '../services/audit.ts'
import { createContractingEntityService } from '../services/contractingEntities.ts'
import type { ContractingEntityService } from '../services/contractingEntities.ts'
import { createPlatformAdminService } from '../services/platformAdmin.ts'
import type { PlatformAdminService } from '../services/platformAdmin.ts'
import type { KelpieConnectionService } from '../services/kelpieConnections.ts'
import type { KelpieMemberService } from '../services/kelpieMembers.ts'
import { createKelpieWebhookService } from '../services/kelpieWebhooks.ts'
import type { KelpieWebhookService } from '../services/kelpieWebhooks.ts'
import type { JobSender } from '../jobs/jobSender.ts'
import { createSecretCipher } from '../crypto/secretCipher.ts'
import type { ExternalRefService } from '../services/externalRefs.ts'
import { createHandbookService } from '../services/handbook.ts'
import type { HandbookService } from '../services/handbook.ts'
import { COVERAGE_LIMITS, createCoverageService } from '../services/coverage.ts'
import type { CoverageService } from '../services/coverage.ts'
import { createLinkService } from '../services/links.ts'
import type { LinkService } from '../services/links.ts'
import { createOAuthConnectionService } from '../services/oauthConnections.ts'
import type { OAuthConnectionService } from '../services/oauthConnections.ts'
import { createRecordService } from '../services/records.ts'
import { createSearchService } from '../services/search.ts'
import type { SearchService } from '../services/search.ts'
import { postgresSearchIndex } from '../search/postgresSearchIndex.ts'
import type { RecordService } from '../services/records.ts'
import type { SessionAccessRules } from '../services/session.ts'
import { createTagService } from '../services/tags.ts'
import type { TagService } from '../services/tags.ts'
import { createWorkspaceService } from '../services/workspaces.ts'
import type { WorkspaceService } from '../services/workspaces.ts'
import { createMemoryObjectStore } from '../storage/memoryObjectStore.ts'
import type { ObjectStore } from '../storage/objectStore.ts'
import type { InstanceProvider } from '../externalRefs/instanceProvider.ts'
import { checkProviders } from '../externalRefs/instanceProviderChecks.ts'
import type { KelpieClient } from '../kelpie/kelpieClient.ts'
import { NO_KELPIE_SERVICES } from '../kelpie/startKelpie.ts'
import { refusingKelpieClient, TEST_SECRET_ENCRYPTION_KEY, testExternalRefService, testKelpieMemberService, testKelpieService } from './kelpie.ts'
import { silentLogger } from './logger.ts'
import { FIXTURE_RECORD_TYPES, fixtureInstance } from './fixtureInstance/instance.ts'

/**
 * Sign-in for tests, with no network.
 *
 * The config is spelled out here rather than read from `.env`, so tests never
 * depend on a developer's real Google client. None of these values work
 * against Google.
 *
 * Google itself is replaced at one point: its token endpoint. A test drives
 * the real Better Auth flow (start sign-in, then the callback), and the stub
 * answers the code exchange with an ID token holding whatever claims the test
 * chose. Everything after that, the sign-in gate, the database writes and the
 * session cookie, is the real code.
 */

export const TEST_ALLOWED_DOMAIN = 'example.com'

/** The actor and surface the `make` commands record, for tests that call their functions directly. */
export const FROM_COMMAND_LINE = { actor: { kind: 'operator' }, surface: 'cli' } as const satisfies AccessChangeActor

export const testAuthConfig: AuthConfig = {
  secret: 'test-only-secret-at-least-32-characters-long',
  // Matches the origin Hono's `app.request` uses, so cookies and origin
  // checks behave as they would on one real host.
  url: 'http://localhost',
  googleClientId: 'test-client-id.example.invalid',
  googleClientSecret: 'test-client-secret',
  allowedDomains: [TEST_ALLOWED_DOMAIN],
  bootstrapAdminEmail: null,
}

/** Tests name a client by its `x-forwarded-for`, because `app.request` has no connection. */
export const TEST_CLIENT_IP_SOURCE: ClientIpSource = { kind: 'header', header: 'x-forwarded-for' }

const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'

/** Claims Google would put in the ID token. */
export interface GoogleClaims {
  readonly sub: string
  readonly email: string
  readonly email_verified: boolean
  readonly name: string
  readonly hd?: string
}

/** A fresh address in the allowed domain, so tests sharing a database never collide. */
export function uniqueEmail(label: string, domain: string = TEST_ALLOWED_DOMAIN): string {
  return `${label}-${randomUUID()}@${domain}`
}

/** Claims for a verified Workspace account at `email`. */
export function workspaceClaims(email: string, overrides: Partial<GoogleClaims> = {}): GoogleClaims {
  const domain = email.slice(email.lastIndexOf('@') + 1)

  return { sub: randomUUID(), email, email_verified: true, name: 'Test Person', hd: domain, ...overrides }
}

function base64Url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url')
}

/**
 * An unsigned ID token. Better Auth's Google provider decodes, rather than
 * verifies, the token it receives from the token endpoint over TLS (checked
 * in better-auth 1.7.28: `getUserInfo` calls `decodeJwt`). So an unsigned
 * token stands in for one here.
 */
function idToken(claims: GoogleClaims): string {
  const now = Math.floor(Date.now() / 1000)
  const payload = {
    iss: 'https://accounts.google.com',
    aud: testAuthConfig.googleClientId,
    iat: now,
    exp: now + 3600,
    ...claims,
  }

  return `${base64Url({ alg: 'none', typ: 'JWT' })}.${base64Url(payload)}.`
}

/**
 * Replaces `fetch` so Google's token endpoint answers with `claims`. Any other
 * request fails the test: sign-in must not reach anything else. Undo with
 * `vi.unstubAllGlobals()`.
 */
export function stubGoogleTokenEndpoint(claims: GoogleClaims): void {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: string | URL | Request) => {
      const url = input instanceof Request ? input.url : input.toString()

      if (url !== GOOGLE_TOKEN_ENDPOINT) {
        return Promise.reject(new Error(`Unexpected network request in a test: ${url}`))
      }

      const body = { access_token: 'test-access-token', token_type: 'Bearer', expires_in: 3600, id_token: idToken(claims) }

      return Promise.resolve(new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } }))
    }),
  )
}

/** A minimal cookie jar: enough to carry Better Auth's cookies from one request to the next. */
export class CookieJar {
  private readonly cookies = new Map<string, string>()
  private readonly raw = new Map<string, string>()

  store(response: Response): void {
    for (const header of response.headers.getSetCookie()) {
      const [pair = '', ...attributes] = header.split(';')
      const separator = pair.indexOf('=')
      const name = pair.slice(0, separator).trim()
      const value = pair.slice(separator + 1).trim()
      const expired = attributes.some((attribute) => attribute.trim().toLowerCase() === 'max-age=0')

      if (expired || value.length === 0) {
        this.cookies.delete(name)
        this.raw.delete(name)
      } else {
        this.cookies.set(name, value)
        this.raw.set(name, header)
      }
    }
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  names(): readonly string[] {
    return [...this.cookies.keys()]
  }

  /** The whole Set-Cookie header last stored for `name`, attributes included. */
  rawSetCookie(name: string): string | undefined {
    return this.raw.get(name)
  }
}

/** Builds the real authenticator over a test database. `config` defaults to testAuthConfig. */
export function createTestAuth(db: Database, logger: Logger, config: AuthConfig = testAuthConfig): Authenticator {
  return createAuth({ config, db, logger, invitations: createInvitationLookup(db), now: () => new Date() })
}

/** The session re-check rules over a test database: invited, not revoked, and in `config`'s domains. */
export function testSessionAccess(db: Database, config: AuthConfig = testAuthConfig): SessionAccessRules {
  return { allowedDomains: config.allowedDomains, isInvited: createInvitationLookup(db).isInvited }
}

/** The API key service over a test database, with the real authenticator and access rules. */
export function testApiKeyService(db: Database, config: AuthConfig = testAuthConfig): ApiKeyService {
  return createApiKeyService({ db, auth: createTestAuth(db, silentLogger, config), access: testSessionAccess(db, config), now: () => new Date() })
}

/** The OAuth connection service over a test database, with the real authenticator and access rules. */
export function testOAuthConnectionService(db: Database, config: AuthConfig = testAuthConfig, auth: Authenticator = createTestAuth(db, silentLogger, config)): OAuthConnectionService {
  return createOAuthConnectionService({
    db,
    oauth: auth.oauth,
    mcpResource: mcpResourceOf(new URL(config.url)),
    access: testSessionAccess(db, config),
    now: () => new Date(),
    logger: silentLogger,
  })
}

/**
 * Per-credential limits over a test database, writing real audit entries.
 * `limits` defaults to production's; `now` to the real clock. A test of the
 * limits passes small ones and a fake clock to `createTestApp`.
 */
export function testRateLimits(
  db: Database,
  limits: CredentialLimitTable = CREDENTIAL_RATE_LIMITS,
  now: () => number = Date.now,
): RateLimiting {
  return { limiter: createCredentialLimiter({ limits, now }), recordExceeded: databaseRateLimitRecorder(db) }
}

/** A job sender for tests that queue no job. Queuing one here is a test bug, so it rejects. */
export const refusingJobSender: JobSender = {
  send: () => Promise.reject(new Error('refusingJobSender: a test queued a job without passing a sender for it')),
}

/**
 * The app with real sign-in over a test database, serving the API only.
 * Record routes run with `recordTypes`, the production registry unless a test
 * passes another, such as `testRecordTypes` from `testing/records.ts`.
 * Requests are not limited unless a test passes `rateLimits`, so a test that
 * loops on requests never meets a 429 it did not ask for.
 */
export function createTestApp(
  db: Database,
  logger: Logger,
  config: AuthConfig = testAuthConfig,
  recordTypes: RecordTypeRegistry = FIXTURE_RECORD_TYPES,
  rateLimits: RateLimiting = noRateLimits,
  /** The link service's clock, for a test of the order of link changes. */
  linkClock: () => Date = () => new Date(),
  attachmentOptions: TestAppAttachments = {},
  /** The client Kelpie keys are checked and records read with. Left out: one that fails any call, so no test reaches Kelpie. */
  kelpieClient: KelpieClient = refusingKelpieClient,
  /** Queues the jobs Kelpie webhook deliveries ask for. Left out: one that fails, so no test queues a job it did not ask for. */
  kelpieJobs: JobSender = refusingJobSender,
  /** The clock the webhook route checks a delivery's time against. */
  kelpieWebhookClock: () => Date = () => new Date(),
  /** The instance's own routes and tools. Left out: the fixture instance's. */
  extensions: readonly Extension[] = fixtureInstance.extensions ?? [],
  /** The instance's external reference providers. Left out: the fixture instance's. Without `KELPIE_PROVIDER`, the app has no Kelpie. */
  externalRefProviders: readonly InstanceProvider[] = fixtureInstance.externalRefProviders ?? [],
  /** Where a client's IP address comes from. Left out: `x-forwarded-for`, because `app.request` has no connection. */
  clientIpSource: ClientIpSource = TEST_CLIENT_IP_SOURCE,
): Hono {
  // Checked for each app, because one check starts once.
  const { checked: providers, problems } = checkProviders(externalRefProviders, { createProviders: true })

  if (problems.length > 0) {
    throw new Error(`The external reference providers are invalid: ${problems.join('; ')}`)
  }

  const auth = createTestAuth(db, logger, config)
  const records = createRecordService({ db, registry: recordTypes, logger, now: () => new Date() })
  const links = createLinkService({ db, registry: recordTypes, logger, now: linkClock })
  const search = createSearchService({ db, registry: recordTypes, index: postgresSearchIndex(db), records })
  const attachmentMaxBytes = attachmentOptions.maxBytes ?? TEST_ATTACHMENT_MAX_BYTES

  return createApp({
    logger,
    probe: createDatabaseProbe(db),
    auth,
    sessionAccess: testSessionAccess(db, config),
    workspaces: createWorkspaceService({
      db,
      changes: auth.workspaces,
      logger,
      allowedDomains: config.allowedDomains,
      now: () => new Date(),
    }),
    activity: createActivityService({ db, registry: recordTypes, now: () => new Date() }),
    audit: createAuditService({ db }),
    admin: createPlatformAdminService({ db, changes: auth.workspaces, logger, allowedDomains: config.allowedDomains, now: () => new Date() }),
    contractingEntities: createContractingEntityService({ db, logger, now: () => new Date() }),
    records,
    recordTypes,
    search,
    links,
    // Checked for each app, because one check starts once.
    extensions: startExtensions(checkExtensions(extensions, { hasMigrations: true }), { db, records, links, search, logger, now: () => new Date() }),
    coverage: createCoverageService({ db, registry: recordTypes, now: () => new Date(), limits: COVERAGE_LIMITS }),
    externalRefs: testExternalRefService(db, recordTypes, records, kelpieClient, undefined, undefined, { kelpie: providers.kelpie, own: providers.startOwn({ logger, now: () => new Date() }) }),
    apiKeys: createApiKeyService({ db, auth, access: testSessionAccess(db, config), now: () => new Date() }),
    oauthConnections: testOAuthConnectionService(db, config, auth),
    tags: createTagService({ db, registry: recordTypes, logger, now: () => new Date() }),
    ...(providers.kelpie
      ? {
          kelpie: testKelpieService(db, kelpieClient),
          kelpieMembers: testKelpieMemberService(db, recordTypes, kelpieClient),
          kelpieWebhooks: createKelpieWebhookService({ db, cipher: createSecretCipher(TEST_SECRET_ENCRYPTION_KEY), jobs: kelpieJobs, logger, now: kelpieWebhookClock }),
        }
      : NO_KELPIE_SERVICES),
    handbook: createHandbookService({ db, registry: recordTypes, logger, now: () => new Date() }),
    attachments: createAttachmentService({
      db,
      registry: recordTypes,
      store: attachmentOptions.store ?? createMemoryObjectStore(),
      maxBytes: attachmentMaxBytes,
      logger,
      now: () => new Date(),
    }),
    attachmentMaxBytes,
    ...(attachmentOptions.uploadReadTimeoutMs === undefined ? {} : { attachmentUploadReadTimeoutMs: attachmentOptions.uploadReadTimeoutMs }),
    ...instanceRail,
    rateLimits,
    publicOrigin: config.url,
    clientIpSource,
    webDirectory: null,
  })
}

export interface SignInAttempt {
  /** The status of Google's redirect back to Lumen: a redirect either way. */
  readonly status: number
  /** Where Better Auth sent the browser after the callback. */
  readonly location: URL
  /** Cookies after the callback. Holds the session cookie when sign-in worked. */
  readonly jar: CookieJar
}

/**
 * A made-up client address in 10.0.0.0/8. Better Auth's rate limit counts per
 * client IP, in memory shared by every auth instance in the process. Giving
 * each test its own address keeps one test's requests out of another's count.
 */
export function testClientIp(): string {
  return `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`
}

export interface SignInOptions {
  /** The origin the browser is on. Defaults to testAuthConfig.url. */
  readonly origin?: string
  /** The client IP Better Auth sees. Defaults to a fresh one. */
  readonly clientIp?: string
}

/**
 * Runs the browser's side of a Google sign-in against `app`: start sign-in,
 * then return from Google with a code. Google's answer is `claims`.
 */
export async function signInWithGoogle(app: Hono, claims: GoogleClaims, options: SignInOptions = {}): Promise<SignInAttempt> {
  const origin = options.origin ?? testAuthConfig.url
  const clientIp = options.clientIp ?? testClientIp()
  const jar = new CookieJar()

  const start = await app.request('/v1/auth/sign-in/social', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin, 'x-forwarded-for': clientIp },
    body: JSON.stringify({ provider: 'google', callbackURL: '/', errorCallbackURL: '/' }),
  })

  if (start.status !== 200) {
    throw new Error(`Starting sign-in answered ${start.status}: ${await start.text()}`)
  }

  jar.store(start)
  const { url } = z.object({ url: z.url() }).parse(await start.json())
  const state = new URL(url).searchParams.get('state')

  if (state === null) {
    throw new Error(`The Google authorisation URL has no state: ${url}`)
  }

  stubGoogleTokenEndpoint(claims)

  const callback = await app.request(`/v1/auth/callback/google?code=test-code&state=${encodeURIComponent(state)}`, {
    headers: { cookie: jar.header(), 'x-forwarded-for': clientIp },
  })
  jar.store(callback)

  const location = callback.headers.get('location')

  if (location === null) {
    throw new Error(`The callback answered ${callback.status} with no redirect: ${await callback.text()}`)
  }

  return { status: callback.status, location: new URL(location, origin), jar }
}

/** A workspace change in a test where nobody can be signed in: a bug in the test. */
function noWorkspaceChanges(): Promise<never> {
  return Promise.reject(new Error('signedOutAuthenticator: nobody is signed in, so no workspace change can happen'))
}

/**
 * An authenticator for tests that do not exercise sign-in: nobody is signed
 * in, every auth path answers 404, and any workspace change is a test bug.
 */
export const signedOutAuthenticator: Authenticator = {
  handle: () => Promise.resolve(Response.json({ error: 'not_found' }, { status: 404 })),
  lookUpSession: () => Promise.resolve({ account: null, setCookies: [] }),
  revokeSessions: () => Promise.resolve(0),
  carriesSession: () => false,
  guardsPath: () => false,
  expiredSessionCookies: [],
  verifyApiKey: () => Promise.resolve({ kind: 'refused' }),
  oauth: {
    readConsentRequest: () => Promise.resolve(null),
    completeConsent: () => Promise.reject(new Error('signedOutAuthenticator: nobody is signed in, so nobody can give consent')),
    serverMetadata: () => Promise.resolve({}),
  },
  workspaces: {
    addMember: noWorkspaceChanges,
    updateMemberRole: noWorkspaceChanges,
    removeMember: noWorkspaceChanges,
    createInvitation: noWorkspaceChanges,
    cancelInvitation: noWorkspaceChanges,
    acceptInvitation: noWorkspaceChanges,
    rejectInvitation: noWorkspaceChanges,
    replaceInvitation: noWorkspaceChanges,
  },
}

/** Session rules that let nobody keep a session. Pairs with signedOutAuthenticator. */
export const noSessionAccess: SessionAccessRules = { allowedDomains: [], isInvited: () => Promise.resolve(false) }

/**
 * A workspace service for tests that do not exercise workspaces: every
 * account is in none, and anything else is a test bug. Pairs with
 * signedOutAuthenticator.
 */
export const noWorkspaces: WorkspaceService = {
  listForAccount: () => Promise.resolve([]),
  listForActor: () => Promise.resolve([]),
  getWorkspace: noWorkspaceChanges,
  listMembers: noWorkspaceChanges,
  changeMemberRole: noWorkspaceChanges,
  removeMember: noWorkspaceChanges,
  invite: noWorkspaceChanges,
  listInvitations: noWorkspaceChanges,
  cancelInvitation: noWorkspaceChanges,
  resendInvitation: noWorkspaceChanges,
  listReceivedInvitations: () => Promise.resolve([]),
  acceptInvitation: noWorkspaceChanges,
  declineInvitation: noWorkspaceChanges,
  grantRole: noWorkspaceChanges,
}

/** An audit service for tests that do not exercise it: nobody may read the log. Pairs with signedOutAuthenticator. */
export const noAuditLog: AuditService = {
  listEntries: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  canViewAuditLog: () => Promise.resolve(false),
}

/** An activity feed for tests that do not exercise it: every read is refused as not found. Pairs with signedOutAuthenticator. */
export const noActivityFeed: ActivityService = {
  list: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
}

/** A platform admin service for tests that do not exercise it: nobody is an admin. Pairs with signedOutAuthenticator. */
export const noPlatformAdmins: PlatformAdminService = {
  isPlatformAdmin: () => Promise.resolve(false),
  listWorkspaces: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  getWorkspace: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  createWorkspace: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  renameWorkspace: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  setMemberRole: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  listAccounts: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  inviteToSignIn: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  revokeAccess: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  reinstateAccess: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  redactRevision: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
}

const notFound = { kind: 'refused', refusal: 'not_found', issues: [] } as const

/** A record service for tests that never reach a record: every call is not_found, and nobody can own anything. */
export const noRecords: RecordService = {
  create: () => Promise.resolve(notFound),
  createIdempotent: () => Promise.resolve(notFound),
  get: () => Promise.resolve(notFound),
  list: () => Promise.resolve(notFound),
  listOwnerCandidates: () => Promise.resolve(notFound),
  ownerNames: () => Promise.resolve(new Map()),
  getPerson: () => Promise.resolve(notFound),
  update: () => Promise.resolve(notFound),
  archive: () => Promise.resolve(notFound),
  restore: () => Promise.resolve(notFound),
  revert: () => Promise.resolve(notFound),
  listRevisions: () => Promise.resolve(notFound),
  getRevision: () => Promise.resolve(notFound),
  hardDelete: () => Promise.resolve(notFound),
}

/** A search service for tests that never search: every call is not_found. */
export const noSearch: SearchService = {
  search: () => Promise.resolve(notFound),
  suggest: () => Promise.resolve(notFound),
}

/** A link service for tests that never reach a record: every call is not_found. */
export const noLinks: LinkService = {
  listForRecord: () => Promise.resolve(notFound),
  create: () => Promise.resolve(notFound),
  remove: () => Promise.resolve(notFound),
  listChanges: () => Promise.resolve(notFound),
}

/** A coverage service for tests that never reach a record: every call is not_found. */
export const noCoverage: CoverageService = {
  forFramework: () => Promise.resolve(notFound),
}

/** An external reference service for tests that never reach a record: every call is not_found. */
const externalRefNotFound = { kind: 'refused', refusal: 'not_found', issues: [], unavailable: null } as const

export const noExternalRefs: ExternalRefService = {
  list: () => Promise.resolve(externalRefNotFound),
  add: () => Promise.resolve(externalRefNotFound),
  remove: () => Promise.resolve(externalRefNotFound),
  refresh: () => Promise.resolve(externalRefNotFound),
  search: () => Promise.resolve(externalRefNotFound),
  contacts: () => Promise.resolve(externalRefNotFound),
  refreshItem: () => Promise.resolve({ kind: 'no_references' }),
}

/** A contracting entity service for tests that never reach one: every call answers not found. */
export const noContractingEntities: ContractingEntityService = {
  list: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  create: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  rename: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  archive: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
  restore: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
}

/** A tag service for tests that never reach a tag: every call is not_found. */
export const noTags: TagService = {
  list: () => Promise.resolve(notFound),
  create: () => Promise.resolve(notFound),
  rename: () => Promise.resolve(notFound),
  archive: () => Promise.resolve(notFound),
  restore: () => Promise.resolve(notFound),
  remove: () => Promise.resolve(notFound),
}

/** An OAuth connection service for tests that never reach one: every call answers as a stranger would, and no token is accepted. */
export const noOAuthConnections: OAuthConnectionService = {
  describeConsent: () => Promise.resolve(notFound),
  approve: () => Promise.resolve(notFound),
  deny: () => Promise.resolve(notFound),
  listMine: () => Promise.resolve(notFound),
  revokeMine: () => Promise.resolve(notFound),
  authenticate: () => Promise.resolve(null),
}

/** A key service for tests that never reach a key: every call answers as a stranger would. */
export const noApiKeys: ApiKeyService = {
  listMine: () => Promise.resolve(notFound),
  createMine: () => Promise.resolve(notFound),
  revokeMine: () => Promise.resolve(notFound),
  listForWorkspace: () => Promise.resolve(notFound),
  revokeInWorkspace: () => Promise.resolve(notFound),
  authenticate: () => Promise.resolve({ kind: 'refused' }),
}

/**
 * Limits for tests that never exercise them: every request is allowed, and
 * nothing is ever recorded. Pairs with signedOutAuthenticator.
 */
export const noRateLimits: RateLimiting = {
  limiter: { take: () => ({ kind: 'allowed' }) },
  recordExceeded: () => Promise.reject(new Error('noRateLimits: nothing is ever over its limit, so nothing can be recorded')),
}

/** An attachment service for tests that never reach a record: every call is not_found. */
export const noAttachments: AttachmentService = {
  list: () => Promise.resolve(notFound),
  checkUpload: () => Promise.resolve(notFound),
  upload: () => Promise.resolve(notFound),
  download: () => Promise.resolve(notFound),
  remove: () => Promise.resolve(notFound),
}

/** The attachment size limit the test app uses unless a test passes another: 1 MiB, so a test of the limit sends little. */
export const TEST_ATTACHMENT_MAX_BYTES = 1_048_576

/** What a test may change about the test app's attachments. */
export interface TestAppAttachments {
  /** Defaults to an empty memory store. Pass one to read or break what is stored. */
  readonly store?: ObjectStore
  readonly maxBytes?: number
  /** How long an upload's body may take to arrive. Left out: the route's default. */
  readonly uploadReadTimeoutMs?: number
}

/** A Kelpie connection service for tests that never reach one: every call is not_found. */
export const noKelpie: KelpieConnectionService = {
  read: () => Promise.resolve(notFound),
  connect: () => Promise.resolve(notFound),
  test: () => Promise.resolve(notFound),
  disconnect: () => Promise.resolve(notFound),
}

/** A Kelpie member service for tests that never reach a Person or a workspace: every call is not_found. */
export const noKelpieMembers: KelpieMemberService = {
  matchesForPerson: () => Promise.resolve(notFound),
  unmatched: () => Promise.resolve(notFound),
}

/** A Kelpie webhook service for tests that never send a delivery: every delivery is not_found. */
export const noKelpieWebhooks: KelpieWebhookService = {
  receive: () => Promise.resolve({ kind: 'refused', refusal: 'not_found' }),
}

/** A handbook service for tests that never reach a page: every call is not_found. */
export const noHandbook: HandbookService = {
  readTree: () => Promise.resolve(notFound),
  move: () => Promise.resolve(notFound),
}

/**
 * The instance's own rail, for apps that serve `/v1/sections` as the server
 * does. Spread into `createApp`'s dependencies.
 */
export const instanceRail: { readonly sections: InstanceSections } = {
  sections: fixtureInstance.sections,
}

/** A registry with no types, for tests that never reach a record. */
export const noRecordTypes: RecordTypeRegistry = createRecordTypeRegistry([])
