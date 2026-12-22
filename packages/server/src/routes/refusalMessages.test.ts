import { describe, expect, it } from 'vitest'

// The UI's messages, imported here so the two cannot drift apart. The file is
// pure TypeScript with no browser imports, so it loads in Node.
import { COVERAGE_STATES as WEB_COVERAGE_STATES } from '../../../web/src/api/coverageApi.ts'
import { KNOWN_REFUSAL_CODES, refusalMessage } from '../../../web/src/api/refusalMessages.ts'
import { coverageRefusalMessage, KNOWN_COVERAGE_REFUSAL_CODES } from '../../../web/src/compliance/coverageLabels.ts'
import {
  attachmentRefusalMessage,
  handbookRefusalMessage,
  KNOWN_ATTACHMENT_REFUSAL_CODES,
  KNOWN_HANDBOOK_REFUSAL_CODES,
  externalRefRefusalMessage,
  KNOWN_EXTERNAL_REF_REFUSAL_CODES,
  KNOWN_LINK_REFUSAL_CODES,
  KNOWN_RECORD_REFUSAL_CODES,
  KNOWN_TAG_REFUSAL_CODES,
  linkRefusalMessage,
} from '../../../web/src/records/recordMessages.ts'
import { KNOWN_SEARCH_REFUSAL_CODES, searchRefusalMessage } from '../../../web/src/search/searchMessages.ts'
import { ADMIN_REFUSAL_STATUSES } from './admin.ts'
import { ATTACHMENT_REFUSAL_STATUSES, ATTACHMENT_ROUTE_ERRORS } from './attachments.ts'
import { COVERAGE_STATES } from '../compliance/coverage.ts'
import { CONTRACTING_ENTITY_REFUSAL_STATUSES } from './contractingEntities.ts'
import { COVERAGE_REFUSAL_STATUSES, COVERAGE_ROUTE_ERRORS } from './coverage.ts'
import { EXTERNAL_REF_REFUSAL_STATUSES, EXTERNAL_REF_ROUTE_ERRORS } from './externalRefs.ts'
import { HANDBOOK_REFUSAL_STATUSES, HANDBOOK_ROUTE_ERRORS } from './handbook.ts'
import { LINK_ROUTE_ERRORS } from './links.ts'
import { RECORD_ROUTE_ERRORS } from './records.ts'
import { LINK_REFUSAL_STATUSES, RECORD_REFUSAL_STATUSES, SEARCH_REFUSAL_STATUSES } from './refusalStatuses.ts'
import { SEARCH_ROUTE_ERRORS } from './search.ts'
import { TAG_REFUSAL_STATUSES, TAG_ROUTE_ERRORS } from './tags.ts'
import { WORKSPACE_REFUSAL_STATUSES } from './workspaces.ts'

describe('refusal messages in the UI', () => {
  it('cover every refusal the workspace, admin and contracting entity routes answer with', () => {
    const codes = [
      ...Object.keys(WORKSPACE_REFUSAL_STATUSES),
      ...Object.keys(ADMIN_REFUSAL_STATUSES),
      ...Object.keys(CONTRACTING_ENTITY_REFUSAL_STATUSES),
      'invalid_request',
      'forbidden_origin',
      'unauthenticated',
      'rate_limited',
    ]

    expect(KNOWN_REFUSAL_CODES).toEqual(expect.arrayContaining(codes))
  })

  it('tell a person over their rate limit to wait, on every screen', () => {
    const message = 'Too many requests. Wait a minute and try again.'

    expect(refusalMessage('rate_limited')).toBe(message)
    // The record, tag, link and handbook screens fall back to the shared messages.
    expect(handbookRefusalMessage('rate_limited')).toBe(message)
    expect(linkRefusalMessage('rate_limited')).toBe(message)
  })

  it('cover every refusal the record routes answer with', () => {
    expect(KNOWN_RECORD_REFUSAL_CODES).toEqual(expect.arrayContaining([...Object.keys(RECORD_REFUSAL_STATUSES), ...RECORD_ROUTE_ERRORS]))
  })

  it('cover every refusal the link routes answer with, in their own words', () => {
    const codes = [...Object.keys(LINK_REFUSAL_STATUSES), ...LINK_ROUTE_ERRORS]

    expect([...KNOWN_LINK_REFUSAL_CODES, ...KNOWN_RECORD_REFUSAL_CODES]).toEqual(expect.arrayContaining(codes))
    // Each link refusal has a message of its own or a record one: never the bare code fallback.
    expect(codes.filter((code) => linkRefusalMessage(code).includes('(Code:'))).toEqual([])
  })

  it('cover every refusal the external reference routes answer with, in their own words (VEL-557)', () => {
    const codes = [...Object.keys(EXTERNAL_REF_REFUSAL_STATUSES), ...EXTERNAL_REF_ROUTE_ERRORS]

    expect([...KNOWN_EXTERNAL_REF_REFUSAL_CODES, ...KNOWN_RECORD_REFUSAL_CODES]).toEqual(expect.arrayContaining(codes))
    expect(codes.filter((code) => externalRefRefusalMessage(code).includes('(Code:'))).toEqual([])
  })

  it('cover every refusal the tag routes answer with, each in its own words', () => {
    // A tag's `not_found` or `forbidden` means something other than a record's, so none falls back.
    expect(KNOWN_TAG_REFUSAL_CODES).toEqual(expect.arrayContaining([...Object.keys(TAG_REFUSAL_STATUSES), ...TAG_ROUTE_ERRORS]))
  })

  it('cover every refusal the handbook routes answer with, in their own words', () => {
    const codes = [...Object.keys(HANDBOOK_REFUSAL_STATUSES), ...HANDBOOK_ROUTE_ERRORS]

    expect([...KNOWN_HANDBOOK_REFUSAL_CODES, ...KNOWN_RECORD_REFUSAL_CODES]).toEqual(expect.arrayContaining(codes))
    expect(codes.filter((code) => handbookRefusalMessage(code).includes('(Code:'))).toEqual([])
  })

  it('cover every refusal the attachment routes answer with, each in its own words (VEL-530)', () => {
    expect(KNOWN_ATTACHMENT_REFUSAL_CODES).toEqual(expect.arrayContaining([...Object.keys(ATTACHMENT_REFUSAL_STATUSES), ...ATTACHMENT_ROUTE_ERRORS]))
    expect(attachmentRefusalMessage('too_large', '25 MiB')).toBe('That file is larger than Lumen accepts. Attach a file of at most 25 MiB.')
    expect(attachmentRefusalMessage('rate_limited', null)).toBe(refusalMessage('rate_limited'))
  })

  it('cover every refusal the search routes answer with, each in its own words', () => {
    // A search's `not_found` is a workspace, and `invalid_cursor` a search, not a record list.
    expect(KNOWN_SEARCH_REFUSAL_CODES).toEqual(expect.arrayContaining([...Object.keys(SEARCH_REFUSAL_STATUSES), ...SEARCH_ROUTE_ERRORS]))
    expect(searchRefusalMessage('rate_limited')).toBe(refusalMessage('rate_limited'))
  })

  it('cover every refusal the coverage route answers with, each in its own words, and every state it reports (VEL-567)', () => {
    expect(KNOWN_COVERAGE_REFUSAL_CODES).toEqual(expect.arrayContaining([...Object.keys(COVERAGE_REFUSAL_STATUSES), ...COVERAGE_ROUTE_ERRORS]))
    expect(coverageRefusalMessage('rate_limited')).toBe(refusalMessage('rate_limited'))
    // The UI reads each state by name, so the two lists must match, in order.
    expect(WEB_COVERAGE_STATES).toEqual(COVERAGE_STATES)
  })
})
