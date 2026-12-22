import { describe, expect, it } from 'vitest'

import { InvalidInstanceError } from '../instance/invalidInstance.ts'
import { checkServerInstance } from '../instance/serverInstance.ts'
import { silentLogger } from '../testing/logger.ts'
import { deskMethods, EXAMPLE_DESK_DECLARATION, exampleDeskProvider } from '../testing/fixtureInstance/exampleDesk.ts'
import { fixtureInstance, fixtureInstanceWithoutKelpie, fixtureInstanceWithoutProviders } from '../testing/fixtureInstance/instance.ts'
import { defineExternalRefProvider, KELPIE_PROVIDER } from './instanceProvider.ts'
import type { InstanceProvider } from './instanceProvider.ts'

/** The start-up check of `externalRefProviders`, through the instance check a server runs (VEL-763). */

/** Why the instance is refused with these providers, as the web service checks it. */
function refusalOf(externalRefProviders: unknown, parts: Readonly<Record<string, unknown>> = {}): string {
  try {
    checkServerInstance(Object.assign({}, fixtureInstance, { externalRefProviders }, parts), { createProviders: true })
  } catch (error: unknown) {
    if (error instanceof InvalidInstanceError) {
      return error.message
    }

    throw error
  }

  throw new Error('The instance was accepted.')
}

/** A desk with parts of its declaration or methods replaced by values the types would refuse. */
function desk(declaration: Readonly<Record<string, unknown>> = {}, methods: object = deskMethods): InstanceProvider {
  return defineExternalRefProvider({ declaration: Object.assign({}, EXAMPLE_DESK_DECLARATION, declaration), create: () => Object.assign(Object.create(null), methods) })
}

const { search: _search, contacts: _contacts, ...onlyFetch } = deskMethods

describe('the providers an instance lists', () => {
  it('are known by name in its order, and none is needed', () => {
    const names = (instance: typeof fixtureInstanceWithoutProviders) => checkServerInstance(instance).externalRefProviders.declarations.map((declaration) => declaration.name)

    expect(names(fixtureInstance)).toEqual(['kelpie', 'example_desk'])
    expect(names(fixtureInstanceWithoutKelpie)).toEqual(['example_desk'])
    expect(names(fixtureInstanceWithoutProviders)).toEqual([])
    expect(checkServerInstance(fixtureInstance).externalRefProviders.kelpie).toBe(true)
    expect(checkServerInstance(fixtureInstanceWithoutKelpie).externalRefProviders.kelpie).toBe(false)
  })

  it.each([
    ['a value that is not a list', 'kelpie', 'they must be a list'],
    ['a plain object', [{ declaration: EXAMPLE_DESK_DECLARATION, create: () => deskMethods }], 'provider 1: was not made with defineExternalRefProvider'],
    ['a name the table cannot store', [desk({ name: 'Example-Desk' })], 'provider 1: declaration name must be 1 to 50 lower-case letters and underscores'],
    ['no object types', [desk({ objectTypes: [] })], 'provider 1: declaration objectTypes is empty'],
    ['a display name with nothing visible', [desk({ displayName: ' ' })], 'provider 1: declaration displayName'],
    ['searchable left out', [desk({ searchable: undefined })], 'provider 1: declaration searchable is not set'],
    ['the name core reserves', [desk({ name: 'kelpie' })], 'provider "kelpie": the name "kelpie" is core\'s. List KELPIE_PROVIDER to use Kelpie'],
    ['a name used twice', [exampleDeskProvider, exampleDeskProvider], 'the name "example_desk" is used twice'],
    ['Kelpie listed twice', [KELPIE_PROVIDER, KELPIE_PROVIDER], 'the name "kelpie" is used twice'],
    ['an object type declared twice', [desk({ objectTypes: [...EXAMPLE_DESK_DECLARATION.objectTypes, { name: 'ticket', displayName: 'Again' }] })], 'the object type "ticket" is declared twice'],
    ['create that is not a function', [defineExternalRefProvider(Object.assign({ declaration: EXAMPLE_DESK_DECLARATION, create: () => deskMethods }, { create: 'later' }))], 'create is not a function'],
    ['a missing method', [desk({}, { ...deskMethods, fetch: undefined })], 'create gave the wrong methods: fetch is not a function'],
    ['a missing parseAddress', [desk({}, { ...deskMethods, parseAddress: undefined })], 'create gave the wrong methods: parseAddress is not a function'],
    ['a declared search with no method', [desk({}, { ...onlyFetch, contacts: deskMethods.contacts })], 'says it can search, but has no search'],
    ['a search it did not declare', [desk({ searchable: false })], 'says it cannot search, but has a search'],
    ['declared contacts with no method', [desk({}, { ...onlyFetch, search: deskMethods.search })], 'declares contacts, but has no contacts'],
    ['contacts it did not declare', [desk({ objectTypes: [{ name: 'ticket', displayName: 'Ticket' }] })], 'has contacts, but declares none'],
    ['a search that is not a function', [desk({}, { ...deskMethods, search: 'yes' })], 'create gave the wrong methods: search is not a function'],
  ])('are refused for %s', (_case, providers, message) => {
    const refusal = refusalOf(providers)

    expect(refusal).toContain("The instance's externalRefProviders are invalid: ")
    expect(refusal).toContain(message)
  })

  it('may leave out search and contacts when they declare neither', () => {
    const plain = desk({ searchable: false, objectTypes: [{ name: 'ticket', displayName: 'Ticket' }] }, onlyFetch)

    expect(Object.keys(onlyFetch).toSorted()).toEqual(['fetch', 'parseAddress'])
    expect(() => checkServerInstance({ ...fixtureInstance, externalRefProviders: [plain] }, { createProviders: true })).not.toThrow()
  })

  it('are refused when create throws, or uses core before the server starts', () => {
    const broken = defineExternalRefProvider({ declaration: EXAMPLE_DESK_DECLARATION, create: () => { throw new Error('no address set') } })
    const eager = defineExternalRefProvider({ declaration: { ...EXAMPLE_DESK_DECLARATION, name: 'eager' }, create: (core) => { core.logger.info('hello'); return deskMethods } })
    const refusal = refusalOf([broken, eager])

    expect(refusal).toContain('provider "example_desk": create failed: ')
    expect(refusal).toContain('provider "eager": create failed: it used core before the server started')
  })

  it('are checked together with the rest, so every problem is named at once', () => {
    const refusal = refusalOf([desk({ name: 'kelpie' }), 7], { settings: { ...fixtureInstance.settings, seedWorkspaces: [] } })

    expect(refusal).toContain("is core's")
    expect(refusal).toContain('provider 2: was not made with')
    expect(refusal).toContain('seedWorkspaces is empty')
  })

  it('are what a record type may point at, and no others', () => {
    const pointing = (provider: string, objectType: string) => ({
      recordTypes: fixtureInstance.recordTypes.map((type) => (type.name === 'system' ? { ...type, externalRefs: [{ provider, objectType, label: 'Item' }] } : type)),
    })

    expect(refusalOf([exampleDeskProvider], pointing('kelpie', 'company'))).toContain('Record type "system": the external reference provider "kelpie" is not registered')
    expect(refusalOf(undefined, pointing('example_desk', 'ticket'))).toContain('"example_desk" is not registered')
    expect(refusalOf([exampleDeskProvider], pointing('example_desk', 'invoice'))).toContain('invoice')
    expect(() => checkServerInstance({ ...fixtureInstance, externalRefProviders: [exampleDeskProvider], ...pointing('example_desk', 'ticket') })).not.toThrow()
  })

  it('are created once, when the web service starts, and never by a command or the worker', () => {
    let created = 0
    const counted = defineExternalRefProvider({ declaration: EXAMPLE_DESK_DECLARATION, create: () => { created += 1; return deskMethods } })
    const instance = { ...fixtureInstance, externalRefProviders: [counted] }

    const unmade = checkServerInstance(instance)
    expect(created).toBe(0)
    expect(() => unmade.externalRefProviders.startOwn({ logger: silentLogger, now: () => new Date() })).toThrow('checked without createProviders')

    const made = checkServerInstance(instance, { createProviders: true })
    expect(made.externalRefProviders.startOwn({ logger: silentLogger, now: () => new Date() }).map((provider) => provider.name)).toEqual(['example_desk'])
    expect(created).toBe(1)
  })

  it('get a working clock and logger once the server has started, and nothing else', async () => {
    const at = new Date('2026-12-01T00:00:00Z')
    let keys: readonly string[] = []
    const dated = defineExternalRefProvider({
      declaration: EXAMPLE_DESK_DECLARATION,
      create: (core) => {
        keys = Object.keys(core)
        return { ...deskMethods, fetch: async () => ({ kind: 'found', snapshot: { displayName: core.now().toISOString(), summary: null, status: null, url: 'https://desk.example.com/T-1', source: null } }) }
      },
    })
    const [provider] = checkServerInstance({ ...fixtureInstance, externalRefProviders: [dated] }, { createProviders: true }).externalRefProviders.startOwn({ logger: silentLogger, now: () => at })

    expect(keys.toSorted()).toEqual(['logger', 'now'])
    expect(await provider?.fetch({ workspaceId: 'w', objectType: 'ticket', externalId: 'T-1', expectedSource: null })).toMatchObject({ snapshot: { displayName: at.toISOString() } })
  })
})
