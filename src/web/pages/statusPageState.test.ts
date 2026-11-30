import { describe, expect, it } from 'vitest'

import type { Workspace } from '../session/session.ts'
import { carriedFromState, railWorkspaceFor, returnPathFrom, workspaceSlugFromPath } from './statusPageState.ts'

const alpha: Workspace = { id: 'ws-1', slug: 'alpha', name: 'Alpha', role: 'owner' }
const beta: Workspace = { id: 'ws-2', slug: 'beta', name: 'Beta', role: 'viewer' }

describe('workspaceSlugFromPath', () => {
  it.each([
    ['the workspace root', '/w/alpha', 'alpha'],
    ['a section', '/w/alpha/handbook', 'alpha'],
    ['a record and its edit screen', '/w/alpha/systems/rec-1/edit', 'alpha'],
    ['a query string', '/w/alpha/people?view=list', 'alpha'],
    ['a fragment', '/w/alpha#top', 'alpha'],
    ['a percent-encoded slug', '/w/%61lpha/handbook', 'alpha'],
  ])('reads the slug from %s', (_case, path, slug) => {
    expect(workspaceSlugFromPath(path)).toBe(slug)
  })

  it.each([
    ['the root', '/'],
    ['an account page', '/audit'],
    ['the workspace prefix with no slug', '/w'],
    ['a trailing slash with no slug', '/w/'],
    ['an empty slug', '/w//handbook'],
    ['a relative path', 'w/alpha/handbook'],
    ['a protocol-relative path', '//w/alpha/handbook'],
    ['an empty string', ''],
    ['an invalid percent-escape', '/w/%E0%A4%A/handbook'],
  ])('rejects %s', (_case, path) => {
    expect(workspaceSlugFromPath(path)).toBeUndefined()
  })
})

describe('railWorkspaceFor', () => {
  it('shows the workspace the page was reached from', () => {
    expect(railWorkspaceFor([alpha, beta], '/w/beta/people')).toBe(beta)
  })

  it('falls back to the first workspace when there is no usable from', () => {
    expect(railWorkspaceFor([alpha, beta], '/')).toBe(alpha)
    expect(railWorkspaceFor([alpha, beta], '/w//people')).toBe(alpha)
  })

  it('falls back to the first workspace when the from names one the person is not in', () => {
    expect(railWorkspaceFor([alpha, beta], '/w/gamma/handbook')).toBe(alpha)
  })

  it('has no workspace to show for a person with none', () => {
    expect(railWorkspaceFor([], '/w/beta/people')).toBeUndefined()
  })
})

describe('carriedFromState', () => {
  it('records the current path inside a workspace', () => {
    expect(carriedFromState('/w/beta/people', null)).toEqual({ from: '/w/beta/people' })
  })

  it('passes on the from an account page was reached with', () => {
    expect(carriedFromState('/audit', { from: '/w/beta/people' })).toEqual({ from: '/w/beta/people' })
  })

  it('passes nothing on when there is no usable from', () => {
    expect(carriedFromState('/audit', null)).toBeUndefined()
    expect(carriedFromState('/audit', { from: '/status' })).toBeUndefined()
  })
})

describe('the from path', () => {
  it.each([
    ['a parent segment after the slug', '/w/../admin'],
    ['a parent segment inside the path', '/w/alpha/../admin'],
    ['a current-directory segment', '/w/alpha/./handbook'],
    ['an encoded parent segment', '/w/%2e%2e/admin'],
    ['a mixed-case encoded parent segment', '/w/alpha/%2E%2e/admin'],
    ['a half-encoded parent segment', '/w/alpha/.%2e/admin'],
    ['a backslash, which a browser reads as a slash', '/w/alpha\\..\\admin'],
  ])('refuses %s, so it never reaches the rail or the return link', (_case, from) => {
    expect(carriedFromState('/audit', { from })).toBeUndefined()
    expect(returnPathFrom({ from })).toBe('/')
  })

  it.each([
    ['a tab that would hide a dot segment', '/w/.\t./admin'],
    ['a line feed inside a segment', '/w/alpha/hand\nbook'],
    ['a carriage return at the end', '/w/alpha/handbook\r'],
    ['a NUL character', '/w/alpha\u0000/handbook'],
    ['a delete character', '/w/alpha\u007f/handbook'],
  ])('refuses %s', (_case, from) => {
    expect(carriedFromState('/audit', { from })).toBeUndefined()
    expect(returnPathFrom({ from })).toBe('/')
  })

  it('accepts a segment that only starts with dots', () => {
    expect(returnPathFrom({ from: '/w/alpha/..handbook' })).toBe('/w/alpha/..handbook')
  })
})
