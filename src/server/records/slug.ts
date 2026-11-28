import { z } from 'zod'

import { RECORD_SLUG_PATTERN } from '../db/schema/records.ts'

/** A record slug, as the database allows it (`record_slug_check`), up to 100 characters like a workspace slug. */
export const recordSlugSchema = z.string().max(100).regex(new RegExp(RECORD_SLUG_PATTERN, 'u'))

/**
 * The slug a title gives: lower-case, accents dropped, every run of other
 * characters a single hyphen, at most 100 characters. Null when nothing is
 * left, such as a title in a script with no Latin letters. Pure.
 */
export function slugFromTitle(title: string): string | null {
  const slug = title
    .normalize('NFKD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, '-')
    .slice(0, 100)
    .replace(/^-+|-+$/gu, '')

  return slug.length === 0 ? null : slug
}
