/**
 * A passage of a record's body with the matched words marked, as plain text
 * in segments. Never HTML: the UI wraps a match in `<mark>`, and the MCP tool
 * in `**`. Pure.
 *
 * Postgres's `ts_headline` marks a match with StartSel and StopSel. Lumen
 * sets them to two control characters that a stored body cannot hold
 * (`records/textRules.ts` refuses control characters other than line feed
 * and tab), so a marker in the answer always came from `ts_headline`.
 */

export interface SnippetSegment {
  readonly text: string
  /** True for words that matched the query. */
  readonly match: boolean
}

/** Start of a match in `ts_headline`'s answer. */
export const SNIPPET_START = '\u0001'

/** End of a match in `ts_headline`'s answer. */
export const SNIPPET_STOP = '\u0002'

const WHITESPACE_RUN = /\s+/gu

/**
 * Splits `ts_headline`'s answer into segments. Runs of whitespace, line breaks
 * included, become one space, and the ends are trimmed. Neighbouring segments
 * of the same kind join. A stray marker is dropped rather than shown. Pure.
 */
export function snippetSegments(marked: string): readonly SnippetSegment[] {
  const segments: SnippetSegment[] = []
  let match = false
  let text = ''

  const flush = (): void => {
    if (text !== '') {
      push(segments, { text, match })
      text = ''
    }
  }

  for (const character of marked.replace(WHITESPACE_RUN, ' ')) {
    if (character === SNIPPET_START || character === SNIPPET_STOP) {
      flush()
      match = character === SNIPPET_START
    } else {
      text += character
    }
  }

  flush()
  return trimEnds(segments)
}

function push(segments: SnippetSegment[], segment: SnippetSegment): void {
  const last = segments.at(-1)

  if (last !== undefined && last.match === segment.match) {
    segments[segments.length - 1] = { text: last.text + segment.text, match: last.match }
  } else {
    segments.push(segment)
  }
}

function trimEnds(segments: readonly SnippetSegment[]): readonly SnippetSegment[] {
  const trimmed = segments.map((segment, index) => {
    const start = index === 0 ? segment.text.trimStart() : segment.text
    const text = index === segments.length - 1 ? start.trimEnd() : start

    return { text, match: segment.match }
  })

  return trimmed.filter((segment) => segment.text !== '')
}

/** The snippet as plain text, each match wrapped in `**`, for an agent. Pure. */
export function snippetText(segments: readonly SnippetSegment[]): string {
  return segments.map((segment) => (segment.match ? `**${segment.text}**` : segment.text)).join('')
}
