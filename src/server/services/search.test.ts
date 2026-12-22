import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { connectTestDatabase } from '../testing/database.ts'
import { SNIPPET_START, SNIPPET_STOP } from '../search/snippet.ts'
import type { TestDatabase } from '../testing/database.ts'
import { FIXTURE_RECORD_TYPES } from '../testing/fixtureInstance/instance.ts'
import { ensureTestContractingEntity, okValue, TEST_CONTRACTING_ENTITY } from '../testing/records.ts'
import { createIn, ownerIn, pageInput, searchRecords, searchService, searchWorld, systemInput, uniqueWord, vendorInput } from '../testing/search.ts'
import type { SearchWorld } from '../testing/search.ts'
import { createTagService } from './tags.ts'
import { silentLogger } from '../testing/logger.ts'
import type { SearchPage } from './search.ts'
import { createSearchService } from './search.ts'
import { inArray } from 'drizzle-orm'
import { record } from '../db/schema/index.ts'
import { createRecordTypeRegistry } from '../records/recordTypes.ts'
import { postgresSearchIndex } from '../search/postgresSearchIndex.ts'

/**
 * The search service against real Postgres, with the production types
 * (VEL-538): what it finds, what it never shows, its filters, ranking,
 * paging and refusals.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
  await ensureTestContractingEntity(database.db)
})

afterAll(async () => {
  await database.close()
})

function search() {
  return searchService(database.db)
}

function titles(page: SearchPage): readonly string[] {
  return page.results.map((result) => result.title)
}

/** A world and the records every caller is barred from: one in `elsewhere` whose title and body match `word` exactly. */
async function worldWithForeignMatch(label: string, word: string): Promise<SearchWorld> {
  const w = await searchWorld(database.db, label)
  await createIn(database.db, w.elsewhereOwner, w.elsewhere, vendorInput(w, `${word} Secret`, { ownerId: ownerIn(w, w.elsewhere).id, body: `${word} secret body ${word}` }))

  return w
}

describe('search finds what the caller can read (VEL-538)', () => {
  it('finds a vendor and a system by name, and a handbook page by a phrase in its body, across several workspaces', async () => {
    const w = await searchWorld(database.db, 'search-done')
    const vendorWord = uniqueWord()
    const systemWord = uniqueWord()
    const pageWord = uniqueWord()
    const vendor = await createIn(database.db, w.homeOwner, w.home, vendorInput(w, `${vendorWord} Cloud Hosting`))
    const system = await createIn(database.db, w.secondOwner, w.second, systemInput(w, `${systemWord} Portal`, { ownerId: ownerIn(w, w.second).id }))
    const page = await createIn(
      database.db,
      w.homeOwner,
      w.home,
      pageInput(w, 'Leave policy', { body: `# Leave\n\nAsk your manager. Then ${pageWord} the travel request form before booking.` }),
    )

    const byVendor = okValue(await search().search(w.person, { q: `${vendorWord} cloud` }))
    expect(byVendor.results.map((result) => result.id)).toEqual([vendor.id])
    expect(byVendor.results[0]).toMatchObject({
      workspace: { id: w.home.id, slug: w.home.slug, name: w.home.name },
      type: 'vendor',
      status: 'active',
      archived: false,
      owner: { id: w.owner.id, name: w.owner.title },
      tags: [],
    })

    const bySystem = okValue(await search().search(w.person, { q: systemWord }))
    expect(bySystem.results.map((result) => [result.id, result.workspace.slug])).toEqual([[system.id, w.second.slug]])

    const byPhrase = okValue(await search().search(w.person, { q: `"${pageWord} the travel request"` }))
    expect(byPhrase.results.map((result) => result.id)).toEqual([page.id])
    const snippet = byPhrase.results[0]?.snippet ?? []
    expect(snippet.filter((segment) => segment.match).map((segment) => segment.text.toLowerCase())).toContain(pageWord)
    const snippetJoined = snippet.map((segment) => segment.text).join('')
    for (const character of ['<', '>', SNIPPET_START, SNIPPET_STOP]) {
      expect(snippetJoined).not.toContain(character)
    }

    // A phrase in another order is a different phrase.
    expect(okValue(await search().search(w.person, { q: `"travel ${pageWord} request"` })).results).toEqual([])
  })

  it('stems English words and matches string fields', async () => {
    const w = await searchWorld(database.db, 'search-stem')
    const word = uniqueWord()
    const vendor = await createIn(
      database.db,
      w.homeOwner,
      w.home,
      vendorInput(w, `${word} Payroll`, { fields: { contractingEntities: [TEST_CONTRACTING_ENTITY], renewalDate: '2027-07-01', usedFor: `Running payroll exports for ${word}` } }),
    )

    expect(okValue(await search().search(w.person, { q: `${word} payrolls` })).results.map((result) => result.id)).toEqual([vendor.id])
    expect(okValue(await search().search(w.person, { q: `${word} runs exports` })).results.map((result) => result.id)).toEqual([vendor.id])
  })

  it('includes hidden statuses, such as an ended vendor, and shows the status', async () => {
    const w = await searchWorld(database.db, 'search-hidden')
    const word = uniqueWord()
    await createIn(database.db, w.homeOwner, w.home, vendorInput(w, `${word} Former`, { status: 'ended' }))

    expect(okValue(await search().search(w.person, { q: word })).results.map((result) => result.status)).toEqual(['ended'])
  })
})

describe('search never shows what the caller cannot read (VEL-538)', () => {
  it('leaves out a record in an unreachable workspace from results, snippets, suggestions and cursors, even an exact match', async () => {
    const word = uniqueWord()
    const w = await worldWithForeignMatch('search-leak', word)

    for (let index = 0; index < 3; index += 1) {
      await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Visible ${index}`))
    }

    const first = okValue(await search().search(w.person, { q: word, limit: 2 }))
    expect(first.results).toHaveLength(2)
    expect(first.nextCursor).not.toBeNull()
    const second = okValue(await search().search(w.person, { q: word, limit: 2, ...(first.nextCursor === null ? {} : { cursor: first.nextCursor }) }))
    // Three visible matches over two pages, and no third page: the foreign match is never counted.
    expect(second.results).toHaveLength(1)
    expect(second.nextCursor).toBeNull()

    const everything = JSON.stringify([first, second, okValue(await search().suggest(w.person, { q: word }))])
    expect(everything).not.toContain('Secret')
    expect(everything).not.toContain('secret')
    expect(everything).not.toContain(w.elsewhere.id)

    // The foreign record is found by its own workspace's member.
    expect(titles(okValue(await search().search(w.elsewhereOwner, { q: word })))).toEqual([`${word} Secret`])
  })

  it('answers not_found for an unreachable workspace, the same as for one that does not exist', async () => {
    const word = uniqueWord()
    const w = await worldWithForeignMatch('search-reach', word)

    expect(await search().search(w.person, { q: word, workspace: w.elsewhere.slug })).toEqual({ kind: 'refused', refusal: 'not_found', issues: [] })
    expect(await search().search(w.person, { q: word, workspace: 'no-such-workspace' })).toEqual({ kind: 'refused', refusal: 'not_found', issues: [] })
    expect(await search().suggest(w.person, { q: word, workspace: w.elsewhere.slug })).toEqual({ kind: 'refused', refusal: 'not_found', issues: [] })
  })

  it('keeps a draft page from a viewer and shows it to an editor', async () => {
    const w = await searchWorld(database.db, 'search-draft')
    const word = uniqueWord()
    const draft = await createIn(database.db, w.secondOwner, w.second, pageInput(w, `${word} Draft`, { ownerId: ownerIn(w, w.second).id, status: 'draft', body: `${word} draft body` }))

    expect(okValue(await search().search(w.person, { q: word })).results).toEqual([])
    expect(okValue(await search().suggest(w.person, { q: word.slice(0, 6) }))).toEqual([])
    expect(okValue(await search().search(w.person, { q: word, workspace: w.second.slug, status: 'draft', type: 'page' })).results).toEqual([])

    expect(okValue(await search().search(w.secondEditor, { q: word })).results.map((result) => [result.id, result.status])).toEqual([[draft.id, 'draft']])
    expect(okValue(await search().suggest(w.secondEditor, { q: word.slice(0, 6) })).map((result) => result.id)).toEqual([draft.id])
  })
})

describe('search filters (VEL-538)', () => {
  it('filters by workspace, type, status, owner, tag and archive state', async () => {
    const w = await searchWorld(database.db, 'search-filters')
    const word = uniqueWord()
    const tags = createTagService({ db: database.db, registry: FIXTURE_RECORD_TYPES, logger: silentLogger, now: () => new Date() })
    const tag = okValue(await tags.create(w.homeOwner, w.home.slug, { name: `Finance ${word}` }))
    const vendor = await createIn(database.db, w.homeOwner, w.home, vendorInput(w, `${word} Vendor`, { tagIds: [tag.id] }))
    const evaluating = await createIn(database.db, w.homeOwner, w.home, vendorInput(w, `${word} Trial`, { status: 'evaluating' }))
    const system = await createIn(database.db, w.secondOwner, w.second, systemInput(w, `${word} System`, { ownerId: ownerIn(w, w.second).id }))
    const archived = await createIn(database.db, w.homeOwner, w.home, systemInput(w, `${word} Old`))
    okValue(await searchRecords(database.db).archive(w.homeOwner, w.home.slug, archived.id, { expectedRevision: archived.revision }))

    const ids = async (input: Partial<Parameters<ReturnType<typeof search>['search']>[1]>) =>
      okValue(await search().search(w.person, { q: word, ...input }))
        .results.map((result) => result.id)
        .toSorted()

    expect(await ids({})).toEqual([vendor.id, evaluating.id, system.id].toSorted())
    expect(await ids({ workspace: w.second.slug })).toEqual([system.id])
    expect(await ids({ type: 'vendor' })).toEqual([vendor.id, evaluating.id].toSorted())
    expect(await ids({ type: 'vendor', status: 'evaluating' })).toEqual([evaluating.id])
    expect(await ids({ status: 'live' })).toEqual([system.id])
    // Each workspace's records have their own owner (ADR-0031).
    expect(await ids({ ownerId: w.owner.id })).toEqual([vendor.id, evaluating.id].toSorted())
    expect(await ids({ ownerId: ownerIn(w, w.second).id })).toEqual([system.id])
    expect(await ids({ ownerId: 'nobody' })).toEqual([])
    expect(await ids({ workspace: w.home.slug, tag: `finance ${word.toUpperCase()}` })).toEqual([vendor.id])
    expect(await ids({ includeArchived: true })).toEqual([vendor.id, evaluating.id, system.id, archived.id].toSorted())

    const withTags = okValue(await search().search(w.person, { q: word, type: 'vendor', status: 'active' }))
    expect(withTags.results[0]?.tags).toEqual([`Finance ${word}`])
  })

  it('suggests records of one type, across workspaces and without archived ones, as the link picker needs (VEL-600)', async () => {
    const w = await searchWorld(database.db, 'search-suggest-type')
    const word = uniqueWord()
    const home = await createIn(database.db, w.homeOwner, w.home, systemInput(w, `${word} Home`))
    const second = await createIn(database.db, w.secondOwner, w.second, systemInput(w, `${word} Second`, { ownerId: ownerIn(w, w.second).id }))
    await createIn(database.db, w.homeOwner, w.home, vendorInput(w, `${word} Vendor`))
    const archived = await createIn(database.db, w.homeOwner, w.home, systemInput(w, `${word} Old`))
    okValue(await searchRecords(database.db).archive(w.homeOwner, w.home.slug, archived.id, { expectedRevision: archived.revision }))

    const suggested = okValue(await search().suggest(w.person, { q: word.slice(0, 6), type: 'system' }))
    expect(suggested.map((suggestion) => suggestion.id).toSorted()).toEqual([home.id, second.id].toSorted())
    expect(suggested.every((suggestion) => suggestion.type === 'system')).toBe(true)
  })

  it('refuses a tag without a workspace, an unknown tag, an unknown type and a status the type does not have', async () => {
    const w = await searchWorld(database.db, 'search-refusals')
    const word = uniqueWord()

    expect(await search().search(w.person, { q: word, tag: 'Finance' })).toMatchObject({ kind: 'refused', refusal: 'invalid_input', issues: [{ path: 'tag' }] })
    expect(await search().search(w.person, { q: word, workspace: w.home.slug, tag: `No ${word}` })).toMatchObject({ kind: 'refused', refusal: 'tag_invalid' })
    expect(await search().search(w.person, { q: word, type: 'spaceship' })).toMatchObject({ kind: 'refused', refusal: 'invalid_input', issues: [{ path: 'type' }] })
    expect(await search().search(w.person, { q: word, type: 'vendor', status: 'live' })).toMatchObject({ kind: 'refused', refusal: 'invalid_status' })
    expect(await search().search(w.person, { q: '   ' })).toMatchObject({ kind: 'refused', refusal: 'invalid_input', issues: [{ path: 'q' }] })
    expect(await search().search(w.person, { q: 'x'.repeat(201) })).toMatchObject({ kind: 'refused', refusal: 'invalid_input' })
    expect(await search().search(w.person, { q: `a\u0000b` })).toMatchObject({ kind: 'refused', refusal: 'invalid_input' })
    expect(await search().search(w.person, { q: word, limit: 51 })).toMatchObject({ kind: 'refused', refusal: 'invalid_input' })
  })
})

describe('search ranking, paging and query text (VEL-538)', () => {
  it('ranks a title match above a body match', async () => {
    const w = await searchWorld(database.db, 'search-rank')
    const word = uniqueWord()
    // Made first, so the newest-first tie-break would put it last if rank did not.
    const inTitle = await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Handbook`, { body: 'Nothing else here.' }))
    const inBody = await createIn(database.db, w.homeOwner, w.home, pageInput(w, 'Another page', { body: `Mentions ${word} once.` }))

    expect(okValue(await search().search(w.person, { q: word })).results.map((result) => result.id)).toEqual([inTitle.id, inBody.id])
  })

  it('pages with a cursor, and refuses a cursor from another query or one it did not make', async () => {
    const w = await searchWorld(database.db, 'search-paging')
    const word = uniqueWord()
    const made = new Set<string>()

    for (let index = 0; index < 5; index += 1) {
      made.add((await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Page ${index}`))).id)
    }

    const seen: string[] = []
    let cursor: string | null = null

    do {
      const page: SearchPage = okValue(await search().search(w.person, { q: word, limit: 2, ...(cursor === null ? {} : { cursor }) }))
      seen.push(...page.results.map((result) => result.id))
      cursor = page.nextCursor
    } while (cursor !== null)

    expect(seen).toHaveLength(5)
    expect(new Set(seen)).toEqual(made)

    const first = okValue(await search().search(w.person, { q: word, limit: 2 }))
    const foreign = first.nextCursor ?? ''
    expect(await search().search(w.person, { q: `${word} other`, limit: 2, cursor: foreign })).toMatchObject({ kind: 'refused', refusal: 'invalid_cursor' })
    expect(await search().search(w.person, { q: word, type: 'page', limit: 2, cursor: foreign })).toMatchObject({ kind: 'refused', refusal: 'invalid_cursor' })
    expect(await search().search(w.person, { q: word, cursor: 'not-a-cursor' })).toMatchObject({ kind: 'refused', refusal: 'invalid_cursor' })
    const forged = Buffer.from(JSON.stringify({ o: 2, h: 'x'.repeat(22) })).toString('base64url')
    expect(await search().search(w.person, { q: word, cursor: forged })).toMatchObject({ kind: 'refused', refusal: 'invalid_cursor' })
  })

  it('matches nothing for a query of stopwords or punctuation only', async () => {
    const w = await searchWorld(database.db, 'search-empty')
    await createIn(database.db, w.homeOwner, w.home, pageInput(w, 'The and of', { body: 'the and of it is' }))

    expect(okValue(await search().search(w.person, { q: 'the and of' })).results).toEqual([])
    expect(okValue(await search().search(w.person, { q: '!!! ... ???' })).results).toEqual([])
    expect(okValue(await search().suggest(w.person, { q: '&|!' }))).toEqual([])
  })

  it('matches nothing for a query of negated words only, which would otherwise match every record in reach', async () => {
    const w = await searchWorld(database.db, 'search-negated')
    const word = uniqueWord()
    const other = uniqueWord()
    const kept = await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Kept`))
    await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} ${other} Dropped`))

    // A word joined with `or -word` can also be satisfied by absence, so it matches nothing too.
    for (const q of [`-${word}`, `-${word} -${other}`, `-${other} or -${word}`, `${word} or -${other}`]) {
      expect(okValue(await search().search(w.person, { q })).results, q).toEqual([])
    }

    // A negated word beside a word to look for still narrows the matches.
    expect(okValue(await search().search(w.person, { q: `${word} -${other}` })).results.map((result) => result.id)).toEqual([kept.id])
  })

  it('breaks a tie in rank by the newest change, then by id, so pages stay in one order', async () => {
    const w = await searchWorld(database.db, 'search-ties')
    const word = uniqueWord()
    const made = []

    for (let index = 0; index < 4; index += 1) {
      made.push(await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Same`, { slug: `same-${word}-${index}`, body: '# Same' })))
    }

    const [a, b, c, d] = made

    if (a === undefined || b === undefined || c === undefined || d === undefined) {
      throw new Error('Expected four records.')
    }

    // Two at one time, two at a later time: the later pair comes first, each pair by id.
    const earlier = new Date('2026-01-01T00:00:00.000Z')
    const later = new Date('2026-02-01T00:00:00.000Z')
    await database.db.update(record).set({ updatedAt: earlier }).where(inArray(record.id, [a.id, b.id]))
    await database.db.update(record).set({ updatedAt: later }).where(inArray(record.id, [c.id, d.id]))
    const expected = [...[c.id, d.id].toSorted(), ...[a.id, b.id].toSorted()]

    expect(okValue(await search().search(w.person, { q: word })).results.map((result) => result.id)).toEqual(expected)
    const first = okValue(await search().search(w.person, { q: word, limit: 3 }))
    const second = okValue(await search().search(w.person, { q: word, limit: 3, cursor: first.nextCursor ?? '' }))
    expect([...first.results, ...second.results].map((result) => result.id)).toEqual(expected)
  })

  it('leaves out records of a type the registry no longer holds, which have no view', async () => {
    const w = await searchWorld(database.db, 'search-gone-type')
    const word = uniqueWord()
    const page = await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Page`))
    await createIn(database.db, w.homeOwner, w.home, systemInput(w, `${word} System`))
    const withoutSystems = createRecordTypeRegistry(FIXTURE_RECORD_TYPES.types.filter((type) => type.name !== 'system'))
    const narrowed = createSearchService({
      db: database.db,
      registry: withoutSystems,
      index: postgresSearchIndex(database.db),
      records: searchRecords(database.db),
    })

    expect(okValue(await narrowed.search(w.person, { q: word })).results.map((result) => result.id)).toEqual([page.id])
    expect(okValue(await narrowed.suggest(w.person, { q: word })).map((result) => result.id)).toEqual([page.id])
  })

  it('reads tsquery operators in the text as text, without failing', async () => {
    const w = await searchWorld(database.db, 'search-operators')
    const word = uniqueWord()
    const page = await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Operators`))

    for (const q of [`${word} & | ! <-> ( ) :* ' "`, `${word}:*`, `(${word}`, `${word} <2>`, `'${word}'`, `\\${word}`, `-${word}`, `"${word}`]) {
      const searched = await search().search(w.person, { q })
      expect(searched.kind, q).toBe('ok')
      const suggested = await search().suggest(w.person, { q })
      expect(suggested.kind, q).toBe('ok')
    }

    expect(okValue(await search().search(w.person, { q: `${word} & | !` })).results.map((result) => result.id)).toEqual([page.id])
    expect(okValue(await search().suggest(w.person, { q: `(${word.slice(0, 7)}:*` })).map((result) => result.id)).toEqual([page.id])
  })
})

describe('suggestions (VEL-538)', () => {
  it('suggests a title in a script with combining marks from part of a word', async () => {
    const w = await searchWorld(database.db, 'search-suggest-marks')
    const word = uniqueWord()
    const page = await createIn(database.db, w.homeOwner, w.home, pageInput(w, `हिन्दी ${word}`, { slug: `hindi-${word}` }))

    expect(okValue(await search().suggest(w.person, { q: `${word} हिन्` })).map((result) => result.id)).toEqual([page.id])
  })

  it('matches titles by the start of the last word, at most eight, and not words only in the body', async () => {
    const w = await searchWorld(database.db, 'search-suggest')
    const word = uniqueWord()

    for (let index = 0; index < 10; index += 1) {
      await createIn(database.db, w.homeOwner, w.home, pageInput(w, `Acme ${word} ${index}`))
    }

    const bodyOnly = uniqueWord()
    await createIn(database.db, w.homeOwner, w.home, pageInput(w, 'Plain title', { body: `${bodyOnly} in the body` }))

    const suggestions = okValue(await search().suggest(w.person, { q: `acme ${word.slice(0, 6)}` }))
    expect(suggestions).toHaveLength(8)
    expect(suggestions[0]).toMatchObject({ type: 'page', status: 'published', archived: false, workspace: { slug: w.home.slug } })
    expect(Object.keys(suggestions[0] ?? {}).toSorted()).toEqual(['archived', 'id', 'status', 'title', 'type', 'workspace'])

    expect(okValue(await search().suggest(w.person, { q: bodyOnly }))).toEqual([])
    expect(okValue(await search().search(w.person, { q: bodyOnly })).results).toHaveLength(1)
  })
})
