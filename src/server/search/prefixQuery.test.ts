import { describe, expect, it } from 'vitest'

import { PREFIX_QUERY_WORDS_MAX, prefixQuery } from './prefixQuery.ts'

describe('prefixQuery', () => {
  it('matches every word but the last whole, and the last as a prefix, in the title', () => {
    expect(prefixQuery('Acme Clo')).toEqual({ complete: 'acme:A', prefix: 'clo:*A' })
    expect(prefixQuery('vend')).toEqual({ complete: '', prefix: 'vend:*A' })
  })

  it('keeps only letters and digits, so no tsquery operator gets through', () => {
    expect(prefixQuery(`a&b | !c <-> (d):* 'e' "f" \\g`)).toEqual({ complete: 'a:A & b:A & c:A & d:A & e:A & f:A', prefix: 'g:*A' })
    expect(prefixQuery('Größe 2026 café')).toEqual({ complete: 'größe:A & 2026:A', prefix: 'café:*A' })
  })

  it('keeps a word with combining marks whole, as Postgres does', () => {
    expect(prefixQuery('हिन्दी भाषा')).toEqual({ complete: 'हिन्दी:A', prefix: 'भाषा:*A' })
    expect(prefixQuery('ภาษาไทย')).toEqual({ complete: '', prefix: 'ภาษาไทย:*A' })
  })

  it('is null when no word is left', () => {
    expect(prefixQuery('')).toBeNull()
    expect(prefixQuery(' &|!:*() ')).toBeNull()
  })

  it('reads at most the first few words', () => {
    const words = Array.from({ length: PREFIX_QUERY_WORDS_MAX + 5 }, (_, index) => `w${index}`)
    const query = prefixQuery(words.join(' '))

    expect(query?.complete.split(' & ')).toHaveLength(PREFIX_QUERY_WORDS_MAX - 1)
    expect(query?.prefix).toBe(`w${PREFIX_QUERY_WORDS_MAX - 1}:*A`)
  })
})
