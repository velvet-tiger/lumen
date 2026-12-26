import { z } from 'zod'

import { CLIENT_IP_HEADER_INTERNAL, boundlessTrustedProxies, clientIpSourceOf, invalidTrustedProxies } from './auth/clientIp.ts'
import type { ClientIpSource } from './auth/clientIp.ts'
import { isAllowedDomain } from './auth/signInPolicy.ts'

/**
 * The one place Lumen reads its environment.
 *
 * Each entry point parses what it needs at boot and fails before doing any
 * work if a value is missing or malformed. Nothing else in `packages/server/src` reads
 * `process.env`; it receives a parsed config as an argument instead.
 */

export type EnvironmentSource = Readonly<Record<string, string | undefined>>

export const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const
export type LogLevel = (typeof LOG_LEVELS)[number]

/** A configuration problem, reported at boot as a message rather than a stack. */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ConfigError'
  }
}

const postgresUrl = z.url({
  protocol: /^postgres(ql)?$/u,
  error: (issue) => (issue.input === undefined ? 'is not set' : 'must be a postgres:// URL'),
})

const databaseSchema = z.object({
  DATABASE_URL: postgresUrl,
  LOG_LEVEL: z.enum(LOG_LEVELS),
})

/** A bare lowercase DNS name such as `example.com`. No scheme, port, path or wildcard. */
const DOMAIN_PATTERN = /^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u

/**
 * The Google Workspace domains whose addresses may sign in, comma-separated.
 * Lowercase is required rather than applied, so a typo in the deployed value
 * fails at boot instead of quietly allowing a different domain.
 */
const allowedDomains = z
  .string({ error: (issue) => (issue.input === undefined ? 'is not set' : 'must be a string') })
  .transform((value) => value.split(',').map((domain) => domain.trim()))
  .pipe(
    z
      .array(z.string().regex(DOMAIN_PATTERN, 'each entry must be a lowercase domain such as example.com'))
      .min(1)
      .refine((domains) => new Set(domains).size === domains.length, 'must not list a domain twice'),
  )

const requiredText = z.string({ error: 'is not set' }).min(1, 'is not set')

/** Hosts where plain http is allowed: a developer's own machine. */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1'])

/**
 * The public origin people open Lumen at. Google redirects back to it, and
 * Better Auth builds every callback and cookie from it. So it must be a bare
 * origin, and https anywhere but a developer's own machine, or session
 * cookies would travel unencrypted.
 */
const publicOrigin = z
  .url({
    protocol: /^https?$/u,
    error: (issue) => (issue.input === undefined ? 'is not set' : 'must be an http:// or https:// URL'),
  })
  .superRefine((value, context) => {
    const url = new URL(value)

    if (url.protocol !== 'https:' && !LOOPBACK_HOSTS.has(url.hostname)) {
      context.addIssue({ code: 'custom', message: 'must be https unless the host is localhost or 127.0.0.1' })
    }

    if (url.pathname !== '/' || url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
      context.addIssue({ code: 'custom', message: 'must be an origin only, such as https://lumen.example.com, with no path, query, fragment or credentials' })
    }
  })

const authSchema = z.object({
  // Better Auth signs and encrypts with this. 32 characters is its own minimum.
  BETTER_AUTH_SECRET: z.string({ error: 'is not set' }).min(32, 'must be at least 32 characters'),
  BETTER_AUTH_URL: publicOrigin,
  GOOGLE_CLIENT_ID: requiredText,
  GOOGLE_CLIENT_SECRET: requiredText,
  AUTH_ALLOWED_DOMAINS: allowedDomains,
})

/**
 * An S3-compatible endpoint, such as `http://localhost:8333` for the local
 * emulator. https unless it is on the developer's own machine, because the
 * signed requests carry the files.
 */
const storageEndpoint = z
  .url({
    protocol: /^https?$/u,
    error: (issue) => (issue.input === undefined ? 'is not set' : 'must be an http:// or https:// URL'),
  })
  .superRefine((value, context) => {
    const url = new URL(value)

    if (url.protocol !== 'https:' && !LOOPBACK_HOSTS.has(url.hostname)) {
      context.addIssue({ code: 'custom', message: 'must be https unless the host is localhost or 127.0.0.1' })
    }

    if (url.search !== '' || url.hash !== '' || url.username !== '' || url.password !== '') {
      context.addIssue({ code: 'custom', message: 'must have no query, fragment or credentials. Put the keys in S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY' })
    }
  })

/** An S3 bucket name: 3 to 63 lowercase letters, digits, dots and hyphens. */
const bucketName = z
  .string({ error: 'is not set' })
  .regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u, 'must be a bucket name: 3 to 63 lowercase letters, digits, dots and hyphens')

/** `true` or `false`, written out. Anything else is a typo, not a default. */
const strictBoolean = z
  .enum(['true', 'false'], { error: (issue) => (issue.input === undefined ? 'is not set' : 'must be true or false') })
  .transform((value) => value === 'true')

const storageShape = {
  S3_ENDPOINT: storageEndpoint,
  S3_REGION: requiredText,
  S3_BUCKET: bucketName,
  S3_ACCESS_KEY_ID: requiredText,
  S3_SECRET_ACCESS_KEY: requiredText,
  S3_FORCE_PATH_STYLE: strictBoolean,
}

/**
 * The largest attachment, in bytes, when ATTACHMENT_MAX_BYTES is not set:
 * 25 MiB. A proposal to confirm (plan §12). Set the variable to change it.
 */
export const ATTACHMENT_MAX_BYTES_DEFAULT = 26_214_400

/**
 * The most ATTACHMENT_MAX_BYTES may be: 100 MiB. An upload is buffered whole
 * in the API's memory, about twice over, and a few run at once, so the
 * ceiling keeps their sum within what a small host holds (ADR-0023).
 */
export const ATTACHMENT_MAX_BYTES_CEILING = 104_857_600

const attachmentMaxBytes = z
  .string()
  .regex(/^[0-9]{1,10}$/u, 'must be a whole number of bytes, such as 26214400')
  .transform(Number)
  .pipe(z.number().int().min(1, 'must be at least 1').max(ATTACHMENT_MAX_BYTES_CEILING, `must be at most ${ATTACHMENT_MAX_BYTES_CEILING} (100 MiB)`))
  .optional()

/**
 * The key that seals the Kelpie workspace keys Lumen must send again
 * (ADR-0024): 32 random bytes, base64 encoded. Losing it makes every saved Kelpie
 * key unreadable, so each connection must be made again.
 */
const secretEncryptionKey = z
  .string({ error: (issue) => (issue.input === undefined ? 'is not set' : 'must be a string') })
  .regex(/^[A-Za-z0-9+/]{43}=$/u, 'must be 32 random bytes, base64 encoded, such as the output of `openssl rand -base64 32`')
  .transform((value) => Buffer.from(value, 'base64'))

/** The same key for an instance with nothing to seal. Empty counts as unset, because `.env.example` lists it empty. */
const unneededSecretEncryptionKey = z.preprocess((value) => (value === '' ? undefined : value), secretEncryptionKey.optional())

/**
 * The address that becomes the first platform admin. Optional. An
 * empty value counts as unset, because `.env.example` lists it empty.
 */
const bootstrapAdminEmail = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim().length === 0 ? null : value.trim().toLowerCase()))
  .pipe(z.email('must be an email address').nullable())

/** An HTTP header name: a token of RFC 9110. */
const HEADER_NAME_PATTERN = /^[!#$%&'*+.^_`|~0-9a-z-]+$/u

/**
 * The header a proxy writes the client's address in, lowercased. Optional. An
 * empty value counts as unset, because `.env.example` lists it empty.
 */
const clientIpHeader = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim().length === 0 ? null : value.trim().toLowerCase()))
  .pipe(
    z
      .string()
      .regex(HEADER_NAME_PATTERN, 'must be one header name, such as x-forwarded-for')
      .refine((name) => name !== CLIENT_IP_HEADER_INTERNAL, `must not be ${CLIENT_IP_HEADER_INTERNAL}, which Lumen writes itself`)
      .refine((name) => name !== 'forwarded', 'must not be Forwarded, whose format Lumen does not read. Use a header that holds only addresses')
      .nullable(),
  )

/**
 * The proxies whose header is believed: IP addresses and CIDR ranges,
 * comma-separated. Optional, and empty counts as unset. An empty entry
 * between commas is a typo, and is refused. So is a range of every address.
 */
const trustedProxies = z
  .string()
  .optional()
  .transform((value) => (value === undefined || value.trim().length === 0 ? [] : value.split(',').map((entry) => entry.trim())))
  .superRefine((entries, context) => {
    const invalid = invalidTrustedProxies(entries)
    const boundless = boundlessTrustedProxies(entries)

    if (invalid.length > 0) {
      context.addIssue({ code: 'custom', message: `each entry must be an IP address or a CIDR range such as 10.0.0.0/8. Not valid: ${invalid.map((entry) => JSON.stringify(entry)).join(', ')}` })
    }

    if (boundless.length > 0) {
      context.addIssue({ code: 'custom', message: `must not trust every address, as ${boundless.join(', ')} does. List your proxies, or set only CLIENT_IP_HEADER if you do not know their addresses` })
    }
  })

const serverSchema = databaseSchema
  .extend(authSchema.shape)
  .extend(storageShape)
  .extend({
    PORT: z.coerce.number().int().min(1).max(65535),
    ATTACHMENT_MAX_BYTES: attachmentMaxBytes,
    SECRET_ENCRYPTION_KEY: secretEncryptionKey,
    BOOTSTRAP_ADMIN_EMAIL: bootstrapAdminEmail,
    CLIENT_IP_HEADER: clientIpHeader,
    TRUSTED_PROXIES: trustedProxies,
  })

// The worker opens the sealed Kelpie keys too, to refresh references when Kelpie's webhook says an item changed.
const workerSchema = databaseSchema.extend(storageShape).extend({ SECRET_ENCRYPTION_KEY: secretEncryptionKey })

const serverSchemaWithoutKey = serverSchema.extend({ SECRET_ENCRYPTION_KEY: unneededSecretEncryptionKey })
const workerSchemaWithoutKey = workerSchema.extend({ SECRET_ENCRYPTION_KEY: unneededSecretEncryptionKey })

const testStorageSchema = z.object({ ...storageShape, S3_BUCKET: z.string().optional(), S3_TEST_BUCKET: bucketName })

const memberToolSchema = databaseSchema.extend(authSchema.shape)

const invitationSchema = databaseSchema.extend({
  AUTH_ALLOWED_DOMAINS: allowedDomains,
})

const testSchema = z.object({
  TEST_DATABASE_URL: postgresUrl,
  // Set by Vitest in each worker. Absent outside a test run.
  VITEST_POOL_ID: z.string().regex(/^[0-9]+$/u).optional(),
})

export interface DatabaseConfig {
  readonly databaseUrl: string
  readonly logLevel: LogLevel
}

export interface AuthConfig {
  readonly secret: string
  /** The public origin, for example `http://localhost:5173` in development. */
  readonly url: string
  readonly googleClientId: string
  readonly googleClientSecret: string
  /** Lowercase, at least one, no duplicates. */
  readonly allowedDomains: readonly string[]
  /**
   * BOOTSTRAP_ADMIN_EMAIL, normalised, or null when unset. While no platform
   * admin has ever been granted, this address may sign in without an
   * invitation and becomes the first platform admin.
   */
  readonly bootstrapAdminEmail: string | null
}

/** Where attachments are stored (ADR-0023): an S3-compatible bucket. */
export interface ObjectStorageConfig {
  readonly endpoint: string
  readonly region: string
  readonly bucket: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  /** True for an emulator or a provider that wants `endpoint/bucket/key` rather than `bucket.endpoint/key`. */
  readonly forcePathStyle: boolean
}

export interface AttachmentConfig {
  /** The largest file one upload may hold, in bytes. */
  readonly maxBytes: number
}

export interface ServerConfig extends DatabaseConfig {
  readonly port: number
  /** Where a client's IP address comes from: CLIENT_IP_HEADER, TRUSTED_PROXIES and whether BETTER_AUTH_URL is https. */
  readonly clientIpSource: ClientIpSource
  readonly auth: AuthConfig
  readonly storage: ObjectStorageConfig
  readonly attachments: AttachmentConfig
  /** The 32-byte key that seals Kelpie workspace keys (ADR-0024). Never logged. Null only when it is not required and not set. */
  readonly secretEncryptionKey: Buffer | null
}

/** Config for the worker: the database, the bucket the attachment orphan sweep reads, and the key that opens saved Kelpie keys. */
export interface WorkerConfig extends DatabaseConfig {
  readonly storage: ObjectStorageConfig
  /** As in `ServerConfig`. */
  readonly secretEncryptionKey: Buffer | null
}

export interface ServiceConfigOptions {
  /** False for an instance without Kelpie, the one thing the key seals for. A key that is set is still checked. */
  readonly encryptionKeyRequired?: boolean
}

/** The key, for code that runs only when `encryptionKeyRequired` was true. */
export function requiredEncryptionKey({ secretEncryptionKey: key }: Pick<ServerConfig, 'secretEncryptionKey'>): Buffer {
  if (key === null) {
    throw new Error('The config was parsed without requiring SECRET_ENCRYPTION_KEY, and this needs it')
  }

  return key
}

/** Config for `lumen invite`: the database, and the domains an invitation may name. */
export interface InvitationConfig extends DatabaseConfig {
  readonly allowedDomains: readonly string[]
}

/**
 * Config for `lumen member`, which calls the organization plugin and so builds
 * the same authenticator as the server. It needs no port.
 */
export interface MemberToolConfig extends DatabaseConfig {
  readonly auth: AuthConfig
}

export interface TestConfig {
  readonly testDatabaseUrl: string
  readonly vitestPoolId: string | null
}

function parse<Schema extends z.ZodType>(schema: Schema, source: EnvironmentSource): z.infer<Schema> {
  const result = schema.safeParse(source)

  if (!result.success) {
    const problems = result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
    throw new ConfigError(
      `Invalid environment. Set each variable named below, in the environment or in the .env file of the app that runs Lumen.\n  ${problems.join('\n  ')}`,
    )
  }

  return result.data
}

/** Config for anything that only talks to the database: migrations and the worker. */
export function parseDatabaseConfig(source: EnvironmentSource): DatabaseConfig {
  const parsed = parse(databaseSchema, source)

  return { databaseUrl: parsed.DATABASE_URL, logLevel: parsed.LOG_LEVEL }
}

/**
 * Variables Better Auth 1.7.28 reads from the environment itself, and that
 * would override what Lumen passes it (checked in its source):
 *
 * - BETTER_AUTH_SECRETS replaces the signing secret with a rotation list.
 * - BETTER_AUTH_TRUSTED_ORIGINS adds origins that may call the auth endpoints.
 * - BETTER_AUTH_TELEMETRY turns on usage reporting, and
 *   BETTER_AUTH_TELEMETRY_ENDPOINT says where it goes.
 *
 * Lumen configures all of this in code, so any of them being set is a
 * mistake. The server refuses to start rather than run with them.
 */
export const FORBIDDEN_AUTH_VARIABLES = [
  'BETTER_AUTH_SECRETS',
  'BETTER_AUTH_TRUSTED_ORIGINS',
  'BETTER_AUTH_TELEMETRY',
  'BETTER_AUTH_TELEMETRY_ENDPOINT',
] as const

function refuseForbiddenAuthVariables(source: EnvironmentSource): void {
  const present = FORBIDDEN_AUTH_VARIABLES.filter((name) => source[name] !== undefined)

  if (present.length > 0) {
    throw new ConfigError(
      `Unset ${present.join(', ')}. Better Auth reads these itself and they would override how Lumen configures sign-in. Lumen sets the secret, trusted origins and telemetry in code.`,
    )
  }
}

function storageOf(parsed: {
  readonly S3_ENDPOINT: string
  readonly S3_REGION: string
  readonly S3_ACCESS_KEY_ID: string
  readonly S3_SECRET_ACCESS_KEY: string
  readonly S3_FORCE_PATH_STYLE: boolean
}, bucket: string): ObjectStorageConfig {
  return {
    endpoint: parsed.S3_ENDPOINT,
    region: parsed.S3_REGION,
    bucket,
    accessKeyId: parsed.S3_ACCESS_KEY_ID,
    secretAccessKey: parsed.S3_SECRET_ACCESS_KEY,
    forcePathStyle: parsed.S3_FORCE_PATH_STYLE,
  }
}

/** Config for the background worker. It refuses to start without the bucket, which the orphan sweep needs, or the key that opens saved Kelpie keys when the instance has Kelpie. */
export function parseWorkerConfig(source: EnvironmentSource, { encryptionKeyRequired = true }: ServiceConfigOptions = {}): WorkerConfig {
  const parsed = parse(encryptionKeyRequired ? workerSchema : workerSchemaWithoutKey, source)

  return { databaseUrl: parsed.DATABASE_URL, logLevel: parsed.LOG_LEVEL, storage: storageOf(parsed, parsed.S3_BUCKET), secretEncryptionKey: parsed.SECRET_ENCRYPTION_KEY ?? null }
}

/**
 * Config for the tests that need the object storage emulator. The bucket is
 * S3_TEST_BUCKET, so tests never touch development files. Tests fail, not
 * skip, without it.
 */
export function parseTestStorageConfig(source: EnvironmentSource): ObjectStorageConfig {
  const parsed = parse(testStorageSchema, source)

  return storageOf(parsed, parsed.S3_TEST_BUCKET)
}

/** Config for the web service. */
export function parseServerConfig(source: EnvironmentSource, { encryptionKeyRequired = true }: ServiceConfigOptions = {}): ServerConfig {
  refuseForbiddenAuthVariables(source)
  const parsed = parse(encryptionKeyRequired ? serverSchema : serverSchemaWithoutKey, source)

  return {
    databaseUrl: parsed.DATABASE_URL,
    logLevel: parsed.LOG_LEVEL,
    port: parsed.PORT,
    clientIpSource: clientIpSourceOf({ publicUrl: parsed.BETTER_AUTH_URL, header: parsed.CLIENT_IP_HEADER, trustedProxies: parsed.TRUSTED_PROXIES }),
    storage: storageOf(parsed, parsed.S3_BUCKET),
    attachments: { maxBytes: parsed.ATTACHMENT_MAX_BYTES ?? ATTACHMENT_MAX_BYTES_DEFAULT },
    secretEncryptionKey: parsed.SECRET_ENCRYPTION_KEY ?? null,
    auth: {
      secret: parsed.BETTER_AUTH_SECRET,
      url: parsed.BETTER_AUTH_URL,
      googleClientId: parsed.GOOGLE_CLIENT_ID,
      googleClientSecret: parsed.GOOGLE_CLIENT_SECRET,
      allowedDomains: parsed.AUTH_ALLOWED_DOMAINS,
      bootstrapAdminEmail: checkedBootstrapAdminEmail(parsed.BOOTSTRAP_ADMIN_EMAIL, parsed.AUTH_ALLOWED_DOMAINS),
    },
  }
}

/** Refuses a bootstrap address sign-in would refuse anyway, so a typo fails at boot. */
function checkedBootstrapAdminEmail(email: string | null, allowedDomains: readonly string[]): string | null {
  if (email !== null && !isAllowedDomain(email, allowedDomains)) {
    throw new ConfigError(`Invalid environment.\n  BOOTSTRAP_ADMIN_EMAIL: must be in a domain AUTH_ALLOWED_DOMAINS lists (${allowedDomains.join(', ')})`)
  }

  return email
}

/** Config for the `lumen member` script. Refuses the same variables as the server. */
export function parseMemberToolConfig(source: EnvironmentSource): MemberToolConfig {
  refuseForbiddenAuthVariables(source)
  const parsed = parse(memberToolSchema, source)

  return {
    databaseUrl: parsed.DATABASE_URL,
    logLevel: parsed.LOG_LEVEL,
    auth: {
      secret: parsed.BETTER_AUTH_SECRET,
      url: parsed.BETTER_AUTH_URL,
      googleClientId: parsed.GOOGLE_CLIENT_ID,
      googleClientSecret: parsed.GOOGLE_CLIENT_SECRET,
      allowedDomains: parsed.AUTH_ALLOWED_DOMAINS,
      // `lumen member` signs nobody in, so the first-admin setting has no part here.
      bootstrapAdminEmail: null,
    },
  }
}

/** Config for the scripts that need AUTH_ALLOWED_DOMAINS: `lumen invite` and `lumen revoke`. */
export function parseInvitationConfig(source: EnvironmentSource): InvitationConfig {
  const parsed = parse(invitationSchema, source)

  return { databaseUrl: parsed.DATABASE_URL, logLevel: parsed.LOG_LEVEL, allowedDomains: parsed.AUTH_ALLOWED_DOMAINS }
}

/** Config for the test suite. Tests fail, not skip, without a test database. */
export function parseTestConfig(source: EnvironmentSource): TestConfig {
  const parsed = parse(testSchema, source)

  return { testDatabaseUrl: parsed.TEST_DATABASE_URL, vitestPoolId: parsed.VITEST_POOL_ID ?? null }
}
