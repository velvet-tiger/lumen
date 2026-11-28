import { describe, expect, it } from 'vitest'

// The UI's messages, imported here so the two cannot drift apart. The file is
// pure TypeScript with no browser imports, so it loads in Node.
import { KNOWN_REFUSAL_CODES } from '../../web/api/refusalMessages.ts'
import { KNOWN_RECORD_REFUSAL_CODES } from '../../web/records/recordMessages.ts'
import { ADMIN_REFUSAL_STATUSES } from './admin.ts'
import { RECORD_REFUSAL_STATUSES, RECORD_ROUTE_ERRORS } from './records.ts'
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
})
