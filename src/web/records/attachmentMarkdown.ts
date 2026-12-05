/**
 * Pure helpers for attachments in a record's body (VEL-530, ADR-0023): which
 * image addresses the body may load, the markdown a pasted image becomes,
 * and how a file size reads.
 */

/** The record whose body is shown: only its own attachments load as images. */
export interface ShownRecord {
  readonly workspaceSlug: string
  readonly recordId: string
}

/** An attachment id as it may appear in an image path: letters, digits, `-` and `_` only, so `..`, `%2F` or a slash never match. */
const ATTACHMENT_ID = /^[A-Za-z0-9_-]{1,200}$/u

/**
 * True for an image the body may load: an attachment of the record being
 * shown, at exactly its download path, served by Lumen's own origin with the
 * record's permissions. An attachment of another record stays text, so one
 * body cannot make every reader fetch files from elsewhere. Any other
 * address would tell another site who read the record, so it stays text too.
 */
export function isAttachmentImageSource(source: string, shown: ShownRecord): boolean {
  const prefix = `/v1/workspaces/${encodeURIComponent(shown.workspaceSlug)}/records/${encodeURIComponent(shown.recordId)}/attachments/`

  return source.startsWith(prefix) && ATTACHMENT_ID.test(source.slice(prefix.length))
}

/** Image types the server serves inline, so the body can show them. The same list as `INLINE_IMAGE_TYPES` on the server. */
const PASTABLE_IMAGE_TYPES: ReadonlySet<string> = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])

/** True for a file that pasting or dropping into the body uploads and shows as an image. SVG is left out: it can carry script. */
export function isPastableImage(file: { readonly type: string }): boolean {
  return PASTABLE_IMAGE_TYPES.has(file.type.toLowerCase())
}

/** The longest alt text an inserted image gets. A longer file name is cut. */
const ALT_TEXT_MAX_CHARACTERS = 100

/**
 * The markdown for an uploaded image: `![name](path)`. The file name becomes
 * the alt text, with markdown's own characters escaped and line breaks
 * turned to spaces, so a name cannot end the image early.
 */
export function imageMarkdown(fileName: string, path: string): string {
  const flat = [...fileName.replace(/[\r\n\t]+/gu, ' ').trim()].slice(0, ALT_TEXT_MAX_CHARACTERS).join('')
  const alt = flat.replace(/[\\[\]]/gu, (character) => `\\${character}`)

  return `![${alt === '' ? 'image' : alt}](${path})`
}

/** Text with `inserted` put in place of the selection from `start` to `end`, and where the cursor goes after it. */
export function insertText(text: string, start: number, end: number, inserted: string): { readonly text: string; readonly cursor: number } {
  const from = Math.max(0, Math.min(start, text.length))
  const to = Math.max(from, Math.min(end, text.length))

  return { text: `${text.slice(0, from)}${inserted}${text.slice(to)}`, cursor: from + inserted.length }
}

const UNITS = ['KiB', 'MiB', 'GiB'] as const

/** A size for people: "17 bytes", "1.5 KiB", "25 MiB". Counted in 1,024s, as the size limit is. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) {
    return bytes === 1 ? '1 byte' : `${bytes} bytes`
  }

  let value = bytes / 1024
  let unit = 0

  while (value >= 1024 && unit < UNITS.length - 1) {
    value /= 1024
    unit += 1
  }

  const rounded = value >= 10 ? Math.round(value).toString() : (Math.round(value * 10) / 10).toString()

  return `${rounded} ${UNITS[unit]}`
}
