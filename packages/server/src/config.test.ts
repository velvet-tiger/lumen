import { describe, expect, it } from 'vitest'

import {
  ATTACHMENT_MAX_BYTES_DEFAULT,
  ConfigError,
  parseDatabaseConfig,
  parseInvitationConfig,
  parseServerConfig,
  parseTestConfig,
  parseTestStorageConfig,
  parseWorkerConfig,
} from './config.ts'

// Made-up values. None of them work against Google.
const secretEncryptionKey = Buffer.alloc(32, 0x42)

const valid = {
  DATABASE_URL: 'postgres://lumen:lumen@localhost:5432/lumen_dev',
  LOG_LEVEL: 'info',
  PORT: '3000',
  SECRET_ENCRYPTION_KEY: secretEncryptionKey.toString('base64'),
  BETTER_AUTH_SECRET: 'config-test-secret-not-for-any-real-use',
  BETTER_AUTH_URL: 'http://localhost:5173',
  GOOGLE_CLIENT_ID: 'config-test-client-id.example.invalid',
  GOOGLE_CLIENT_SECRET: 'config-test-client-secret',
  AUTH_ALLOWED_DOMAINS: 'example.com',
  S3_ENDPOINT: 'http://localhost:8333',
  S3_REGION: 'us-east-1',
  S3_BUCKET: 'lumen-attachments',
  S3_ACCESS_KEY_ID: 'config-test-access-key',
  S3_SECRET_ACCESS_KEY: 'config-test-secret-key',
  S3_FORCE_PATH_STYLE: 'true',
}

const storage = {
  endpoint: 'http://localhost:8333',
  region: 'us-east-1',
  bucket: 'lumen-attachments',
  accessKeyId: 'config-test-access-key',
  secretAccessKey: 'config-test-secret-key',
  forcePathStyle: true,
}

describe('parseServerConfig', () => {
  it('parses a complete environment', () => {
    expect(parseServerConfig(valid)).toEqual({
      databaseUrl: valid.DATABASE_URL,
      logLevel: 'info',
      port: 3000,
      clientIpSource: { kind: 'connection' },
      auth: {
        secret: valid.BETTER_AUTH_SECRET,
        url: 'http://localhost:5173',
        googleClientId: valid.GOOGLE_CLIENT_ID,
        googleClientSecret: valid.GOOGLE_CLIENT_SECRET,
        allowedDomains: ['example.com'],
        bootstrapAdminEmail: null,
      },
      storage,
      attachments: { maxBytes: ATTACHMENT_MAX_BYTES_DEFAULT },
      secretEncryptionKey,
    })
  })

  it('reads BOOTSTRAP_ADMIN_EMAIL, normalised, and treats an empty value as unset', () => {
    expect(parseServerConfig({ ...valid, BOOTSTRAP_ADMIN_EMAIL: ' First.Admin@Example.com ' }).auth.bootstrapAdminEmail).toBe('first.admin@example.com')
    expect(parseServerConfig({ ...valid, BOOTSTRAP_ADMIN_EMAIL: '' }).auth.bootstrapAdminEmail).toBeNull()
    expect(parseServerConfig({ ...valid, BOOTSTRAP_ADMIN_EMAIL: '   ' }).auth.bootstrapAdminEmail).toBeNull()
  })

  it('refuses a BOOTSTRAP_ADMIN_EMAIL that is not an address or not in AUTH_ALLOWED_DOMAINS', () => {
    expect(() => parseServerConfig({ ...valid, BOOTSTRAP_ADMIN_EMAIL: 'not-an-address' })).toThrow(/BOOTSTRAP_ADMIN_EMAIL: must be an email address/u)
    expect(() => parseServerConfig({ ...valid, BOOTSTRAP_ADMIN_EMAIL: 'admin@example.org' })).toThrow(ConfigError)
    expect(() => parseServerConfig({ ...valid, BOOTSTRAP_ADMIN_EMAIL: 'admin@example.org' })).toThrow(/BOOTSTRAP_ADMIN_EMAIL: must be in a domain/u)
  })

  it('refuses a SECRET_ENCRYPTION_KEY that is missing, empty or not 32 bytes', () => {
    expect(() => parseServerConfig({ ...valid, SECRET_ENCRYPTION_KEY: undefined })).toThrow(/SECRET_ENCRYPTION_KEY: is not set/u)
    expect(() => parseServerConfig({ ...valid, SECRET_ENCRYPTION_KEY: '' })).toThrow(/SECRET_ENCRYPTION_KEY: must be 32 random bytes/u)
    expect(() => parseServerConfig({ ...valid, SECRET_ENCRYPTION_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/SECRET_ENCRYPTION_KEY/u)
  })

  it('takes no SECRET_ENCRYPTION_KEY when nothing needs one, but still checks one that is set (VEL-763)', () => {
    for (const parse of [parseServerConfig, parseWorkerConfig]) {
      const keyOf = (value: string | undefined) => parse({ ...valid, SECRET_ENCRYPTION_KEY: value }, { encryptionKeyRequired: false }).secretEncryptionKey

      expect(keyOf(undefined)).toBeNull()
      expect(keyOf('')).toBeNull()
      expect(keyOf(valid.SECRET_ENCRYPTION_KEY)).toEqual(secretEncryptionKey)
      expect(() => keyOf('short')).toThrow(/SECRET_ENCRYPTION_KEY: must be 32 random bytes/u)
    }
  })

  it('reads ATTACHMENT_MAX_BYTES, and uses 25 MiB when it is not set', () => {
    expect(ATTACHMENT_MAX_BYTES_DEFAULT).toBe(25 * 1024 * 1024)
    expect(parseServerConfig({ ...valid, ATTACHMENT_MAX_BYTES: '1048576' }).attachments.maxBytes).toBe(1_048_576)
  })

  it('reads CLIENT_IP_HEADER and TRUSTED_PROXIES, and treats empty values as unset', () => {
    const https = { ...valid, BETTER_AUTH_URL: 'https://lumen.example.com' }
    const sourceOf = (settings: Readonly<Record<string, string>>) => parseServerConfig({ ...https, ...settings }).clientIpSource

    expect(sourceOf({})).toEqual({ kind: 'unknown' })
    expect(sourceOf({ CLIENT_IP_HEADER: '', TRUSTED_PROXIES: ' ' })).toEqual({ kind: 'unknown' })
    expect(sourceOf({ CLIENT_IP_HEADER: ' X-Real-IP ' })).toEqual({ kind: 'header', header: 'x-real-ip' })
    expect(sourceOf({ TRUSTED_PROXIES: '10.0.0.0/8, 2001:db8::1' })).toEqual({ kind: 'trusted_proxies', header: 'x-forwarded-for', proxies: ['10.0.0.0/8', '2001:db8::1'] })
  })

  it.each(['0.0.0.0/0', '::/0', '192.0.2.1, 10.0.0.0/00'])('refuses TRUSTED_PROXIES=%s, which trusts every address, and says what to do', (proxies) => {
    expect(() => parseServerConfig({ ...valid, TRUSTED_PROXIES: proxies })).toThrow(/TRUSTED_PROXIES: must not trust every address.*CLIENT_IP_HEADER/u)
  })

  it('names the TRUSTED_PROXIES entries it refuses', () => {
    expect(() => parseServerConfig({ ...valid, TRUSTED_PROXIES: '10.0.0.0/8,10.0.0.0/33' })).toThrow(/TRUSTED_PROXIES: .*Not valid: "10\.0\.0\.0\/33"/u)
  })

  it('reads S3_FORCE_PATH_STYLE=false', () => {
    expect(parseServerConfig({ ...valid, S3_FORCE_PATH_STYLE: 'false' }).storage.forcePathStyle).toBe(false)
  })

  it.each(['http://localhost:5173', 'http://127.0.0.1:3000', 'https://lumen.example.com', 'https://lumen.example.com/'])(
    'accepts %s as BETTER_AUTH_URL',
    (url) => {
      expect(parseServerConfig({ ...valid, BETTER_AUTH_URL: url }).auth.url).toBe(url)
    },
  )

  it.each(['BETTER_AUTH_SECRETS', 'BETTER_AUTH_TRUSTED_ORIGINS', 'BETTER_AUTH_TELEMETRY', 'BETTER_AUTH_TELEMETRY_ENDPOINT'])(
    'refuses to start when %s is set, and names it',
    (name) => {
      expect(() => parseServerConfig({ ...valid, [name]: '1' })).toThrow(new RegExp(`Unset ${name}`, 'u'))
    },
  )

  it('refuses to start when a forbidden variable is set but empty', () => {
    expect(() => parseServerConfig({ ...valid, BETTER_AUTH_TRUSTED_ORIGINS: '' })).toThrow(ConfigError)
  })

  it('reads several allowed domains, ignoring spaces around the commas', () => {
    const config = parseServerConfig({ ...valid, AUTH_ALLOWED_DOMAINS: 'example.com, example.org' })

    expect(config.auth.allowedDomains).toEqual(['example.com', 'example.org'])
  })

  it.each([
    ['DATABASE_URL is missing', { ...valid, DATABASE_URL: undefined }],
    ['DATABASE_URL is not a postgres URL', { ...valid, DATABASE_URL: 'https://example.com/db' }],
    ['PORT is missing', { ...valid, PORT: undefined }],
    ['PORT is empty', { ...valid, PORT: '' }],
    ['PORT is out of range', { ...valid, PORT: '70000' }],
    ['PORT is not a number', { ...valid, PORT: 'eighty' }],
    ['LOG_LEVEL is unknown', { ...valid, LOG_LEVEL: 'verbose' }],
    ['BETTER_AUTH_SECRET is missing', { ...valid, BETTER_AUTH_SECRET: undefined }],
    ['BETTER_AUTH_SECRET is shorter than 32 characters', { ...valid, BETTER_AUTH_SECRET: 'too-short' }],
    ['BETTER_AUTH_URL is missing', { ...valid, BETTER_AUTH_URL: undefined }],
    ['BETTER_AUTH_URL is not a URL', { ...valid, BETTER_AUTH_URL: 'localhost:5173' }],
    ['BETTER_AUTH_URL is not http or https', { ...valid, BETTER_AUTH_URL: 'ftp://example.com' }],
    ['BETTER_AUTH_URL is plain http on a real host', { ...valid, BETTER_AUTH_URL: 'http://lumen.example.com' }],
    ['BETTER_AUTH_URL has a path', { ...valid, BETTER_AUTH_URL: 'https://lumen.example.com/app' }],
    ['BETTER_AUTH_URL has a query', { ...valid, BETTER_AUTH_URL: 'https://lumen.example.com/?x=1' }],
    ['BETTER_AUTH_URL has a fragment', { ...valid, BETTER_AUTH_URL: 'https://lumen.example.com/#x' }],
    ['BETTER_AUTH_URL has credentials', { ...valid, BETTER_AUTH_URL: 'https://user:pass@lumen.example.com' }],
    ['GOOGLE_CLIENT_ID is missing', { ...valid, GOOGLE_CLIENT_ID: undefined }],
    ['GOOGLE_CLIENT_ID is empty', { ...valid, GOOGLE_CLIENT_ID: '' }],
    ['GOOGLE_CLIENT_SECRET is missing', { ...valid, GOOGLE_CLIENT_SECRET: undefined }],
    ['AUTH_ALLOWED_DOMAINS is missing', { ...valid, AUTH_ALLOWED_DOMAINS: undefined }],
    ['AUTH_ALLOWED_DOMAINS is empty', { ...valid, AUTH_ALLOWED_DOMAINS: '' }],
    ['AUTH_ALLOWED_DOMAINS has an empty entry', { ...valid, AUTH_ALLOWED_DOMAINS: 'example.com,' }],
    ['AUTH_ALLOWED_DOMAINS is not lowercase', { ...valid, AUTH_ALLOWED_DOMAINS: 'Example.com' }],
    ['AUTH_ALLOWED_DOMAINS holds an address', { ...valid, AUTH_ALLOWED_DOMAINS: 'person@example.com' }],
    ['AUTH_ALLOWED_DOMAINS holds a wildcard', { ...valid, AUTH_ALLOWED_DOMAINS: '*.example.com' }],
    ['AUTH_ALLOWED_DOMAINS holds a URL', { ...valid, AUTH_ALLOWED_DOMAINS: 'https://example.com' }],
    ['AUTH_ALLOWED_DOMAINS lists a domain twice', { ...valid, AUTH_ALLOWED_DOMAINS: 'example.com,example.com' }],
    ['S3_ENDPOINT is missing', { ...valid, S3_ENDPOINT: undefined }],
    ['S3_ENDPOINT is plain http on a real host', { ...valid, S3_ENDPOINT: 'http://storage.example.com' }],
    ['S3_ENDPOINT has credentials', { ...valid, S3_ENDPOINT: 'https://key:secret@storage.example.com' }],
    ['TRUSTED_PROXIES holds a host name', { ...valid, TRUSTED_PROXIES: 'proxy.internal' }],
    ['TRUSTED_PROXIES has an empty entry', { ...valid, TRUSTED_PROXIES: '10.0.0.1,,10.0.0.2' }],
    ['CLIENT_IP_HEADER is not one header name', { ...valid, CLIENT_IP_HEADER: 'x-real-ip, x-forwarded-for' }],
    ['CLIENT_IP_HEADER is the header Lumen writes itself', { ...valid, CLIENT_IP_HEADER: 'X-Lumen-Client-IP' }],
    ['CLIENT_IP_HEADER is Forwarded', { ...valid, CLIENT_IP_HEADER: 'Forwarded' }],
    ['S3_REGION is missing', { ...valid, S3_REGION: undefined }],
    ['S3_BUCKET is missing', { ...valid, S3_BUCKET: undefined }],
    ['S3_BUCKET is not a bucket name', { ...valid, S3_BUCKET: 'Lumen_Files' }],
    ['S3_ACCESS_KEY_ID is missing', { ...valid, S3_ACCESS_KEY_ID: undefined }],
    ['S3_SECRET_ACCESS_KEY is empty', { ...valid, S3_SECRET_ACCESS_KEY: '' }],
    ['S3_FORCE_PATH_STYLE is missing', { ...valid, S3_FORCE_PATH_STYLE: undefined }],
    ['S3_FORCE_PATH_STYLE is not true or false', { ...valid, S3_FORCE_PATH_STYLE: 'yes' }],
    ['ATTACHMENT_MAX_BYTES is not a number', { ...valid, ATTACHMENT_MAX_BYTES: '25MB' }],
    ['ATTACHMENT_MAX_BYTES is empty', { ...valid, ATTACHMENT_MAX_BYTES: '' }],
    ['ATTACHMENT_MAX_BYTES is zero', { ...valid, ATTACHMENT_MAX_BYTES: '0' }],
    ['ATTACHMENT_MAX_BYTES is over 100 MiB', { ...valid, ATTACHMENT_MAX_BYTES: '104857601' }],
  ])('rejects the environment when %s', (_, source) => {
    expect(() => parseServerConfig(source)).toThrow(ConfigError)
  })

  it('names the bad variable in the message', () => {
    expect(() => parseServerConfig({ ...valid, PORT: 'eighty' })).toThrow(/PORT/u)
  })

  it('says a missing DATABASE_URL is not set', () => {
    expect(() => parseServerConfig({ ...valid, DATABASE_URL: undefined })).toThrow(/DATABASE_URL: is not set/u)
  })
})

describe('parseDatabaseConfig', () => {
  it('does not need PORT', () => {
    expect(parseDatabaseConfig({ DATABASE_URL: valid.DATABASE_URL, LOG_LEVEL: 'warn' })).toEqual({
      databaseUrl: valid.DATABASE_URL,
      logLevel: 'warn',
    })
  })
})

describe('parseWorkerConfig', () => {
  it('needs the database, the bucket and the secret key, and nothing about sign-in', () => {
    const { DATABASE_URL, LOG_LEVEL, S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_FORCE_PATH_STYLE, SECRET_ENCRYPTION_KEY } = valid

    expect(
      parseWorkerConfig({ DATABASE_URL, LOG_LEVEL, S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_FORCE_PATH_STYLE, SECRET_ENCRYPTION_KEY }),
    ).toEqual({
      databaseUrl: DATABASE_URL,
      logLevel: 'info',
      storage,
      secretEncryptionKey,
    })
  })

  it('refuses to start without the bucket settings', () => {
    expect(() => parseWorkerConfig({ DATABASE_URL: valid.DATABASE_URL, LOG_LEVEL: 'info', SECRET_ENCRYPTION_KEY: valid.SECRET_ENCRYPTION_KEY })).toThrow(/S3_ENDPOINT: is not set/u)
  })

  it('refuses to start without SECRET_ENCRYPTION_KEY, which opens saved Kelpie keys for the webhook refresh (VEL-562)', () => {
    expect(() => parseWorkerConfig({ ...valid, SECRET_ENCRYPTION_KEY: undefined })).toThrow(/SECRET_ENCRYPTION_KEY: is not set/u)
  })
})

describe('parseTestStorageConfig', () => {
  it('uses S3_TEST_BUCKET, never the development bucket', () => {
    expect(parseTestStorageConfig({ ...valid, S3_TEST_BUCKET: 'lumen-test' }).bucket).toBe('lumen-test')
  })

  it('fails, rather than skipping, without S3_TEST_BUCKET', () => {
    expect(() => parseTestStorageConfig(valid)).toThrow(/S3_TEST_BUCKET/u)
  })
})

describe('parseInvitationConfig', () => {
  it('needs the allowed domains but no Google or Better Auth settings', () => {
    expect(
      parseInvitationConfig({ DATABASE_URL: valid.DATABASE_URL, LOG_LEVEL: 'info', AUTH_ALLOWED_DOMAINS: 'example.com' }),
    ).toEqual({ databaseUrl: valid.DATABASE_URL, logLevel: 'info', allowedDomains: ['example.com'] })
  })

  it('rejects the environment without AUTH_ALLOWED_DOMAINS', () => {
    expect(() => parseInvitationConfig({ DATABASE_URL: valid.DATABASE_URL, LOG_LEVEL: 'info' })).toThrow(
      /AUTH_ALLOWED_DOMAINS: is not set/u,
    )
  })
})

describe('parseTestConfig', () => {
  it('fails, rather than skipping, without TEST_DATABASE_URL', () => {
    expect(() => parseTestConfig({})).toThrow(/TEST_DATABASE_URL/u)
  })
})
