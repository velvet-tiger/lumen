import { describe, expect, it } from 'vitest'

// The UI's copy, imported here so the two cannot drift apart. The file loads
// in Node: it reads zod and the UI's request helper, which touches `fetch`
// only when called.
import { RECORD_SORTS as UI_RECORD_SORTS } from '../../web/records/recordApi.ts'
import { RECORD_SORTS } from '../db/recordReads.ts'

describe('record sorts in the UI', () => {
  it('are exactly the sorts the list route accepts, in the same order', () => {
    expect(UI_RECORD_SORTS).toEqual(RECORD_SORTS)
  })
})
