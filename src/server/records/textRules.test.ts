import { describe, expect, it } from 'vitest'

import { PROJECT_DOCUMENTATION_LINKS_MAX, PROJECT_SUMMARY_MAX_CHARACTERS } from './projectType.ts'
import { findTextProblem, INPUT_MAX_DEPTH, INPUT_MAX_VALUES, storableDateSchema } from './textRules.ts'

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

  it('refuses a huge flat input at the value cap, quickly, without walking it all', () => {
    const flat = { fields: { list: new Array<number>(4_000_000).fill(0) } }
    const started = performance.now()

    expect(findTextProblem(flat)).toEqual({ path: `fields.list.${INPUT_MAX_VALUES - 3}`, message: `More than ${INPUT_MAX_VALUES} values in one request` })
    expect(performance.now() - started).toBeLessThan(1_000)
    expect(findTextProblem(new Array<number>(INPUT_MAX_VALUES - 1).fill(0))).toBeNull()
  })

  it('leaves a Project write at every limit far under the caps', () => {
    const project = {
      type: 'project',
      title: 'Lumen',
      status: 'active',
      ownerId: 'person-1',
      body: 'x'.repeat(10_000),
      fields: {
        summary: 's'.repeat(PROJECT_SUMMARY_MAX_CHARACTERS),
        documentationLinks: Array.from({ length: PROJECT_DOCUMENTATION_LINKS_MAX }, (_, index) => ({ label: `L${index}`, url: 'https://example.com' })),
      },
    }

    expect(findTextProblem(project)).toBeNull()
  })

  it('refuses year 0000 as a date', () => {
    expect(storableDateSchema.safeParse('0000-01-01').success).toBe(false)
    expect(storableDateSchema.safeParse('0001-01-01').success).toBe(true)
  })
})
