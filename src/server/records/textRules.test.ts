import { describe, expect, it } from 'vitest'

import { findTextProblem, INPUT_MAX_DEPTH, storableDateSchema } from './textRules.ts'

function nestedTo(depth: number): unknown {
  let value: unknown = 'end'

  for (let level = 0; level < depth; level += 1) {
    value = [value]
  }

  return value
}

describe('text Postgres would refuse', () => {
  it('finds a NUL in a string or a key, naming the first one in order', () => {
    expect(findTextProblem({ title: 'ok', fields: { list: ['a', 'b\u0000'], other: 'c\u0000' } })).toEqual({
      path: 'fields.list.1',
      message: 'Text may not contain the NUL character (U+0000)',
    })
    expect(findTextProblem({ fields: { 'k\u0000': 1 } })?.path).toBe('fields.k\u0000')
    expect(findTextProblem({ title: 'fine', count: 3, none: null, flags: [true] })).toBeNull()
  })

  it('refuses nesting past the limit without overflowing the stack, however deep', () => {
    expect(findTextProblem(nestedTo(INPUT_MAX_DEPTH))).toBeNull()
    expect(findTextProblem(nestedTo(INPUT_MAX_DEPTH + 1))?.message).toBe(`Nested more than ${INPUT_MAX_DEPTH} levels deep`)
    expect(findTextProblem(nestedTo(200_000))?.message).toBe(`Nested more than ${INPUT_MAX_DEPTH} levels deep`)
  })

  it('refuses year 0000 as a date', () => {
    expect(storableDateSchema.safeParse('0000-01-01').success).toBe(false)
    expect(storableDateSchema.safeParse('0001-01-01').success).toBe(true)
  })
})
