import { randomUUID } from 'node:crypto'

import { eq } from 'drizzle-orm'
import type { Hono } from 'hono'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'

import { auditEntriesIn } from '../testing/audit.ts'
import { addBooking, bookingsIn } from '../testing/bookings.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { bearer, CREDENTIALS, EXTENSION_PROVENANCE, extensionWorld, keyOf, restAnswer, toolAnswer } from '../testing/extensions.ts'
import type { Answer, Args, Credential } from '../testing/extensions.ts'
import { fixtureBooking } from '../testing/fixtureInstance/schema.ts'
import { createRecordingLogger } from '../testing/logger.ts'
import { callTool, connectClient } from '../testing/oauth.ts'
import { addMembership, as, signInPerson } from '../testing/workspaces.ts'
import type { SignedInPerson, TestWorkspace } from '../testing/workspaces.ts'
import { defineExtension, defineOperation } from './extension.ts'
import type { Extension, ExtensionContext, ExtensionInsert, ExtensionOutcome, ExtensionTransaction, ExtensionWriteContext } from './extension.ts'
import type { ExtensionCore } from './extensionCore.ts'

/**
 * What an operation may do with its context, and when (VEL-762): each case is
 * an extension with a mistake in it, called through the real app against real
 * Postgres.
 */

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

type Outcome = ExtensionOutcome<unknown>

interface Probe {
  readonly read?: (context: ExtensionContext, core: ExtensionCore, input: { readonly text: string }) => Promise<Outcome>
  readonly write?: (context: ExtensionWriteContext, core: ExtensionCore, input: { readonly text: string }) => Promise<Outcome>
}

const done = { kind: 'ok', value: null } as const
const input = { text: z.string().default('') }

/** An extension with one read and one write, each doing what a test gives it. */
function probing({ read = () => Promise.resolve(done), write = () => Promise.resolve(done) }: Probe): Extension {
  return defineExtension({
    namespace: 'probe',
    tables: [fixtureBooking],
    createServices: (core) => core,
    operations: (core) => [
      defineOperation({
        name: 'look',
        access: 'read',
        route: { method: 'GET', path: '/look' },
        input,
        tool: { title: 'Look', description: 'Reads.' },
        run: (context, given) => read(context, core, given),
      }),
      defineOperation({
        name: 'act',
        access: 'write',
        route: { method: 'POST', path: '/act' },
        input,
        tool: { title: 'Act', description: 'Writes.' },
        run: (context, given) => write(context, core, given),
      }),
    ],
  })
}

const probePath = (workspace: TestWorkspace, path: string) => `/v1/ext/probe/workspaces/${workspace.slug}${path}`

async function look(app: Hono, person: SignedInPerson, workspace: TestWorkspace): Promise<Answer> {
  return restAnswer(await app.request(probePath(workspace, '/look'), as(person)))
}

async function act(app: Hono, person: SignedInPerson, workspace: TestWorkspace, body: Args = {}): Promise<Answer> {
  return restAnswer(await app.request(probePath(workspace, '/act'), as(person, { method: 'POST', body })))
}

function newBooking(label: string): ExtensionInsert<typeof fixtureBooking> {
  return { id: randomUUID(), label, places: 1, sources: [] }
}

const ADDED = { action: 'booking_added', targetId: 'booking' } as const
const add = (label: string) => async (tx: ExtensionTransaction) => {
  await tx.insert(fixtureBooking, newBooking(label))

  return done
}

describe('a context kept after its operation has ended (VEL-762)', () => {
  it('serves the next person nothing from the first person’s workspace', async () => {
    const { logger, lines } = createRecordingLogger()
    let kept: ExtensionContext | undefined
    const extension = probing({
      read: async (context) => {
        kept ??= context

        return { kind: 'ok', value: await kept.data.select(fixtureBooking) }
      },
    })
    const { app, person, home, other } = await extensionWorld(database.db, 'life-kept', 'editor', [extension], logger)
    await addBooking(database.db, home.id, 'Private to home')
    const viewer = await signInPerson(database.db, app, 'life-kept-viewer')
    await addMembership(database.db, other.id, viewer.accountId, 'viewer')

    expect(await look(app, person, home)).toMatchObject({ outcome: 'ok', value: [{ label: 'Private to home' }] })
    expect(await look(app, viewer, other)).toEqual({ outcome: 'internal_error', value: { error: 'internal_error' } })
    expect(lines.join('\n')).toContain('used the context of an operation that has ended')
  })

  it('does not let a read write, or call core’s services', async () => {
    const { logger, lines } = createRecordingLogger()
    let kept: ExtensionWriteContext | undefined
    let step: 'data' | 'core' = 'data'
    const extension = probing({
      write: (context) => {
        kept = context

        return Promise.resolve(done)
      },
      read: async (_context, core) => {
        if (kept === undefined) {
          return { kind: 'refused', refusal: 'not_found' }
        }

        return step === 'data' ? kept.data.write(ADDED, add('By a GET')) : { kind: 'ok', value: await core.records.list(kept.caller, {}) }
      },
    })
    const { app, person, home } = await extensionWorld(database.db, 'life-kept-write', 'editor', [extension], logger)

    expect(await act(app, person, home)).toMatchObject({ outcome: 'ok' })
    expect(await look(app, person, home)).toMatchObject({ outcome: 'internal_error' })
    step = 'core'
    expect(await look(app, person, home)).toMatchObject({ outcome: 'internal_error' })
    expect(lines.filter((line) => line.includes('used the context of an operation that has ended'))).toHaveLength(2)
    expect(await bookingsIn(database.db, home.id)).toEqual([])
  })
})

/** Calls that would each take a second database connection inside a write. */
const INSIDE: readonly (readonly [string, (context: ExtensionWriteContext, core: ExtensionCore) => Promise<unknown>])[] = [
  ['data.select', ({ data }) => data.select(fixtureBooking)],
  ['data.count', ({ data }) => data.count(fixtureBooking)],
  ['another data.write', ({ data }) => data.write(ADDED, add('Nested'))],
  ['a core service that reads', ({ caller }, core) => core.records.list(caller, {})],
  ['a core service that writes', ({ caller }, core) => core.records.archive(caller, 'any-record', { expectedRevision: 1 })],
  ['core’s search', ({ caller }, core) => core.search.search(caller, { q: 'any' })],
]

describe('inside data.write (VEL-762)', () => {
  it.each(INSIDE)('%s is refused with words that say what to do, and undoes the write', async (_case, call) => {
    const { logger, lines } = createRecordingLogger()
    const extension = probing({
      write: (context, core) =>
        context.data.write(ADDED, async (tx) => {
          await tx.insert(fixtureBooking, newBooking('Outer'))
          // Hidden, as an extension that expects its cache to be missing might.
          await call(context, core).catch(() => undefined)

          return done
        }),
    })
    const { app, person, home } = await extensionWorld(database.db, 'life-inside', 'editor', [extension], logger)

    expect(await act(app, person, home)).toMatchObject({ outcome: 'internal_error' })
    expect(lines.join('\n')).toContain("Use the write's tx, or make the call before or after the write")
    expect(await bookingsIn(database.db, home.id)).toEqual([])
    expect((await auditEntriesIn(database.db, home.id)).filter((entry) => entry.action === 'extension.changed')).toEqual([])
  })

  // Twice as many requests as the pool has connections. Each holds one, and without the rule waits for another for ever.
  it('leaves the server answering when many requests make that mistake at once', { timeout: 40_000 }, async () => {
    const own = await connectTestDatabase()
    const extension = probing({
      write: ({ data }) =>
        data.write(ADDED, async (tx) => {
          await tx.select(fixtureBooking)
          await data.count(fixtureBooking)

          return done
        }),
    })

    try {
      const { app, person, home } = await extensionWorld(own.db, 'life-pool', 'editor', [extension])
      const all = Promise.all(Array.from({ length: 20 }, () => act(app, person, home))).then((answers) => answers.map(({ outcome }) => outcome))
      const waited = new Promise<'still waiting'>((resolve) => {
        setTimeout(() => resolve('still waiting'), 10_000).unref()
      })

      // So a pool that never empties fails here, and not by hanging the suite.
      expect(await Promise.race([all.catch(() => 'closed'), waited])).toEqual(Array.from({ length: 20 }, () => 'internal_error'))
      expect((await app.request('/healthz')).status).toBe(200)
    } finally {
      await own.close()
    }
  })
})

/** The rejections nothing handled while `work` ran. Node ends the server on one. */
async function unhandledDuring(work: () => Promise<void>): Promise<readonly unknown[]> {
  const seen: unknown[] = []
  const listener = (reason: unknown) => {
    seen.push(reason)
  }
  process.on('unhandledRejection', listener)

  try {
    await work()
    // Node reports one after the microtasks of the turn it was rejected in.
    await new Promise((resolve) => {
      setTimeout(resolve, 50)
    })
  } finally {
    process.off('unhandledRejection', listener)
  }

  return seen
}

describe('a call that is not awaited (VEL-762)', () => {
  it('fails the operation when it is a failing statement in a write, and leaves the server up', async () => {
    const extension = probing({
      write: ({ data }) =>
        data.write(ADDED, async (tx) => {
          void tx.insert(fixtureBooking, newBooking('Taken'))
          await tx.select(fixtureBooking)

          return done
        }),
    })
    const { app, person, home } = await extensionWorld(database.db, 'life-statement', 'editor', [extension])
    await addBooking(database.db, home.id, 'Taken')

    expect(
      await unhandledDuring(async () => {
        expect(await act(app, person, home)).toMatchObject({ outcome: 'internal_error' })
      }),
    ).toEqual([])
    expect(await bookingsIn(database.db, home.id)).toHaveLength(1)
  })

  it.each([
    ['would fail', 'Taken'],
    ['would work', 'New'],
  ])('never answers 200 for a write that %s, and saves nothing', async (_case, label) => {
    let late: Promise<unknown> = Promise.resolve()
    const extension = probing({
      write: ({ data }) => {
        late = data.write(ADDED, add(label))

        return Promise.resolve(done)
      },
    })
    const { app, person, home } = await extensionWorld(database.db, 'life-write', 'editor', [extension])
    await addBooking(database.db, home.id, 'Taken')

    expect(
      await unhandledDuring(async () => {
        expect(await act(app, person, home)).toMatchObject({ outcome: 'internal_error' })
      }),
    ).toEqual([])
    // Settled either way before the rows are read, so a late commit would show.
    await late.catch(() => undefined)
    expect((await bookingsIn(database.db, home.id)).map((row) => row.label)).toEqual(['Taken'])
  })

  it('fails the operation when it is one of core’s services, whose write is undone', async () => {
    let late: Promise<unknown> = Promise.resolve()
    const extension = probing({
      write: ({ caller }, core) => {
        late = core.records.create(caller, personNamed('Not awaited'))

        return Promise.resolve(done)
      },
    })
    const { app, person, home } = await extensionWorld(database.db, 'life-core', 'editor', [extension])

    expect(await act(app, person, home)).toMatchObject({ outcome: 'internal_error' })
    expect(await late).toMatchObject({ kind: 'refused', refusal: 'cancelled' })
    expect((await auditEntriesIn(database.db, home.id)).filter((entry) => entry.actorAccountId === person.accountId)).toEqual([])
  })

  it('may be one of several reads at once, and never a write beside another call', async () => {
    const extension = probing({
      read: async ({ data }) => ({ kind: 'ok', value: (await Promise.all([data.select(fixtureBooking), data.count(fixtureBooking)]))[1] }),
      write: async ({ data }) => {
        await Promise.all([data.count(fixtureBooking), data.write(ADDED, add('Beside'))])

        return done
      },
    })
    const { app, person, home } = await extensionWorld(database.db, 'life-beside', 'editor', [extension])

    expect(await look(app, person, home)).toEqual({ outcome: 'ok', value: 0 })
    expect(await act(app, person, home)).toMatchObject({ outcome: 'internal_error' })
    expect(await bookingsIn(database.db, home.id)).toEqual([])
  })
})

it('fails an operation that hides the error of a call, and undoes a write that follows it', async () => {
  const extension = probing({
    write: async ({ data }) => {
      await data.select(fixtureBooking, { limit: 0 }).catch(() => undefined)

      return data.write(ADDED, add('After an error'))
    },
  })
  const { app, person, home } = await extensionWorld(database.db, 'life-hidden', 'editor', [extension])

  expect(await act(app, person, home)).toMatchObject({ outcome: 'internal_error' })
  expect(await bookingsIn(database.db, home.id)).toEqual([])
})

function personNamed(title: string, overrides: { readonly email?: string; readonly slug?: string } = {}) {
  const { email = `${randomUUID()}@example.com`, slug } = overrides

  return { type: 'person', title, status: 'active', body: '', classification: 'personal_information', fields: { email }, ...(slug === undefined ? {} : { slug }) } as const
}

describe('core’s services work only in the operation’s workspace (VEL-762)', () => {
  /** A person who may write in both workspaces, with a record in each. */
  async function inBoth(label: string, probe: Probe) {
    const { app, person, home, other } = await extensionWorld(database.db, label, 'editor', [probing(probe)])
    await addMembership(database.db, other.id, person.accountId, 'editor')
    const createIn = async (workspace: TestWorkspace) => {
      const made = await app.request(`/v1/workspaces/${workspace.slug}/records`, as(person, { method: 'POST', body: personNamed('Findable Person') }))

      return z.object({ record: z.object({ id: z.string() }) }).parse(await made.json()).record.id
    }

    return { app, person, home, mine: await createIn(home), other, theirs: await createIn(other) }
  }

  it('finds no record of another one, by id or in a list', async () => {
    const { app, person, home, mine, other, theirs } = await inBoth('life-record', {
      write: async ({ caller }, core, { text: id }) => {
        const found = await core.records.get(caller, id)

        return found.kind === 'ok' ? { kind: 'ok', value: found.value.id } : { kind: 'refused', refusal: found.refusal }
      },
      read: async ({ caller }, core) => {
        const page = await core.records.list(caller, { title: 'Findable' })

        return page.kind === 'ok' ? { kind: 'ok', value: page.value.records.map(({ id }) => id) } : { kind: 'refused', refusal: page.refusal }
      },
    })

    expect(await act(app, person, home, { text: mine })).toEqual({ outcome: 'ok', value: mine })
    expect(await act(app, person, home, { text: theirs })).toMatchObject({ outcome: 'not_found' })
    expect(await act(app, person, other, { text: theirs })).toEqual({ outcome: 'ok', value: theirs })
    expect(await look(app, person, home)).toEqual({ outcome: 'ok', value: [mine] })
  })

  it('searches only there, and refuses a workspace of the extension’s own', async () => {
    let workspace: string | undefined
    const { app, person, home, mine, other } = await inBoth('life-search', {
      read: async ({ caller }, core) => {
        // The types leave `workspace` out. This is what code without them could pass.
        const page = await core.search.search(caller, { q: 'Findable', ...(workspace === undefined ? {} : { workspace }) })

        return page.kind === 'ok' ? { kind: 'ok', value: page.value.results.map(({ id }) => id) } : { kind: 'refused', refusal: page.refusal }
      },
    })

    expect(await look(app, person, home)).toEqual({ outcome: 'ok', value: [mine] })
    workspace = other.slug
    expect(await look(app, person, home)).toMatchObject({ outcome: 'internal_error' })
  })
})

/** Calls the write with each credential. */
async function actWith(credential: Credential, app: Hono, person: SignedInPerson, workspace: TestWorkspace, args: Args): Promise<Answer> {
  switch (credential) {
    case 'a session cookie':
      return act(app, person, workspace, args)
    case 'an API key on REST':
      return restAnswer(await app.request(probePath(workspace, '/act'), { method: 'POST', headers: bearer((await keyOf(database.db, person)).secret), body: JSON.stringify(args) }))
    case 'an API key on MCP':
      return toolAnswer(await callTool(app, (await keyOf(database.db, person)).secret, 'ext_probe_act', { workspace_id: workspace.id, ...EXTENSION_PROVENANCE, ...args }))
    case 'an OAuth connection': {
      const { tokens } = await connectClient(app, person, { workspaceIds: [workspace.id], access: 'write' })

      return toolAnswer(await callTool(app, tokens.access_token, 'ext_probe_act', { workspace_id: workspace.id, ...EXTENSION_PROVENANCE, ...args }))
    }
  }
}

describe.each(CREDENTIALS)('an operation called with %s (VEL-762)', (credential) => {
  it('passes on a refusal of core’s services with its own code', async () => {
    const extension = probing({
      write: async ({ caller, provenance }, core, { text: email }) => {
        const made = await core.records.create(caller, { ...personNamed('Someone', { email }), ...provenance })

        return made.kind === 'ok' ? { kind: 'ok', value: made.value.id } : { kind: 'refused', refusal: made.refusal, issues: made.issues }
      },
    })
    const { app, person, home } = await extensionWorld(database.db, 'life-pass', 'editor', [extension])
    const email = `${randomUUID()}@example.com`

    expect(await actWith(credential, app, person, home, { text: email })).toMatchObject({ outcome: 'ok' })
    expect(await actWith(credential, app, person, home, { text: email })).toMatchObject({ outcome: 'email_taken' })
    expect(await actWith(credential, app, person, home, { text: 'not an address' })).toMatchObject({ outcome: 'invalid_fields' })
  })

  it('knows whose account it acts for and the surface, and is told nothing else about them', async () => {
    const extension = probing({
      write: ({ accountId, surface, caller }) => Promise.resolve({ kind: 'ok', value: { accountId, surface, caller, keys: Object.keys(caller) } }),
    })
    const { app, person, home } = await extensionWorld(database.db, 'life-who', 'editor', [extension])
    const surface = credential === 'a session cookie' ? 'ui' : credential === 'an API key on REST' ? 'api' : 'mcp'

    expect(await actWith(credential, app, person, home, {})).toEqual({ outcome: 'ok', value: { accountId: person.accountId, surface, caller: {}, keys: [] } })
  })
})

it('lets an operation map a stale record to conflict, and pass a refusal on as it came', async () => {
  const extension = probing({
    write: async ({ caller }, core, { text: id }) => {
      const archived = await core.records.archive(caller, id, { expectedRevision: 1 })

      switch (archived.kind) {
        case 'ok':
          return { kind: 'ok', value: { id: archived.value.id } }
        case 'stale':
          return { kind: 'refused', refusal: 'conflict' }
        case 'refused':
          return archived
      }
    },
  })
  const { app, person, home } = await extensionWorld(database.db, 'life-stale', 'editor', [extension])
  const made = await app.request(`/v1/workspaces/${home.slug}/records`, as(person, { method: 'POST', body: personNamed('Archived Person') }))
  const { record } = z.object({ record: z.object({ id: z.string() }) }).parse(await made.json())
  const archive = (id: string) => app.request(probePath(home, '/act'), as(person, { method: 'POST', body: { text: id } }))

  expect(await (await archive(record.id)).json()).toEqual({ id: record.id })
  const again = await archive(record.id)
  expect(again.status).toBe(409)
  expect(await again.json()).toEqual({ error: 'conflict' })
  expect((await archive('nothing')).status).toBe(404)
})

it('gives a refusal of core’s services the status core’s own routes give it, too_large included', async () => {
  const refusals = { archived: 409, slug_required: 422, invalid_title: 400, too_large: 413, link_exists: 409, invalid_cursor: 400 } as const
  const codes = Object.keys(refusals) as readonly (keyof typeof refusals)[]
  let refusal: keyof typeof refusals = 'archived'
  const extension = probing({ read: () => Promise.resolve({ kind: 'refused', refusal }) })
  const { app, person, home } = await extensionWorld(database.db, 'life-status', 'editor', [extension])

  for (refusal of codes) {
    const response = await app.request(probePath(home, '/look'), as(person))

    expect(response.status, refusal).toBe(refusals[refusal])
    expect(await response.json()).toEqual({ error: refusal })
  }
})

it('answers a value Postgres cannot hold with invalid_input, and never with Postgres’s words', async () => {
  const { logger, lines } = createRecordingLogger()
  const extension = probing({
    write: ({ data }) => data.write(ADDED, async (tx) => (await tx.insert(fixtureBooking, { ...newBooking('Many'), places: 3_000_000_000 }), done)),
    // Text an integer column cannot read.
    read: async ({ data }) => ({ kind: 'ok', value: await data.select(fixtureBooking, { where: eq(fixtureBooking.places, Number.NaN) }) }),
  })
  const { app, person, home } = await extensionWorld(database.db, 'life-value', 'editor', [extension], logger)
  const refused = { outcome: 'invalid_input', value: { error: 'invalid_input', issues: [{ path: '', message: 'A value is too large or not one the database can hold' }] } }

  expect(await act(app, person, home)).toEqual(refused)
  expect(await look(app, person, home)).toEqual(refused)
  expect(lines.filter((line) => line.includes('the database refused a value'))).toHaveLength(2)
  expect(lines.join('\n')).not.toContain('3000000000')
  expect(await bookingsIn(database.db, home.id)).toEqual([])
})

it('refuses in the types a code an operation does not declare, in its answer and in its constraints', () => {
  const rest = { name: 'act', route: { method: 'POST', path: '/act' }, input: {}, refusals: { label_taken: 409 } } as const

  defineOperation({ ...rest, access: 'write', run: ({ data }) => data.write({ ...ADDED, constraints: { fixture_booking_label_unique: 'label_taken' } }, add('Declared')) })
  // @ts-expect-error `label_takn` is not one of the operation's refusals.
  defineOperation({ ...rest, access: 'write', run: ({ data }) => data.write({ ...ADDED, constraints: { fixture_booking_label_unique: 'label_takn' } }, add('Misspelt')) })
  // @ts-expect-error `label_takn` is not one of the operation's refusals.
  defineOperation({ ...rest, access: 'write', run: () => Promise.resolve({ kind: 'refused', refusal: 'label_takn' }) })
  expect(defineOperation({ ...rest, access: 'write', run: () => Promise.resolve({ kind: 'refused', refusal: 'label_taken' }) })).toBeDefined()
})
