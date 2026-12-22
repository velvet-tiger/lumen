import { describe, expect, it } from 'vitest'

import { kelpieOriginOf } from './kelpieAddress.ts'

describe('kelpieOriginOf', () => {
  it.each([
    ['https://au.kelpiecrm.com', 'https://au.kelpiecrm.com'],
    ['https://au.kelpiecrm.com/', 'https://au.kelpiecrm.com'],
    ['  https://au.kelpiecrm.com  ', 'https://au.kelpiecrm.com'],
    ['http://localhost:3000', 'http://localhost:3000'],
    ['https://localhost:8443/', 'https://localhost:8443'],
    ['http://127.0.0.1:4000', 'http://127.0.0.1:4000'],
  ])('accepts %j and keeps only its origin %j', (input, origin) => {
    expect(kelpieOriginOf(input)).toBe(origin)
  })

  it.each([
    ['plain http to Kelpie Cloud', 'http://au.kelpiecrm.com'],
    ['the host the Kelpie docs name, which does not resolve', 'https://au.kelpiecloud.com'],
    ['another host', 'https://evil.example.com'],
    ['a host that only starts with the Kelpie name', 'https://au.kelpiecrm.com.evil.example'],
    ['a path', 'https://au.kelpiecrm.com/v1'],
    ['a query', 'https://au.kelpiecrm.com/?x=1'],
    ['a fragment', 'https://au.kelpiecrm.com/#fragment'],
    ['credentials', 'https://user:pass@au.kelpiecrm.com'],
    ['a LAN address, which is not loopback', 'http://192.168.1.10:3000'],
    ['a non-http scheme on loopback', 'ftp://localhost'],
    ['text that is not a URL', 'not a url'],
    ['an empty string', ''],
  ])('refuses %s: %j', (_description, input) => {
    expect(kelpieOriginOf(input)).toBeNull()
  })
})
