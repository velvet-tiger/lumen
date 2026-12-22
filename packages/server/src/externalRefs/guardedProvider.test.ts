import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createRecordingLogger, silentLogger } from '../testing/logger.ts'
import { deskMethods, EXAMPLE_DESK_DECLARATION } from '../testing/fixtureInstance/exampleDesk.ts'
import { createGuardedProvider, PROVIDER_CONTACT_TITLES_MAX, PROVIDER_CONTACTS_MAX, PROVIDER_SEARCH_ITEMS_MAX } from './guardedProvider.ts'
import {
  EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS,
  EXTERNAL_REF_ID_MAX_CHARACTERS,
  EXTERNAL_REF_SOURCE_MAX_CHARACTERS,
  EXTERNAL_REF_STATUS_MAX_CHARACTERS,
  EXTERNAL_REF_SUMMARY_MAX_CHARACTERS,
  EXTERNAL_REF_URL_MAX_CHARACTERS,
} from './provider.ts'
import { createSearchBudget, SEARCHES_PER_CALLER_PER_MINUTE } from './searchBudget.ts'

/**
 * The wrapper around a provider an instance wrote (VEL-763). Each test gives
 * the example desk one bad method, as a wrong or careless author would.
 */

const FETCH = { workspaceId: 'ws-1', objectType: 'ticket', externalId: 'T-1', expectedSource: null }
const SEARCH = { workspaceId: 'ws-1', objectType: 'ticket', query: 'private words', limit: 2, callerKey: 'person-1' }
const SNAPSHOT = { displayName: 'Printer', summary: null, status: null, url: 'https://desk.example.com/T-1', source: null }
const ITEM = { externalId: 'T-1', displayName: 'Printer', description: null, detail: null }
const CONTACT = { externalId: 'P-1', name: 'Dana', email: null, titles: [], url: 'https://desk.example.com/P-1' }

/** The desk with some methods replaced. The values are untyped, because the wrapper does not trust their types. */
function guarded(methods: Readonly<Record<string, unknown>>, logger = silentLogger) {
  return createGuardedProvider({ declaration: EXAMPLE_DESK_DECLARATION, methods: Object.assign({}, deskMethods, methods), logger, timeoutMs: 20 })
}

const fetched = (snapshot: Readonly<Record<string, unknown>>) => guarded({ fetch: async () => ({ kind: 'found', snapshot: { ...SNAPSHOT, ...snapshot } }) }).fetch(FETCH)
const searched = (items: readonly unknown[], parts: Readonly<Record<string, unknown>> = {}) =>
  guarded({ search: async () => ({ kind: 'found', items, createUrl: null }), ...parts }).search?.(SEARCH)
const contactsOf = (contacts: readonly unknown[]) => guarded({ contacts: async () => ({ kind: 'found', contacts, truncated: false }) }).contacts?.({ ...FETCH, objectType: 'queue' })

const UNEXPECTED = { kind: 'unavailable', reason: 'unexpected_answer', message: 'Example Desk sent an answer Lumen cannot use.' }

describe('a good provider', () => {
  it('answers through the wrapper unchanged', async () => {
    const desk = guarded({})

    expect(desk).toMatchObject(EXAMPLE_DESK_DECLARATION)
    expect(await desk.fetch(FETCH)).toEqual(await deskMethods.fetch(FETCH))
    expect(await desk.fetch({ ...FETCH, externalId: 'T-9' })).toEqual({ kind: 'not_found' })
    expect(await desk.search?.({ ...SEARCH, query: 'printer' })).toMatchObject({ kind: 'found', items: [{ externalId: 'T-1' }, { externalId: 'T-2' }] })
    expect(await desk.contacts?.({ ...FETCH, objectType: 'queue', externalId: 'Q-1' })).toMatchObject({ kind: 'found', contacts: [{ name: 'Dana Desk' }], truncated: false })
    expect(desk.parseAddress?.('T-1')).toEqual({ objectType: null, externalId: 'T-1' })
  })

  it('may be an object whose methods use `this`', async () => {
    class Desk {
      readonly held = 'Printer'
      parseAddress = deskMethods.parseAddress
      async fetch() {
        return { kind: 'found', snapshot: { ...SNAPSHOT, displayName: this.held } } as const
      }
      async search() {
        return { kind: 'found', items: [{ ...ITEM, displayName: this.held }], createUrl: null } as const
      }
      async contacts() {
        return { kind: 'found', contacts: [{ ...CONTACT, name: this.held }], truncated: false } as const
      }
    }
    const desk = createGuardedProvider({ declaration: EXAMPLE_DESK_DECLARATION, methods: new Desk(), logger: silentLogger })

    expect(await desk.fetch(FETCH)).toMatchObject({ kind: 'found' })
    expect(await desk.search?.(SEARCH)).toMatchObject({ kind: 'found', items: [ITEM] })
    expect(await desk.contacts?.(FETCH)).toMatchObject({ kind: 'found', contacts: [{ name: 'Printer' }] })
  })

  it('may say itself why it is unavailable, and its message is cleaned', async () => {
    const answer = await guarded({ fetch: async () => ({ kind: 'unavailable', reason: 'maintenance', message: 'Back\u202e at\u0000 noon' }) }).fetch(FETCH)

    expect(answer).toEqual({ kind: 'unavailable', reason: 'maintenance', message: 'Back at noon' })
  })
})

describe('text a provider sends', () => {
  it('loses control and hidden characters', async () => {
    const answer = await fetched({ displayName: ' Prin\u0000ter\u202e\nroom ', summary: 'One\u200b\nTwo\u0007', status: 'Op\u0000en' })

    expect(answer).toMatchObject({ kind: 'found', snapshot: { summary: 'One\nTwo' } })
    // JSON writes a control character as an escape.
    expect(JSON.stringify(answer)).not.toMatch(/\\u00|\u202e|\u200b/u)
  })

  it('is cut to what the table stores', async () => {
    const long = 'x'.repeat(EXTERNAL_REF_SUMMARY_MAX_CHARACTERS * 2)
    const answer = await fetched({ displayName: long, summary: long, status: long })

    if (answer.kind !== 'found') {
      throw new Error('The answer was refused.')
    }

    expect(answer.snapshot.displayName).toHaveLength(EXTERNAL_REF_DISPLAY_NAME_MAX_CHARACTERS)
    expect(answer.snapshot.summary).toHaveLength(EXTERNAL_REF_SUMMARY_MAX_CHARACTERS)
    expect(answer.snapshot.status).toHaveLength(EXTERNAL_REF_STATUS_MAX_CHARACTERS)
  })

  it('has half a surrogate pair replaced, which Postgres would refuse', async () => {
    expect(await fetched({ displayName: 'Printer \ud83d' })).toMatchObject({ snapshot: { displayName: 'Printer \ufffd' } })
  })

  it('is null when nothing visible is left', async () => {
    expect(await fetched({ summary: ' \u200b ', status: '\u0000' })).toMatchObject({ snapshot: { summary: null, status: null } })
  })

  it('is refused as a name when nothing visible is left', async () => {
    expect(await fetched({ displayName: '\u200b' })).toEqual(UNEXPECTED)
  })
})

describe('an address a provider sends', () => {
  it.each(['javascript:alert(1)', 'data:text/html,x', 'ftp://desk.example.com/T-1', '/T-1', '', `https://desk.example.com/${'x'.repeat(EXTERNAL_REF_URL_MAX_CHARACTERS)}`])('is refused when it is %s', async (url) => {
    expect(await fetched({ url })).toEqual(UNEXPECTED)
    expect(await contactsOf([{ ...CONTACT, url }])).toEqual(UNEXPECTED)
    expect(await guarded({ search: async () => ({ kind: 'found', items: [], createUrl: url }) }).search?.(SEARCH)).toEqual(UNEXPECTED)
  })

  it('may be http', async () => {
    expect(await fetched({ url: 'http://desk.example.com/T-1' })).toMatchObject({ snapshot: { url: 'http://desk.example.com/T-1' } })
  })
})

describe('an id or source a provider sends', () => {
  const BAD_IDS = ['', ' T-1', 'T\u0000-1', 'T\u200b-1', 'x'.repeat(EXTERNAL_REF_ID_MAX_CHARACTERS + 1)]

  it.each(BAD_IDS)('is never cleaned, only refused: %j', async (externalId) => {
    const readsAnything = { parseAddress: (input: string) => ({ objectType: null, externalId: input }) }

    expect(await contactsOf([{ ...CONTACT, externalId }])).toEqual(UNEXPECTED)
    expect(await searched([{ ...ITEM, externalId }, ITEM], readsAnything)).toMatchObject({ kind: 'found', items: [ITEM] })
    expect(guarded({ parseAddress: () => ({ objectType: null, externalId }) }).parseAddress?.('T-1')).toBeNull()
  })

  it.each(['', 'a\u0000', 'x'.repeat(EXTERNAL_REF_SOURCE_MAX_CHARACTERS + 1)])('is refused as a source: %j', async (source) => {
    expect(await fetched({ source })).toEqual(UNEXPECTED)
  })
})

describe('a snapshot from another source', () => {
  const from = (source: string | null, expectedSource: string | null) => guarded({ fetch: async () => ({ kind: 'found', snapshot: { ...SNAPSHOT, source } }) }).fetch({ ...FETCH, expectedSource })

  it.each(['desk-b', null])('is refused on a refresh, so it never replaces the one held: %j', async (source) => {
    expect(await from(source, 'desk-a')).toEqual({ kind: 'unavailable', reason: 'source_changed', message: 'Example Desk now reaches another account, so Lumen cannot check this reference.' })
  })

  it('is accepted when it matches, and when the stored reference has no source', async () => {
    expect(await from('desk-a', 'desk-a')).toMatchObject({ kind: 'found', snapshot: { source: 'desk-a' } })
    expect(await from('desk-b', null)).toMatchObject({ kind: 'found', snapshot: { source: 'desk-b' } })
  })
})

describe('a search', () => {
  it('counts against a budget of the provider’s own, by workspace and by person, before the provider is asked', async () => {
    let asked = 0
    const methods = { ...deskMethods, search: async () => { asked += 1; return { kind: 'found', items: [], createUrl: null } as const } }
    const desk = createGuardedProvider({
      declaration: EXAMPLE_DESK_DECLARATION,
      methods,
      logger: silentLogger,
      searchBudget: createSearchBudget({ perWindow: 3, perCallerPerWindow: 2, now: () => 0 }),
    })
    const by = (callerKey: string, workspaceId = 'ws-1') => desk.search?.({ ...SEARCH, callerKey, workspaceId })
    const limited = { kind: 'unavailable', reason: 'rate_limited', message: 'Example Desk searches from this workspace are limited for now. Try again in a minute.' }

    expect([await by('a'), await by('a')]).toMatchObject([{ kind: 'found' }, { kind: 'found' }])
    expect(await by('a')).toEqual(limited)
    expect(await by('b')).toMatchObject({ kind: 'found' })
    expect(await by('b')).toEqual(limited)
    expect(await by('a', 'ws-2')).toMatchObject({ kind: 'found' })
    expect(asked).toBe(4)
  })

  it('has the server’s limits when no budget is given, and shares them with no other provider', async () => {
    const [busy, other] = [guarded({}), guarded({})]

    // One more than two windows allow, in case the minute turns during the test.
    const answers = await Promise.all(Array.from({ length: SEARCHES_PER_CALLER_PER_MINUTE * 2 + 1 }, () => busy.search?.(SEARCH)))

    expect(answers.filter((answer) => answer?.kind === 'unavailable' && answer.reason === 'rate_limited')).not.toHaveLength(0)
    expect(await other.search?.(SEARCH)).toMatchObject({ kind: 'found' })
  })

  it('looks at a limited number of items, and logs one unreadable id at most', async () => {
    const { logger, lines } = createRecordingLogger()
    let read = 0
    const parseAddress = (): never => {
      read += 1
      throw new Error('boom')
    }
    // Past the limit an item is not even parsed: this one would refuse the answer.
    const items = [...Array.from({ length: PROVIDER_SEARCH_ITEMS_MAX }, () => ITEM), 'not an item']

    expect(await guarded({ search: async () => ({ kind: 'found', items, createUrl: null }), parseAddress }, logger).search?.(SEARCH)).toMatchObject({ kind: 'found', items: [] })
    expect(read).toBe(PROVIDER_SEARCH_ITEMS_MAX)
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain('parseAddress')
  })

  it('gives at most the number of items asked for', async () => {
    expect(await searched(['T-1', 'T-2', 'T-3'].map((externalId) => ({ ...ITEM, externalId })))).toMatchObject({ items: [{ externalId: 'T-1' }, { externalId: 'T-2' }] })
  })

  it('leaves out an item its own parseAddress does not read back, because it could never be added', async () => {
    const other = { ...ITEM, externalId: 'unreadable' }

    expect(await searched([other, ITEM])).toMatchObject({ items: [ITEM] })
    expect(await searched([ITEM], { parseAddress: () => ({ objectType: null, externalId: 'T-2' }) })).toMatchObject({ items: [] })
    expect(await searched([ITEM], { parseAddress: () => ({ objectType: 'queue', externalId: 'T-1' }) })).toMatchObject({ items: [] })
  })

  it('leaves out an item with no visible name', async () => {
    expect(await searched([{ ...ITEM, displayName: '\u200b' }])).toMatchObject({ items: [] })
  })
})

describe('contacts', () => {
  it('are cut at the most one read shows, and say so', async () => {
    const answer = await contactsOf(Array.from({ length: PROVIDER_CONTACTS_MAX + 1 }, (_value, index) => ({ ...CONTACT, externalId: `P-${index}` })))

    expect(answer).toMatchObject({ kind: 'found', truncated: true })
    expect(answer?.kind === 'found' && answer.contacts).toHaveLength(PROVIDER_CONTACTS_MAX)
  })

  it('past the most shown are not read at all, and nor are titles past the most one keeps', async () => {
    const titles = Array.from({ length: PROVIDER_CONTACT_TITLES_MAX }, (_value, index) => `Title ${index}`)
    const people = Array.from({ length: PROVIDER_CONTACTS_MAX }, () => ({ ...CONTACT, titles: [...titles, 7] }))
    const answer = await contactsOf([...people, 'not a contact'])

    expect(answer).toMatchObject({ kind: 'found', truncated: true })
    expect(answer?.kind === 'found' && answer.contacts[0]?.titles).toEqual(titles)
  })

  it('lose blank and repeated titles', async () => {
    expect(await contactsOf([{ ...CONTACT, titles: ['Lead', ' ', 'Lead'] }])).toMatchObject({ contacts: [{ titles: ['Lead'] }] })
  })
})

describe('a method that fails', () => {
  const FAILURES = [
    ['nothing', async () => undefined, UNEXPECTED],
    ['an unknown kind', async () => ({ kind: 'maybe' }), UNEXPECTED],
    ['not_connected, which names a screen that does not exist', async () => ({ kind: 'not_connected' }), UNEXPECTED],
    ['a message with nothing visible in it', async () => ({ kind: 'unavailable', reason: 'down', message: '\u200b' }), UNEXPECTED],
    ['a throw', () => { throw new Error('boom') }, { kind: 'unavailable', reason: 'provider_error', message: 'Lumen could not read from Example Desk.' }],
    ['a rejection', () => Promise.reject(new Error('boom')), { kind: 'unavailable', reason: 'provider_error' }],
    ['a rejection with no error', () => Promise.reject(undefined), { kind: 'unavailable', reason: 'provider_error' }],
    ['no answer at all', () => new Promise(() => undefined), { kind: 'unavailable', reason: 'timed_out', message: 'Example Desk did not answer in time.' }],
  ] as const

  it.each(FAILURES)('with %s is unavailable, whichever method it is', async (_case, method, expected) => {
    const desk = guarded({ fetch: method, search: method, contacts: method })

    expect(await desk.fetch(FETCH)).toMatchObject(expected)
    expect(await desk.search?.(SEARCH)).toMatchObject(expected)
    expect(await desk.contacts?.(FETCH)).toMatchObject(expected)
  })

  it('that rejects after its time is up harms nothing', async () => {
    const late = Promise.withResolvers<never>()
    const desk = guarded({ fetch: () => late.promise })

    expect(await desk.fetch(FETCH)).toMatchObject({ reason: 'timed_out' })
    late.reject(new Error('late'))
    // An unhandled rejection here would fail the run.
    await new Promise((resolve) => setImmediate(resolve))
  })

  it('is logged with the ids and where the answer is wrong, never the query or the text', async () => {
    const { logger, lines } = createRecordingLogger()
    const desk = guarded({ fetch: async () => ({ kind: 'found', snapshot: { ...SNAPSHOT, displayName: 7, url: 'secret-text' } }), search: async () => ({ kind: 'found', items: 'secret-text' }) }, logger)
    await desk.fetch(FETCH)
    await desk.search?.(SEARCH)
    const log = lines.join('\n')

    expect(lines).toHaveLength(2)
    expect(log).toContain('external refs: provider failed')
    expect(log).toContain('snapshot.displayName: invalid_type')
    expect(log).toContain('T-1')
    expect(log).not.toContain('secret-text')
    expect(log).not.toContain(SEARCH.query)
  })
})

describe('an error a provider throws', () => {
  class LeakyError extends Error {
    override readonly name = `Leaky ${SEARCH.query}`
  }
  const text = `GET /find?q=${SEARCH.query} answered {"email":"dana@example.com"}`

  it.each([
    ['a class of its own', new LeakyError(text), 'Error'],
    ['a plain error with a changed name', Object.assign(new Error(text), { name: SEARCH.query }), 'Error'],
    ['a known class', new TypeError(text, { cause: new Error(text) }), 'TypeError'],
    ['a parse error', new z.ZodError([{ code: 'custom', path: [SEARCH.query], message: text, input: text }]), 'ZodError'],
    ['a bare string', text, 'Error'],
  ])('is logged by its class only, never its name or message: %s', async (_case, error, logged) => {
    const { logger, lines } = createRecordingLogger()
    const fail = () => { throw error }
    const desk = guarded({ fetch: fail, search: fail, contacts: fail, parseAddress: fail }, logger)
    await desk.fetch(FETCH)
    await desk.search?.(SEARCH)
    await desk.contacts?.(FETCH)
    desk.parseAddress?.(SEARCH.query)

    expect(lines).toHaveLength(4)

    for (const line of lines) {
      expect(JSON.parse(line)).toMatchObject({ reason: 'provider_error', error: logged })
      expect(line).not.toContain(SEARCH.query)
      expect(line).not.toContain('dana@example.com')
    }
  })

  it('is not mistaken for core’s timeout, whose message is kept', async () => {
    const { logger, lines } = createRecordingLogger()
    await guarded({ fetch: () => Promise.reject(Object.assign(new Error(text), { name: 'ProviderTimeoutError' })) }, logger).fetch(FETCH)
    await guarded({ fetch: () => new Promise(() => undefined) }, logger).fetch(FETCH)

    expect(lines[0]).not.toContain(SEARCH.query)
    expect(lines[1]).toContain('No answer in 20 ms')
  })
})

describe('parseAddress', () => {
  it.each([
    ['throws', () => { throw new Error('boom') }],
    ['gives nothing', () => undefined],
    ['gives an object type the provider does not declare', () => ({ objectType: 'invoice', externalId: 'T-1' })],
    ['is async', async () => ({ objectType: null, externalId: 'T-1' })],
    ['is async and rejects', () => Promise.reject(new Error('boom'))],
  ])('that %s reads nothing', async (_case, parseAddress) => {
    const { logger, lines } = createRecordingLogger()

    expect(guarded({ parseAddress }, logger).parseAddress?.('pasted text')).toBeNull()
    expect(lines.join('\n')).toContain('external refs: provider failed')
    expect(lines.join('\n')).not.toContain('pasted text')
    await new Promise((resolve) => setImmediate(resolve))
  })
})
