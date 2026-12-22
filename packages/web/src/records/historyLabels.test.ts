import { describe, expect, it } from 'vitest'

import { actorLabel, contentRemovedLabel, isLinkSource } from './historyLabels.ts'

describe('actorLabel', () => {
  it('names an account by its name, and a credential acting for it', () => {
    expect(actorLabel({ kind: 'account', accountId: 'a-1', name: 'Sam Example', credential: null })).toBe('Sam Example')
    expect(actorLabel({ kind: 'api_key', accountId: 'a-1', name: 'Sam Example', credential: null })).toBe('Sam Example (API key)')
    expect(actorLabel({ kind: 'oauth_grant', accountId: 'a-1', name: 'Sam Example', credential: null })).toBe('Sam Example (connected app)')
  })

  it('names the API key an account acted through, or says it was deleted (VEL-545)', () => {
    const key = { kind: 'api_key', accountId: 'a-1', name: 'Sam Example' }

    expect(actorLabel({ ...key, credential: { kind: 'api_key', name: 'Laptop agent', deleted: false } })).toBe('Sam Example, via key Laptop agent')
    expect(actorLabel({ ...key, credential: { kind: 'api_key', name: null, deleted: true } })).toBe('Sam Example, via a deleted key')
    expect(actorLabel({ ...key, credential: { kind: 'api_key', name: null, deleted: false } })).toBe('Sam Example, via an unnamed key')
    expect(actorLabel({ ...key, name: null, credential: { kind: 'api_key', name: 'Laptop agent', deleted: false } })).toBe('An API key, via key Laptop agent')
  })

  it('names the MCP client an account acted through, or says it was deleted (VEL-551)', () => {
    const client = { kind: 'oauth_grant', accountId: 'a-1', name: 'Sam Example' }

    expect(actorLabel({ ...client, credential: { kind: 'oauth_grant', name: 'Claude Code', deleted: false } })).toBe('Sam Example, via MCP client Claude Code')
    expect(actorLabel({ ...client, credential: { kind: 'oauth_grant', name: null, deleted: true } })).toBe('Sam Example, via a deleted MCP client')
    expect(actorLabel({ ...client, credential: { kind: 'oauth_grant', name: null, deleted: false } })).toBe('Sam Example, via an unnamed MCP client')
    expect(actorLabel({ ...client, name: null, credential: { kind: 'oauth_grant', name: 'Claude Code', deleted: false } })).toBe('A connected app, via MCP client Claude Code')
  })

  it('gives each kind of actor its own words when there is no name', () => {
    expect(actorLabel({ kind: 'account', accountId: 'a-1', name: null, credential: null })).toBe('An account that no longer exists')
    expect(actorLabel({ kind: 'api_key', accountId: null, name: null, credential: null })).toBe('An API key')
    expect(actorLabel({ kind: 'oauth_grant', accountId: null, name: null, credential: null })).toBe('A connected app')
    expect(actorLabel({ kind: 'operator', accountId: null, name: null, credential: null })).toBe('Someone at the command line')
    expect(actorLabel({ kind: 'system', accountId: null, name: null, credential: null })).toBe('Lumen')
    expect(actorLabel({ kind: 'robot', accountId: null, name: null, credential: null })).toBe('robot')
  })
})

describe('isLinkSource', () => {
  it('is true for http and https addresses only', () => {
    expect(isLinkSource('https://example.com/a')).toBe(true)
    expect(isLinkSource('http://example.com/a')).toBe(true)
    expect(isLinkSource('javascript:alert(1)')).toBe(false)
    expect(isLinkSource('docs/plans/plan.md')).toBe(false)
    expect(isLinkSource('VEL-527')).toBe(false)
  })
})

describe('contentRemovedLabel', () => {
  it('says the date the content was removed, and names no one', () => {
    expect(contentRemovedLabel('2026-12-05T10:00:00.000Z')).toMatch(/^Content removed on .*2026.* by a platform admin\.$/u)
  })
})
