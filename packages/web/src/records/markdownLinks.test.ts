import { describe, expect, it } from 'vitest'

import { isInternalHref } from './markdownLinks.ts'

describe('which markdown links stay in Lumen', () => {
  it('keeps paths from the root, fragments and queries inside', () => {
    expect(['/w/alpha/projects', '#section', '?sort=title'].map(isInternalHref)).toEqual([true, true, true])
  })

  it('treats every other address as another site, including // and /\\ paths', () => {
    expect(['//evil.example', '/\\evil.example', '\\\\evil.example', 'https://example.com', 'mailto:a@example.com', 'relative/page'].map(isInternalHref)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ])
  })
})
