import { describe, expect, it, vi } from 'vitest'

import { AdvisoryLookupError, fetchAdvisories, readAdvisories } from './advisories.ts'

const NAME = '@better-auth/oauth-provider'
const ADVISORY = { url: 'https://example.com/a', title: 'A problem', severity: 'high', vulnerable_versions: '<1.7.29' }

describe('readAdvisories', () => {
  it('finds none in an empty answer', () => {
    expect(readAdvisories(200, '{}', NAME)).toEqual([])
  })

  it('finds each one npm lists', () => {
    expect(readAdvisories(200, JSON.stringify({ [NAME]: [{ id: 1, ...ADVISORY }, ADVISORY] }), NAME)).toEqual([ADVISORY, ADVISORY])
  })

  it.each([
    ['a failed request', 503, '{}'],
    ['a redirect', 302, '{}'],
    ['a page', 200, '<html>'],
    ['nothing', 200, ''],
    ['null', 200, 'null'],
    ['a list', 200, '[]'],
    ['an error object', 200, '{"error":"no"}'],
    ['another package', 200, JSON.stringify({ other: [ADVISORY] })],
    ['an empty list', 200, JSON.stringify({ [NAME]: [] })],
    ['an advisory without its range', 200, JSON.stringify({ [NAME]: [{ ...ADVISORY, vulnerable_versions: undefined }] })],
  ])('refuses %s', (_what, status, body) => {
    expect(() => readAdvisories(status, body, NAME)).toThrow(AdvisoryLookupError)
  })
})

describe('fetchAdvisories', () => {
  it('sends the name and the version, and nothing else', async () => {
    const send = vi.fn<typeof fetch>(() => Promise.resolve(new Response('{}')))

    expect(await fetchAdvisories(NAME, '1.7.28', send)).toEqual([])
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: `{"${NAME}":["1.7.28"]}`, headers: { 'content-type': 'application/json' } })
  })

  it.each([
    ['no connection', new TypeError('fetch failed')],
    ['no answer in time', new DOMException('timed out', 'TimeoutError')],
  ])('refuses %s', async (_what, error) => {
    await expect(fetchAdvisories(NAME, '1.7.28', () => Promise.reject(error))).rejects.toThrow(AdvisoryLookupError)
  })
})
