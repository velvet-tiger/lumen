import { describe, expect, it } from 'vitest'

import { bodyLineDiff, BODY_DIFF_MAX_EDIT_LENGTH } from './bodyDiff.ts'

describe('bodyLineDiff', () => {
  it('diffs a small change line by line', () => {
    expect(bodyLineDiff('one\ntwo\n', 'one\n2\n')?.map((part) => [part.added, part.removed, part.value])).toEqual([
      [false, false, 'one\n'],
      [false, true, 'two\n'],
      [true, false, '2\n'],
    ])
  })

  it('gives up on two bodies that differ in more lines than it allows', () => {
    const lines = (prefix: string) => Array.from({ length: BODY_DIFF_MAX_EDIT_LENGTH }, (_, index) => `${prefix} ${index}`).join('\n')

    expect(bodyLineDiff(lines('old'), lines('new'))).toBeNull()
  })
})
