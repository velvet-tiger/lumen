import { describe, expect, it } from 'vitest'

import { actorLabel, isLinkSource } from './historyLabels.ts'

describe('actorLabel', () => {
  it('names an account by its name, and a credential acting for it', () => {
    expect(actorLabel({ kind: 'account', accountId: 'a-1', name: 'Sam Example' })).toBe('Sam Example')
    expect(actorLabel({ kind: 'api_key', accountId: 'a-1', name: 'Sam Example' })).toBe('Sam Example (API key)')
    expect(actorLabel({ kind: 'oauth_client', accountId: 'a-1', name: 'Sam Example' })).toBe('Sam Example (OAuth client)')
  })

  it('gives each kind of actor its own words when there is no name', () => {
    expect(actorLabel({ kind: 'account', accountId: 'a-1', name: null })).toBe('An account that no longer exists')
    expect(actorLabel({ kind: 'api_key', accountId: null, name: null })).toBe('An API key')
    expect(actorLabel({ kind: 'oauth_client', accountId: null, name: null })).toBe('An OAuth client')
    expect(actorLabel({ kind: 'operator', accountId: null, name: null })).toBe('Someone at the command line')
    expect(actorLabel({ kind: 'system', accountId: null, name: null })).toBe('Lumen')
    expect(actorLabel({ kind: 'robot', accountId: null, name: null })).toBe('robot')
  })
})

describe('isLinkSource', () => {
  it('is true for http and https addresses only', () => {
    expect(isLinkSource('https://example.com/a')).toBe(true)
    expect(isLinkSource('http://example.com/a')).toBe(true)
    expect(isLinkSource('javascript:alert(1)')).toBe(false)
    expect(isLinkSource('docs/plans/plan.md')).toBe(false)
    expect(isLinkSource('LIT-21')).toBe(false)
  })
})
