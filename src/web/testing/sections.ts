import { vi } from 'vitest'
import type { Mock } from 'vitest'

import type { SectionsSource, ServedSections } from '../api/sectionsApi.ts'

/**
 * Rails for UI tests, served through a fake sections source the way
 * `/v1/sections` serves them.
 */

/**
 * The rail most screen tests use. Its slugs match the screens those tests
 * walk through. People open in `people-home`, a workspace no test session
 * holds unless it says so.
 */
export const testRail: ServedSections = {
  sections: [
    { slug: 'handbook', label: 'Handbook', icon: 'book-open', shows: { kind: 'records', recordType: 'page', homeWorkspace: null } },
    { slug: 'vendors', label: 'Vendors', icon: 'boxes', shows: { kind: 'records', recordType: 'vendor', homeWorkspace: null } },
    { slug: 'projects', label: 'Projects', icon: 'folder-kanban', shows: { kind: 'records', recordType: 'project', homeWorkspace: null } },
    { slug: 'systems', label: 'Systems', icon: 'server', shows: { kind: 'records', recordType: 'system', homeWorkspace: null } },
    { slug: 'people', label: 'People', icon: 'users', shows: { kind: 'records', recordType: 'person', homeWorkspace: 'people-home' } },
    { slug: 'search', label: 'Search', icon: 'search', shows: { kind: 'search' } },
    { slug: 'settings', label: 'Settings', icon: 'settings', shows: { kind: 'settings' } },
  ],
  landingSection: 'handbook',
}

/** A sections source for tests, with a spy on its one method. */
export type FakeSectionsSource = SectionsSource & {
  readonly getSections: Mock<SectionsSource['getSections']>
}

/** Makes a fake source that answers with `rail`, or fails with `failure`. */
export function fakeSectionsSource(outcome: { readonly rail: ServedSections } | { readonly failure: Error }): FakeSectionsSource {
  return {
    getSections: vi.fn<SectionsSource['getSections']>(() => ('rail' in outcome ? Promise.resolve(outcome.rail) : Promise.reject(outcome.failure))),
  }
}
