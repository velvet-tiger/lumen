/**
 * The words of a typeahead query, for `to_tsquery`. Pure.
 *
 * `to_tsquery` reads its own syntax (`&`, `|`, `!`, `<->`, `:*`, brackets and
 * quotes), so text a person typed is never given to it as written. Each word
 * here holds only letters, marks and digits, so it can carry no operator, and the
 * index joins them with operators of its own. The text is never spliced
 * into SQL: the joined string goes as a parameter.
 */

export interface PrefixQuery {
  /** Every word but the last, each to match whole in a title: `acme:A & cloud:A`. Empty when there is one word. */
  readonly complete: string
  /** The last word, to match as the start of a word in a title: `vend:*A`. */
  readonly prefix: string
}

/**
 * A run of letters, combining marks and digits. Marks keep a word whole, as
 * Postgres's parser does: the vowel signs of Devanagari or Thai are marks.
 * Anything else, such as punctuation or a tsquery operator, separates words.
 */
const WORD = /[\p{L}\p{M}\p{N}]+/gu

/** At most this many words count: a title search needs no more. */
export const PREFIX_QUERY_WORDS_MAX = 10

/**
 * The query for `text`, or null when it holds no word. Words are lower-cased
 * and joined for `to_tsquery`, restricted to the title's weight (A). Pure.
 */
export function prefixQuery(text: string): PrefixQuery | null {
  const words = (text.normalize('NFC').toLowerCase().match(WORD) ?? []).slice(0, PREFIX_QUERY_WORDS_MAX)
  const last = words.at(-1)

  if (last === undefined) {
    return null
  }

  return {
    complete: words
      .slice(0, -1)
      .map((word) => `${word}:A`)
      .join(' & '),
    prefix: `${last}:*A`,
  }
}
