import { describe, expect, it } from 'vitest'

import { PROJECT_DOCUMENTATION_LINKS_MAX, PROJECT_SUMMARY_MAX_CHARACTERS } from './projectType.ts'
import { findTextProblem, hasHiddenMultilineCharacter, hasInvisibleCharacter, normaliseName, INPUT_MAX_DEPTH, INPUT_MAX_VALUES, INVISIBLE_CHARACTER_MESSAGE, storableDateSchema, visibleNameSchema } from './textRules.ts'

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

  it('finds half of a surrogate pair, and lets a whole one through', () => {
    const message = 'Text may not contain half of a surrogate pair (U+D800 to U+DFFF)'

    expect(findTextProblem({ sources: ['ok', 'high \ud83d'] })).toEqual({ path: 'sources.1', message })
    expect(findTextProblem({ title: '\udc00 low' })).toEqual({ path: 'title', message })
    expect(findTextProblem({ fields: { '\ud800': 1 } })?.message).toBe(message)
    expect(findTextProblem({ title: 'A whole pair \u{1f4c5}' })).toBeNull()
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

describe('visible names', () => {
  const name = visibleNameSchema(10)

  it('refuses zero-width, text-direction and control characters, which Zod’s trim leaves in', () => {
    for (const hidden of ['H\u200BQ', '\u200BHQ', 'HQ\u202E', 'H\u2060Q', 'H\tQ', 'HQ\u00AD', '\uFEFFHQ\u200D', 'H\u034FQ', 'H\u3164Q', 'HQ\uFE0F', 'H\u2028Q', 'Signs\u2800and', 'HQ\uE000']) {
      expect(hasInvisibleCharacter(hidden), JSON.stringify(hidden)).toBe(true)
      expect(name.safeParse(hidden).error?.issues.map((issue) => issue.message), JSON.stringify(hidden)).toContain(INVISIBLE_CHARACTER_MESSAGE)
    }
  })

  it('normalises to NFC and trims, so one look gives one name', () => {
    // "é" written as "e" and a combining accent becomes the single character.
    expect(name.parse('  Caf\u0065\u0301 ')).toBe('Caf\u00E9')
    expect(hasInvisibleCharacter('Catering operations')).toBe(false)
  })

  it('makes every space a plain space and collapses runs, so spacing cannot make a second name', () => {
    expect(name.parse('Signs\u00A0and')).toBe('Signs and')
    expect(name.parse('Signs  and')).toBe('Signs and')
    expect(name.parse('\u3000Signs \u2003\u00A0 and\u202F')).toBe('Signs and')
    expect(normaliseName('Signs\u00A0and')).toBe(normaliseName('Signs and'))
  })

  it('refuses a blank or overlong name', () => {
    expect(name.safeParse('   ').success).toBe(false)
    expect(name.safeParse('x'.repeat(11)).success).toBe(false)
  })
})

describe('multiline text', () => {
  it('keeps line feeds and tabs, and refuses every other hidden character', () => {
    const kept = 'Line one\nLine two\n\tIndented'

    expect(hasHiddenMultilineCharacter(kept)).toBe(false)

    for (const hidden of ['Line\rtwo', 'a‮b', 'a​b', 'a b', 'a\u0007b', 'a⠀b', 'ab']) {
      expect(hasHiddenMultilineCharacter(hidden), JSON.stringify(hidden)).toBe(true)
    }
  })

  it('refuses a hidden character in a single-line field, though a line feed is refused there too', () => {
    expect(hasInvisibleCharacter('a\nb')).toBe(true)
    expect(hasInvisibleCharacter('a‮b')).toBe(true)
  })
})
