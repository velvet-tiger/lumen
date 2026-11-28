import { describe, expect, it } from 'vitest'

import { ConfigError, parseDatabaseConfig, parseServerConfig, parseTestConfig } from './config.ts'

const valid = {
  DATABASE_URL: 'postgres://lumen:lumen@localhost:5432/lumen_dev',
  LOG_LEVEL: 'info',
  PORT: '3000',
}

describe('parseServerConfig', () => {
  it('parses a complete environment', () => {
    expect(parseServerConfig(valid)).toEqual({
      databaseUrl: valid.DATABASE_URL,
      logLevel: 'info',
      port: 3000,
    })
  })

  it.each([
    ['DATABASE_URL is missing', { ...valid, DATABASE_URL: undefined }],
    ['DATABASE_URL is not a postgres URL', { ...valid, DATABASE_URL: 'https://example.com/db' }],
    ['PORT is missing', { ...valid, PORT: undefined }],
    ['PORT is empty', { ...valid, PORT: '' }],
    ['PORT is out of range', { ...valid, PORT: '70000' }],
    ['PORT is not a number', { ...valid, PORT: 'eighty' }],
    ['LOG_LEVEL is unknown', { ...valid, LOG_LEVEL: 'verbose' }],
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

describe('parseTestConfig', () => {
  it('fails, rather than skipping, without TEST_DATABASE_URL', () => {
    expect(() => parseTestConfig({})).toThrow(/TEST_DATABASE_URL/u)
  })
})
