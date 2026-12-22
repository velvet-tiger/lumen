import { defineExternalRefProvider } from '../../externalRefs/instanceProvider.ts'
import type { InstanceProvider, InstanceProviderMethods } from '../../externalRefs/instanceProvider.ts'
import type { ExternalContact } from '../../externalRefs/provider.ts'

/**
 * The fixture instance's own external reference provider: a help desk that
 * lives in memory. It searches and lists contacts, so core's tests cover every
 * method an instance can write (VEL-763).
 */

const ORIGIN = 'https://desk.example.com'
const SOURCE = 'example-desk'

interface DeskItem {
  readonly objectType: string
  readonly title: string
  readonly state: string | null
  readonly people: readonly ExternalContact[]
}

const ITEMS: ReadonlyMap<string, DeskItem> = new Map([
  ['T-1', { objectType: 'ticket', title: 'Printer offline', state: 'Open', people: [] }],
  ['T-2', { objectType: 'ticket', title: 'Printer out of paper', state: 'Closed', people: [] }],
  [
    'Q-1',
    {
      objectType: 'queue',
      title: 'Printers',
      state: null,
      people: [{ externalId: 'P-1', name: 'Dana Desk', email: 'dana@example.com', titles: ['Lead'], url: `${ORIGIN}/people/P-1` }],
    },
  ],
])

function parseDeskAddress(input: string): { readonly objectType: null; readonly externalId: string } | null {
  const id = input.startsWith(`${ORIGIN}/`) ? input.slice(ORIGIN.length + 1) : input

  return /^[A-Z]-[0-9]{1,9}$/u.test(id) ? { objectType: null, externalId: id } : null
}

export const deskMethods: InstanceProviderMethods = {
  parseAddress: parseDeskAddress,
  fetch: async ({ objectType, externalId }) => {
    const item = ITEMS.get(externalId)

    return item === undefined || item.objectType !== objectType
      ? { kind: 'not_found' }
      : { kind: 'found', snapshot: { displayName: item.title, summary: null, status: item.state, url: `${ORIGIN}/${externalId}`, source: SOURCE } }
  },
  search: async ({ objectType, query, limit }) => ({
    kind: 'found',
    items: [...ITEMS]
      .filter(([, item]) => item.objectType === objectType && item.title.toLowerCase().includes(query.toLowerCase()))
      .slice(0, limit)
      .map(([externalId, item]) => ({ externalId, displayName: item.title, description: item.state, detail: null })),
    createUrl: `${ORIGIN}/new`,
  }),
  contacts: async ({ externalId }) => {
    const item = ITEMS.get(externalId)

    return item === undefined ? { kind: 'not_found' } : { kind: 'found', contacts: item.people, truncated: false }
  },
}

export const EXAMPLE_DESK_DECLARATION = {
  name: 'example_desk',
  displayName: 'Example Desk',
  objectTypes: [
    { name: 'ticket', displayName: 'Ticket' },
    { name: 'queue', displayName: 'Queue', contacts: true },
  ],
  searchable: true,
} as const

export const exampleDeskProvider: InstanceProvider = defineExternalRefProvider({ declaration: EXAMPLE_DESK_DECLARATION, create: () => deskMethods })
