import { sql } from 'drizzle-orm'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'

import { InvalidInstanceError } from '../instance/invalidInstance.ts'
import { checkServerInstance } from '../instance/serverInstance.ts'
import { FIXTURE_RECORD_TYPES, fixtureInstance, fixtureInstanceWithoutTables } from '../testing/fixtureInstance/instance.ts'
import { fixtureBooking } from '../testing/fixtureInstance/schema.ts'
import { noContractingEntities, noCoverage, noExternalRefs, noLinks, noRecords, noSearch, noAttachments, noWorkspaces } from '../testing/auth.ts'
import { LINK_REFUSAL_STATUSES, RECORD_REFUSAL_STATUSES, SEARCH_REFUSAL_STATUSES } from '../routes/refusalStatuses.ts'
import { shippedMcpTools } from '../mcp/tools/shippedTools.ts'
import { record, workspace } from '../schema.ts'
import { defineExtension, defineOperation } from './extension.ts'
import type { Extension, ExtensionOperation, ExtensionSpec, ReadOperationSpec, WriteOperationSpec } from './extension.ts'
import { createExtensionCoreHandle } from './extensionCore.ts'
import { CORE_REFUSAL_STATUSES } from './refusals.ts'

/** What start-up refuses in an instance's extensions (VEL-762). Nothing here opens a database. */

type Read = ReadOperationSpec<z.ZodRawShape, null>
type Write = WriteOperationSpec<z.ZodRawShape, null>

const answer = () => Promise.resolve({ kind: 'ok', value: null } as const)

function read(overrides: Partial<Read> = {}): ExtensionOperation {
  return defineOperation({ name: 'list', access: 'read', route: { method: 'GET', path: '/shifts' }, input: {}, run: answer, ...overrides })
}

function write(overrides: Partial<Write> = {}): ExtensionOperation {
  return defineOperation({ name: 'add', access: 'write', route: { method: 'POST', path: '/shifts' }, input: {}, run: answer, ...overrides })
}

function extension(overrides: Partial<ExtensionSpec<null>> = {}): Extension {
  return defineExtension({ namespace: 'rota', tables: [], createServices: () => null, operations: () => [read()], ...overrides })
}

const withOperations = (...operations: readonly ExtensionOperation[]) => extension({ operations: () => operations })

/** Start-up's message for these extensions. Fails when it accepts them. */
function refusalOf(...extensions: readonly Extension[]): string {
  try {
    checkServerInstance({ ...fixtureInstance, extensions })
  } catch (error: unknown) {
    if (error instanceof InvalidInstanceError) {
      return error.message
    }

    throw error
  }

  throw new Error('Start-up accepted the extensions')
}

const only = (problem: string) => `The instance's extensions are invalid: extension "rota": ${problem}.`

/** A value as an instance written without types would pass it. */
function untyped<Expected>(value: unknown): Expected {
  return value as Expected
}

describe('start-up accepts', () => {
  it('the fixture’s extension, and an instance with none', () => {
    expect(checkServerInstance(fixtureInstance).extensions.map(({ namespace }) => namespace)).toEqual(['bookings'])
    expect(checkServerInstance(fixtureInstanceWithoutTables).extensions).toEqual([])
  })

  it('an extension with no table in an instance with no migrations', () => {
    expect(checkServerInstance({ ...fixtureInstanceWithoutTables, extensions: [extension()] }).extensions).toHaveLength(1)
  })

  it('two operations on one path with different methods, and one table in two extensions', () => {
    const shared = { tables: [fixtureBooking], operations: () => [read(), write()] }

    expect(checkServerInstance({ ...fixtureInstance, extensions: [extension(shared), extension({ ...shared, namespace: 'leave' })] }).extensions).toHaveLength(2)
  })
})

describe('start-up refuses an extension with (VEL-762)', () => {
  it.each(['', 'a', 'Rota', '1rota', 'my_rota', 'my-rota', 'r'.repeat(21), 'rota/x'])('the namespace "%s"', (namespace) => {
    expect(refusalOf(extension({ namespace }))).toContain('the namespace must be 2 to 20 lower-case letters and digits, starting with a letter')
  })

  it('the namespace of another', () => {
    expect(refusalOf(extension(), extension())).toBe('The instance\'s extensions are invalid: the namespace "rota" is used twice.')
  })

  it('a repeated operation name, or a repeated method and path', () => {
    expect(refusalOf(withOperations(read(), read({ route: { method: 'GET', path: '/other' } })))).toBe(only('operation "list" is declared twice'))
    expect(refusalOf(withOperations(read(), read({ name: 'again' })))).toBe(only('two operations have the route GET /shifts'))

    const one = read({ name: 'one', route: { method: 'GET', path: '/shifts/:id' }, input: { id: z.string() } })
    const other = read({ name: 'other', route: { method: 'GET', path: '/shifts/:shift' }, input: { shift: z.string() } })
    expect(refusalOf(withOperations(one, other))).toBe(only('two operations have the route GET /shifts/:_'))
  })

  it('a table that belongs to no workspace, or only might', () => {
    const noColumn = pgTable('acme_a', { id: text().primaryKey() })
    const nullable = pgTable('acme_b', { id: text().primaryKey(), workspaceId: text().references(() => workspace.id) })
    const noReference = pgTable('acme_c', { id: text().primaryKey(), workspaceId: text().notNull() })
    const wrongReference = pgTable('acme_d', { id: text().primaryKey(), workspaceId: text().notNull().references(() => record.id) })

    expect(refusalOf(extension({ tables: [untyped(noColumn), nullable, noReference, wrongReference] }))).toBe(
      only(['a', 'b', 'c', 'd'].map((name) => `table "acme_${name}" needs a NOT NULL workspaceId column that references workspace`).join('; extension "rota": ')),
    )
    expect(refusalOf(extension({ tables: [untyped(sql`acme_shift`)] }))).toBe(only('tables holds a value that is not a Drizzle table'))
  })

  it('a table with two columns of one name in the database, which would let an update move a row', () => {
    const twice = pgTable('acme_e', { id: text().primaryKey(), workspaceId: text().notNull().references(() => workspace.id), movedTo: text('workspace_id') })
    const byCase = pgTable('acme_f', { id: text().primaryKey(), workspaceId: text('workspace_id').notNull().references(() => workspace.id), workspace_id: text() })

    expect(refusalOf(extension({ tables: [twice, byCase] }))).toBe(only('table "acme_e" has two columns named "workspace_id"; extension "rota": table "acme_f" has two columns named "workspace_id"'))
  })

  it('a table of core’s, even one declared again under its name', () => {
    const again = pgTable('record', { id: text().primaryKey(), workspaceId: text().notNull().references(() => workspace.id) })

    for (const table of [record, again]) {
      expect(refusalOf(extension({ tables: [table] }))).toBe(only('table "record" is core\'s. An extension reaches core\'s records through createServices'))
    }
  })

  it('tables in an instance with no migrations folder', () => {
    expect(() => checkServerInstance({ ...fixtureInstanceWithoutTables, extensions: [extension({ tables: [fixtureBooking] })] })).toThrow(
      only('it has tables, and the instance has no migrationsFolder'),
    )
  })

  it('services that throw, or use core before the server has started', () => {
    const fails = extension({
      createServices: () => {
        throw new Error('no rota today')
      },
    })
    const early = defineExtension({ namespace: 'rota', tables: [], createServices: (core) => core.now(), operations: () => [] })

    expect(refusalOf(fails)).toBe(only('createServices or operations failed: Error: no rota today'))
    expect(refusalOf(early)).toContain("it used core's services before the server started")
  })
})

describe('start-up refuses an operation with (VEL-762)', () => {
  const inList = (problem: string) => only(`operation "list": ${problem}`)
  const inAdd = (problem: string) => only(`operation "add": ${problem}`)

  it('a tool and no route, which the types refuse first', () => {
    // @ts-expect-error An operation needs a route.
    const noRoute: Read = { name: 'list', access: 'read', input: {}, tool: { title: 'List', description: 'Lists shifts.' }, run: answer }

    expect(refusalOf(withOperations(defineOperation(noRoute)))).toBe(inList('route is not set'))
  })

  it('a value defineOperation did not make', () => {
    expect(refusalOf(withOperations(untyped({ name: 'list' })))).toBe(only('operation 1: was not made with defineOperation'))
    expect(refusalOf(extension({ operations: () => untyped('list') }))).toBe(only('createServices or operations failed: operations did not return a list'))
    expect(refusalOf(untyped({ namespace: 'rota' }))).toBe("The instance's extensions are invalid: extension 1: was not made with defineExtension.")
    expect(() => checkServerInstance({ ...fixtureInstance, extensions: untyped({}) })).toThrow('they must be a list')
  })

  it('a misspelt key', () => {
    expect(refusalOf(withOperations(defineOperation({ ...untyped<Read>({ refusal: {} }), name: 'list', access: 'read', route: { method: 'GET', path: '/shifts' }, input: {}, run: answer })))).toContain('"refusal"')
  })

  it('a method that does not go with its access', () => {
    expect(refusalOf(withOperations(read({ route: untyped({ method: 'POST', path: '/shifts' }) })))).toBe(inList("access 'read' does not go with POST"))
    expect(refusalOf(withOperations(write({ route: untyped({ method: 'GET', path: '/shifts' }) })))).toBe(inAdd("access 'write' does not go with GET"))
  })

  it.each(['', '/', 'shifts', '/shifts/', '/Shifts', '/shifts//x', '/shifts/*', '/shifts/:id?', '/shifts/:id{[0-9]+}', '/../shifts'])('the path "%s"', (path) => {
    expect(refusalOf(withOperations(read({ route: untyped({ method: 'GET', path }), input: { id: z.string() } })))).toBe(inList('route.path must be segments such as /shifts/:id'))
  })

  it('a path parameter that is not a text input of its own', () => {
    const at = (path: `/${string}`, input: z.ZodRawShape) => refusalOf(withOperations(read({ route: { method: 'GET', path }, input })))

    expect(at('/shifts/:id', {})).toBe(inList('path parameter "id" is not a text input'))
    expect(at('/shifts/:id', { id: z.number() })).toBe(inList('path parameter "id" is not a text input'))
    expect(at('/shifts/:id', { id: z.array(z.string()) })).toBe(inList('path parameter "id" is not a text input'))
    expect(at('/shifts/:slug', { slug: z.string() })).toBe(inList('path parameter "slug" is the workspace\'s'))
    expect(at('/shifts/:id/:id', { id: z.string() })).toBe(inList('path parameter "id" is repeated'))
  })

  it.each([
    ['an object', z.object({ from: z.string() })],
    ['a list of objects', z.array(z.object({}))],
    ['a list of lists', z.array(z.array(z.string()))],
    ['either of two types', z.union([z.string(), z.number()])],
    ['null', z.string().nullable()],
  ])('%s in a query string', (_case, field) => {
    expect(refusalOf(withOperations(read({ input: { period: field } })))).toBe(inList('input "period" cannot be read from a query string'))
    expect(checkServerInstance({ ...fixtureInstance, extensions: [withOperations(write({ input: { period: field } }))] }).extensions).toHaveLength(1)
  })

  it('an input no client can be told about', () => {
    expect(refusalOf(withOperations(write({ input: { day: z.date() } })))).toContain('operation "add": input "day" cannot be described to a client: ')
    expect(refusalOf(withOperations(write({ input: { 'the day': z.string() } })))).toBe(inAdd('input "the day" must be letters, digits and underscores'))
    expect(refusalOf(withOperations(write({ input: { day: untyped('string') } })))).toBe(inAdd('input.day is not a Zod schema'))
  })

  it.each(['workspace_id', 'change_summary', 'summary', 'sources'])('the input %s, which core adds', (name) => {
    expect(refusalOf(withOperations(write({ input: { [name]: z.string() } })))).toBe(inAdd(`input "${name}" is core's to add`))
    expect(refusalOf(withOperations(read({ input: { [name]: z.string() } })))).toBe(inList(`input "${name}" is core's to add`))
  })

  it('a refusal outside 4xx, or one that is core’s', () => {
    for (const status of [200, 399, 500, 409.5]) {
      expect(refusalOf(withOperations(write({ refusals: { shift_full: status } })))).toBe(inAdd('refusal "shift_full" needs a status from 400 to 499'))
    }

    for (const code of ['not_found', 'forbidden', 'invalid_input', 'conflict', 'provenance_required', 'cancelled', 'internal_error', 'rate_limited', 'too_large', 'slug_taken', 'link_exists', 'invalid_cursor']) {
      expect(refusalOf(withOperations(write({ refusals: { [code]: 409 } })))).toBe(inAdd(`refusal "${code}" is core's`))
    }

    expect(refusalOf(withOperations(write({ refusals: { 'Shift full': 409 } })))).toBe(inAdd('refusal "Shift full" must be lower-case letters, digits and underscores'))
  })

  it('the role owner and a tool, which no key or connected app could ever use', () => {
    const tool = { title: 'List', description: 'Lists shifts.' }

    expect(refusalOf(withOperations(read({ role: 'owner', tool })))).toBe(inList("role 'owner' does not go with a tool, because an API key or a connected app is never an owner"))
    expect(checkServerInstance({ ...fixtureInstance, extensions: [withOperations(read({ role: 'owner' }))] }).extensions).toHaveLength(1)
  })

  it('a tool name over 64 characters', () => {
    const longest = 'x'.repeat(64 - 'ext_rota_'.length)

    expect(checkServerInstance({ ...fixtureInstance, extensions: [withOperations(read({ name: longest }))] }).extensions).toHaveLength(1)
    expect(refusalOf(withOperations(read({ name: `${longest}x` })))).toContain('is longer than 64 characters')
  })

  it.each(['', 'List', 'list-all', '1st', 'list all'])('the name "%s"', (name) => {
    expect(refusalOf(withOperations(read({ name })))).toContain('name must be lower-case letters, digits and underscores')
  })
})

it('gives each code of core’s services one status, whichever service answers it', () => {
  for (const statuses of [RECORD_REFUSAL_STATUSES, LINK_REFUSAL_STATUSES, SEARCH_REFUSAL_STATUSES]) {
    expect(CORE_REFUSAL_STATUSES).toMatchObject(statuses)
  }
})

it('names every problem at once, with those of the rest of the instance', () => {
  expect(() => checkServerInstance({ ...fixtureInstance, recordTypes: [], extensions: [extension({ namespace: 'R', operations: () => [write({ refusals: { full: 200 }, route: { method: 'POST', path: '/:id' } })] })] })).toThrow(
    /record types are invalid.*the namespace must be.*path parameter "id".*refusal "full"/su,
  )
})

it('keeps every tool of core’s out of the extensions’ names', () => {
  const tools = shippedMcpTools({
    workspaces: noWorkspaces,
    registry: FIXTURE_RECORD_TYPES,
    records: noRecords,
    links: noLinks,
    coverage: noCoverage,
    search: noSearch,
    attachments: noAttachments,
    contractingEntities: noContractingEntities,
    externalRefs: noExternalRefs,
  })

  expect(tools.filter((tool) => tool.name.startsWith('ext_'))).toEqual([])
})

it('starts an extension once, so two servers never share its services', () => {
  const handle = createExtensionCoreHandle()
  const services = { records: noRecords, links: noLinks, search: noSearch, logger: { debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined }, now: () => new Date(0) }

  handle.start(services)
  expect(handle.core.now()).toEqual(new Date(0))
  expect(() => handle.start(services)).toThrow('already started')
})
