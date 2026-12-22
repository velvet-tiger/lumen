import { describe, expect, it } from 'vitest'

import { formatBytes, imageMarkdown, insertText, isAttachmentImageSource, isPastableImage } from './attachmentMarkdown.ts'

const shown = { workspaceSlug: 'alpha', recordId: 'w-1' }

describe('which images the body loads (VEL-530)', () => {
  it('loads an attachment of the record shown, at its download path', () => {
    const record = { workspaceSlug: 'two-words', recordId: '3f1c9a52-6b0e-4d7a-9c39-1f2e8d4b6a70' }

    expect(isAttachmentImageSource('/v1/workspaces/two-words/records/3f1c9a52-6b0e-4d7a-9c39-1f2e8d4b6a70/attachments/0b7e2c6d-58a1-4f93-b2d4-7c1e9a3f5d68', record)).toBe(true)
    expect(isAttachmentImageSource('/v1/workspaces/alpha/records/w-1/attachments/a_1', shown)).toBe(true)
  })

  it('leaves an attachment of another record or workspace as text', () => {
    expect(isAttachmentImageSource('/v1/workspaces/alpha/records/w-2/attachments/a-1', shown)).toBe(false)
    expect(isAttachmentImageSource('/v1/workspaces/beta/records/w-1/attachments/a-1', shown)).toBe(false)
    expect(isAttachmentImageSource('/v1/workspaces/alpha/records/w-10/attachments/a-1', shown)).toBe(false)
  })

  it('leaves every other address as text', () => {
    for (const source of [
      'https://example.com/logo.png',
      '//example.com/v1/workspaces/alpha/records/w-1/attachments/a-1',
      'https://lumen.example/v1/workspaces/alpha/records/w-1/attachments/a-1',
      '/v1/workspaces/alpha/records/w-1/attachments',
      '/v1/workspaces/alpha/records/w-1/attachments/a-1?x=1',
      '/v1/workspaces/alpha/records/w-1/attachments/a-1#top',
      '/v1/workspaces/alpha/records/../attachments/a-1',
      '/v1/workspaces/alpha/records/w-1/attachments/a%2F1',
      '/v1/workspaces/Alpha/records/w-1/attachments/a-1',
      '/v1/workspaces/alpha/records/w-1/attachments/a-1/',
      '/v1/workspaces/alpha/records/w-1/links/a-1',
      'data:image/png;base64,AAAA',
    ]) {
      expect(isAttachmentImageSource(source, shown), source).toBe(false)
    }
  })
})

describe('pasting images (VEL-530)', () => {
  it('takes PNG, JPEG, GIF and WebP, and never SVG', () => {
    expect(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'IMAGE/PNG'].map((type) => isPastableImage({ type }))).toEqual([true, true, true, true, true])
    expect(['image/svg+xml', 'application/pdf', 'text/plain', ''].map((type) => isPastableImage({ type }))).toEqual([false, false, false, false])
  })

  it('makes markdown that a file name cannot break out of', () => {
    expect(imageMarkdown('diagram.png', '/v1/x')).toBe('![diagram.png](/v1/x)')
    expect(imageMarkdown('a] (evil)[b\\.png', '/v1/x')).toBe('![a\\] (evil)\\[b\\\\.png](/v1/x)')
    expect(imageMarkdown('two\nlines.png', '/v1/x')).toBe('![two lines.png](/v1/x)')
    expect(imageMarkdown('  ', '/v1/x')).toBe('![image](/v1/x)')
    expect(imageMarkdown('x'.repeat(300), '/v1/x')).toBe(`![${'x'.repeat(100)}](/v1/x)`)
  })

  it('puts text in place of the selection, and the cursor after it', () => {
    expect(insertText('Hello world', 6, 11, 'there')).toEqual({ text: 'Hello there', cursor: 11 })
    expect(insertText('Hello', 5, 5, '!')).toEqual({ text: 'Hello!', cursor: 6 })
    // A selection past the end, after the body shrank, goes at the end.
    expect(insertText('Hi', 10, 12, '!')).toEqual({ text: 'Hi!', cursor: 3 })
  })
})

describe('file sizes (VEL-530)', () => {
  it('reads in bytes, KiB, MiB and GiB, counted in 1,024s', () => {
    expect(formatBytes(1)).toBe('1 byte')
    expect(formatBytes(17)).toBe('17 bytes')
    expect(formatBytes(1536)).toBe('1.5 KiB')
    expect(formatBytes(26_214_400)).toBe('25 MiB')
    expect(formatBytes(1_073_741_824)).toBe('1 GiB')
  })
})
