import { describe, expect, it } from 'vitest'

import { SNIPPET_START, SNIPPET_STOP, snippetSegments, snippetText } from './snippet.ts'

const S = SNIPPET_START
const E = SNIPPET_STOP

describe('snippetSegments', () => {
  it('splits a marked passage into plain and matched segments', () => {
    expect(snippetSegments(`the quick ${S}fox${E} jumps over ${S}dogs${E}`)).toEqual([
      { text: 'the quick ', match: false },
      { text: 'fox', match: true },
      { text: ' jumps over ', match: false },
      { text: 'dogs', match: true },
    ])
  })

  it('collapses whitespace and line breaks, trims the ends and joins neighbours of one kind', () => {
    expect(snippetSegments(`\n  # Heading\n\n${S}one${E}${S}two${E}  tail \n`)).toEqual([
      { text: '# Heading ', match: false },
      { text: 'onetwo', match: true },
      { text: ' tail', match: false },
    ])
  })

  it('gives nothing for an empty passage, and drops a stray marker', () => {
    expect(snippetSegments('')).toEqual([])
    expect(snippetSegments(`  ${E}plain${S}`)).toEqual([{ text: 'plain', match: false }])
  })

  it('keeps markup as plain text', () => {
    expect(snippetSegments(`<b>${S}x${E}</b>`)).toEqual([
      { text: '<b>', match: false },
      { text: 'x', match: true },
      { text: '</b>', match: false },
    ])
  })
})

describe('snippetText', () => {
  it('wraps each match in **', () => {
    expect(snippetText(snippetSegments(`a ${S}b${E} c`))).toBe('a **b** c')
  })
})
