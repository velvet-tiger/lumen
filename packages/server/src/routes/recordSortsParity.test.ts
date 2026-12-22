import { describe, expect, it } from 'vitest'

// The UI's copy, imported here so the two cannot drift apart. The file loads
// in Node: it reads zod and the UI's request helper, which touches `fetch`
// only when called.
import { fieldSortKey as uiFieldSortKey, isRecordSort as uiIsRecordSort, RECORD_SORTS as UI_RECORD_SORTS } from '../../../web/src/records/recordApi.ts'
import { RECORD_SORTS } from '../db/recordReads.ts'
import { fieldSortKey, isRecordSort } from '../records/recordSorts.ts'

describe('record sorts in the UI', () => {
  it('are exactly the built-in sorts the list route accepts, in the same order', () => {
    expect(UI_RECORD_SORTS).toEqual(RECORD_SORTS)
  })

  it('read a field sort the same way the server does', () => {
    for (const sort of ['updated', 'field:renewalDate', 'field:', 'field:a b', 'field:__proto__', 'field:9lives', 'newest', `field:${'a'.repeat(101)}`]) {
      expect(uiFieldSortKey(sort), sort).toBe(fieldSortKey(sort))
      expect(uiIsRecordSort(sort), sort).toBe(isRecordSort(sort))
    }
  })
})
