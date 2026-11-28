import { describe, expect, it } from 'vitest'

import { ConfigError, parseDatabaseConfig, parseInvitationConfig, parseServerConfig, parseTestConfig } from './config.ts'

// Made-up values. None of them work against Google.
const valid = {
  DATABASE_URL: 'postgres://lumen:lumen@localhost:5432/lumen_dev',
  LOG_LEVEL: 'info',
  PORT: '3000',
  BETTER_AUTH_SECRET: 'config-test-secret-not-for-any-real-use',
  BETTER_AUTH_URL: 'http://localhost:5173',
  GOOGLE_CLIENT_ID: 'config-test-client-id.example.invalid',
  GOOGLE_CLIENT_SECRET: 'config-test-client-secret',
  AUTH_ALLOWED_DOMAINS: 'example.com',
}

describe('parseServerConfig', () => {
  it('parses a complete environment', () => {
    expect(parseServerConfig(valid)).toEqual({
      databaseUrl: valid.DATABASE_URL,
      logLevel: 'info',
      port: 3000,
      auth: {
        secret: valid.BETTER_AUTH_SECRET,
        url: 'http://localhost:5173',
        googleClientId: valid.GOOGLE_CLIENT_ID,
        googleClientSecret: valid.GOOGLE_CLIENT_SECRET,
        allowedDomains: ['example.com'],
      },
    })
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
