import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { createTestApp, testApiKeyService } from '../../testing/auth.ts'
import { connectTestDatabase } from '../../testing/database.ts'
import type { TestDatabase } from '../../testing/database.ts'
import { silentLogger } from '../../testing/logger.ts'
import type { AccountRecordCaller } from '../../testing/records.ts'
import { createIn, ownerIn, pageInput, searchWorld, systemInput, uniqueWord, vendorInput } from '../../testing/search.ts'
import { MCP_PATH } from '../mcpRoutes.ts'
import { UNKNOWN_WORKSPACE_MESSAGE } from '../workspaceArgument.ts'

/**
 * The MCP `search` tool over HTTP against real Postgres, with the production
 * types (VEL-538): what it finds across workspaces, what it never shows, its
 * workspace filter, paging and refusals.
 */

let database: TestDatabase
let app: Hono

beforeAll(async () => {
  database = await connectTestDatabase()
  app = createTestApp(database.db, silentLogger)
})

afterAll(async () => {
  await database.close()
})

let nextId = 1

const rpcResultSchema = z.object({ jsonrpc: z.literal('2.0'), result: z.record(z.string(), z.unknown()) })
const textResultSchema = z.object({ content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]) }).strict()
const toolErrorSchema = z.object({ content: z.tuple([z.object({ type: z.literal('text'), text: z.string() })]), isError: z.literal(true) })

async function rpc(secret: string, method: string, params: Readonly<Record<string, unknown>>): Promise<Record<string, unknown>> {
  const response = await app.request(MCP_PATH, {
    method: 'POST',
    headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json', authorization: `Bearer ${secret}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  })
  expect(response.status).toBe(200)

  return rpcResultSchema.parse(await response.json()).result
}

const answerSchema = z
  .object({
    results: z.array(
      z
        .object({
          id: z.string(),
          workspace_id: z.string(),
          workspace_name: z.string(),
          type: z.string(),
          title: z.string(),
          status: z.string(),
          archived: z.boolean(),
          owner: z.object({ id: z.string(), name: z.string().nullable() }).nullable(),
          tags: z.array(z.string()),
          updated_at: z.iso.datetime(),
          snippet: z.string(),
        })
        .strict(),
    ),
    next_cursor: z.string().nullable(),
  })
  .strict()

/** The answer's text, as sent, and parsed. */
async function searchAnswer(secret: string, args: Readonly<Record<string, unknown>>) {
  const text = textResultSchema.parse(await rpc(secret, 'tools/call', { name: 'search', arguments: args })).content[0].text

  return { text, answer: answerSchema.parse(JSON.parse(text)) }
}

async function searchRefusal(secret: string, args: Readonly<Record<string, unknown>>): Promise<string> {
  return toolErrorSchema.parse(await rpc(secret, 'tools/call', { name: 'search', arguments: args })).content[0].text
}

async function keyFor(person: AccountRecordCaller, role: 'editor' | 'viewer'): Promise<string> {
  const created = await testApiKeyService(database.db).createMine(person, { name: `${role} search key`, role })

  if (created.kind === 'refused') {
    throw new Error(`Could not create the key: ${created.refusal}`)
  }

  return created.value.secret
}

describe('the search tool (VEL-538)', () => {
  it('is a global tool that takes a workspace id as a filter, with no output schema', async () => {
    const w = await searchWorld(database.db, 'mcp-search-list')
    const key = await keyFor(w.person, 'viewer')
    const listed = z
      .object({
        tools: z.array(
          z.object({
            name: z.string(),
            description: z.string(),
            inputSchema: z.object({ properties: z.record(z.string(), z.unknown()), required: z.array(z.string()).optional() }),
            outputSchema: z.unknown().optional(),
            annotations: z.object({ readOnlyHint: z.boolean() }).loose().optional(),
          }),
        ),
      })
      .parse(await rpc(key, 'tools/list', {}))
    const tool = listed.tools.find((candidate) => candidate.name === 'search')

    expect(tool?.description).toContain('**')
    expect(tool?.outputSchema).toBeUndefined()
    expect(tool?.annotations?.readOnlyHint).toBe(true)
    expect(tool?.inputSchema.required).toEqual(['query'])
    expect(Object.keys(tool?.inputSchema.properties ?? {})).toEqual(
      expect.arrayContaining(['query', 'workspace', 'type', 'status', 'owner_id', 'tag', 'include_archived', 'cursor', 'limit']),
    )
    expect(tool?.inputSchema.properties).not.toHaveProperty('workspace_id')
  })

  it('finds a vendor, a system and a page across workspaces, and never a record the key cannot reach or a draft it may not see', async () => {
    const w = await searchWorld(database.db, 'mcp-search-find')
    const viewerKey = await keyFor(w.person, 'viewer')
    const word = uniqueWord()
    const vendor = await createIn(database.db, w.homeOwner, w.home, vendorInput(w, `${word} Hosting`))
    const system = await createIn(database.db, w.secondOwner, w.second, systemInput(w, `${word} Portal`, { ownerId: ownerIn(w, w.second).id }))
    const page = await createIn(database.db, w.homeOwner, w.home, pageInput(w, 'Travel', { body: `Book travel through ${word} before you fly.` }))
    await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Draft`, { status: 'draft', body: `${word} draft text` }))
    await createIn(database.db, w.elsewhereOwner, w.elsewhere, vendorInput(w, `${word} Secret`, { ownerId: ownerIn(w, w.elsewhere).id, body: `${word} secret body` }))

    // A viewer key: a viewer in home too, so the draft there is out of its reach.
    const { text, answer } = await searchAnswer(viewerKey, { query: word })

    expect(answer.results.map((result) => result.id).toSorted()).toEqual([vendor.id, system.id, page.id].toSorted())
    expect(text).not.toContain('Secret')
    expect(text).not.toContain('secret')
    expect(text).not.toContain('Draft')
    expect(text).not.toContain(w.elsewhere.id)
    const pageResult = answer.results.find((result) => result.id === page.id)
    expect(pageResult).toMatchObject({ workspace_id: w.home.id, workspace_name: w.home.name, type: 'page', owner: { id: w.owner.id, name: w.owner.title } })
    expect(pageResult?.snippet).toContain(`**${word}**`)

    // An editor key reaches the draft.
    const editorAnswer = await searchAnswer(await keyFor(w.person, 'editor'), { query: word, type: 'page' })
    expect(editorAnswer.answer.results.map((result) => result.status).toSorted()).toEqual(['draft', 'published'])
  })

  it('narrows to one workspace by id, and refuses an id the key cannot use with the workspace tools’ own words', async () => {
    const w = await searchWorld(database.db, 'mcp-search-workspace')
    const key = await keyFor(w.person, 'viewer')
    const word = uniqueWord()
    const inHome = await createIn(database.db, w.homeOwner, w.home, vendorInput(w, `${word} One`))
    await createIn(database.db, w.secondOwner, w.second, vendorInput(w, `${word} Two`, { ownerId: ownerIn(w, w.second).id }))
    await createIn(database.db, w.elsewhereOwner, w.elsewhere, vendorInput(w, `${word} Three`, { ownerId: ownerIn(w, w.elsewhere).id }))

    expect((await searchAnswer(key, { query: word, workspace: w.home.id })).answer.results.map((result) => result.id)).toEqual([inHome.id])
    expect(await searchRefusal(key, { query: word, workspace: w.elsewhere.id })).toBe(UNKNOWN_WORKSPACE_MESSAGE)
    expect(await searchRefusal(key, { query: word, workspace: 'no-such-id' })).toBe(UNKNOWN_WORKSPACE_MESSAGE)
  })

  it('pages with next_cursor and refuses a cursor from another search, a tag without a workspace, and an unknown tag', async () => {
    const w = await searchWorld(database.db, 'mcp-search-paging')
    const key = await keyFor(w.person, 'viewer')
    const word = uniqueWord()

    for (let index = 0; index < 3; index += 1) {
      await createIn(database.db, w.homeOwner, w.home, pageInput(w, `${word} Page ${index}`))
    }

    const first = (await searchAnswer(key, { query: word, limit: 2 })).answer
    expect(first.results).toHaveLength(2)
    expect(first.next_cursor).not.toBeNull()
    const second = (await searchAnswer(key, { query: word, limit: 2, cursor: first.next_cursor })).answer
    expect(second.results).toHaveLength(1)
    expect(second.next_cursor).toBeNull()
    expect(new Set([...first.results, ...second.results].map((result) => result.id)).size).toBe(3)

    expect(await searchRefusal(key, { query: `${word} other`, cursor: first.next_cursor })).toMatch(/^invalid_cursor: /u)
    expect(await searchRefusal(key, { query: word, tag: 'Finance' })).toMatch(/^invalid_input .*tag: /u)
    expect(await searchRefusal(key, { query: word, workspace: w.home.id, tag: 'No such tag' })).toMatch(/^tag_invalid: /u)
    expect(await searchRefusal(key, { query: word, type: 'vendor', status: 'live' })).toMatch(/^invalid_status: /u)
  })
})
