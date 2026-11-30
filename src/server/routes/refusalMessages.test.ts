import { describe, expect, it } from 'vitest'

// The UI's messages, imported here so the two cannot drift apart. The file is
// pure TypeScript with no browser imports, so it loads in Node.
import { KNOWN_REFUSAL_CODES } from '../../web/api/refusalMessages.ts'
import {
  handbookRefusalMessage,
  KNOWN_HANDBOOK_REFUSAL_CODES,
  KNOWN_LINK_REFUSAL_CODES,
  KNOWN_RECORD_REFUSAL_CODES,
  KNOWN_TAG_REFUSAL_CODES,
  linkRefusalMessage,
} from '../../web/records/recordMessages.ts'
import { ADMIN_REFUSAL_STATUSES } from './admin.ts'
import { HANDBOOK_REFUSAL_STATUSES, HANDBOOK_ROUTE_ERRORS } from './handbook.ts'
import { LINK_REFUSAL_STATUSES, LINK_ROUTE_ERRORS } from './links.ts'
import { RECORD_REFUSAL_STATUSES, RECORD_ROUTE_ERRORS } from './records.ts'
import { TAG_REFUSAL_STATUSES, TAG_ROUTE_ERRORS } from './tags.ts'
import { WORKSPACE_REFUSAL_STATUSES } from './workspaces.ts'

describe('refusal messages in the UI', () => {
  it('cover every refusal the workspace and admin routes answer with', () => {
    const codes = [
      ...Object.keys(WORKSPACE_REFUSAL_STATUSES),
      ...Object.keys(ADMIN_REFUSAL_STATUSES),
      'invalid_request',
      'forbidden_origin',
      'unauthenticated',
    ]

    expect(KNOWN_REFUSAL_CODES).toEqual(expect.arrayContaining(codes))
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

  it('cover every refusal the tag routes answer with, each in its own words', () => {
    // A tag's `not_found` or `forbidden` means something other than a record's, so none falls back.
    expect(KNOWN_TAG_REFUSAL_CODES).toEqual(expect.arrayContaining([...Object.keys(TAG_REFUSAL_STATUSES), ...TAG_ROUTE_ERRORS]))
  })

  it('cover every refusal the handbook routes answer with, in their own words', () => {
    const codes = [...Object.keys(HANDBOOK_REFUSAL_STATUSES), ...HANDBOOK_ROUTE_ERRORS]

    expect([...KNOWN_HANDBOOK_REFUSAL_CODES, ...KNOWN_RECORD_REFUSAL_CODES]).toEqual(expect.arrayContaining(codes))
    expect(codes.filter((code) => handbookRefusalMessage(code).includes('(Code:'))).toEqual([])
  })
})
