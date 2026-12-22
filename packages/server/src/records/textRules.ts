import { z } from 'zod'

/**
 * Rules on text that Postgres sets, checked first so a caller gets a clear
 * refusal rather than a failed query and a 500.
 */

/** The deepest nesting of arrays and objects an input may have. Far past any type's fields. */
export const INPUT_MAX_DEPTH = 64

/**
 * The most values (strings, numbers, arrays, objects and the rest) one input
 * may hold. A Project at its limits holds a few hundred: 50 link rows of
 * three values each, plus the envelope. This only stops a body built to make
 * the walk itself expensive.
 */
export const INPUT_MAX_VALUES = 100_000

/** Why an input cannot be stored, and where. `path` is dotted, such as `fields.summary`. */
export interface TextProblem {
  readonly path: string
  readonly message: string
}

const NUL_MESSAGE = 'Text may not contain the NUL character (U+0000)'

/** Half of a surrogate pair on its own. It has no UTF-8 form, and Postgres refuses it in `jsonb`. */
const LONE_SURROGATE = /\p{Surrogate}/u

/** Why Postgres could not hold `text`, or null when it can. Pure. */
function characterProblem(text: string): string | null {
  if (text.includes('\u0000')) {
    return NUL_MESSAGE
  }

  return LONE_SURROGATE.test(text) ? 'Text may not contain half of a surrogate pair (U+D800 to U+DFFF)' : null
}

/**
 * One container being walked: the next child is at `next`. `keys` is null
 * for an array. `key` is how its parent named it, for building a path only
 * when there is a problem to report.
 */
interface Frame {
  readonly container: object
  readonly keys: readonly string[] | null
  readonly key: string | null
  next: number
}

function pathOf(frames: readonly Frame[], last: string | null): string {
  return [...frames.flatMap((frame) => (frame.key === null ? [] : [frame.key])), ...(last === null ? [] : [last])].join('.')
}

function childAt(frame: Frame): { readonly key: string; readonly value: unknown } | null {
  if (frame.keys === null) {
    const items: readonly unknown[] = Array.isArray(frame.container) ? frame.container : []

    return frame.next < items.length ? { key: String(frame.next), value: items[frame.next] } : null
  }

  const key = frame.keys[frame.next]

  return key === undefined ? null : { key, value: Object.getOwnPropertyDescriptor(frame.container, key)?.value }
}

/**
 * The first problem Postgres would have with an input, or null when there
 * is none: a string or object key holding a NUL character (U+0000) or half
 * of a surrogate pair, which Postgres refuses in `jsonb`; arrays and objects
 * nested deeper than INPUT_MAX_DEPTH; or more than INPUT_MAX_VALUES values.
 *
 * Runs before any schema or role check, so its cost must stay small for
 * anything a body can hold. It keeps one frame per open container, never a
 * copy of each child, so its memory follows the depth, not the size. Pure.
 */
export function findTextProblem(input: unknown): TextProblem | null {
  const frames: Frame[] = []
  let visited = 0
  let pending: { readonly key: string | null; readonly value: unknown } | null = { key: null, value: input }

  while (pending !== null || frames.length > 0) {
    if (pending === null) {
      const frame = frames.at(-1)

      if (frame === undefined) {
        break
      }

      const child = childAt(frame)

      if (child === null) {
        frames.pop()
        continue
      }

      frame.next += 1

      const keyProblem = frame.keys === null ? null : characterProblem(child.key)

      if (keyProblem !== null) {
        return { path: pathOf(frames, child.key), message: keyProblem }
      }

      pending = child
      continue
    }

    const { key, value } = pending
    pending = null
    visited += 1

    if (visited > INPUT_MAX_VALUES) {
      return { path: pathOf(frames, key), message: `More than ${INPUT_MAX_VALUES} values in one request` }
    }

    if (typeof value === 'string') {
      const problem = characterProblem(value)

      if (problem !== null) {
        return { path: pathOf(frames, key), message: problem }
      }

      continue
    }

    if (typeof value !== 'object' || value === null) {
      continue
    }

    if (frames.length >= INPUT_MAX_DEPTH) {
      return { path: pathOf(frames, key), message: `Nested more than ${INPUT_MAX_DEPTH} levels deep` }
    }

    frames.push({ container: value, keys: Array.isArray(value) ? null : Object.keys(value), key, next: 0 })
  }

  return null
}

/** The longest id Lumen accepts from a caller. Every stored id is far shorter. */
export const STORED_ID_MAX_CHARACTERS = 200

/**
 * True for an id that could name a stored row: 1 to
 * STORED_ID_MAX_CHARACTERS characters Postgres can hold. An id from a path or
 * a tool argument that fails this names nothing, so a service answers
 * `not_found` without asking Postgres, which would fail on a NUL. Pure.
 */
export function isStorableId(id: string): boolean {
  return id.length >= 1 && id.length <= STORED_ID_MAX_CHARACTERS && findTextProblem(id) === null
}

/**
 * A `YYYY-MM-DD` date Postgres can store. `z.iso.date()` allows year 0000,
 * which Postgres refuses: there is no year 0.
 */
export const storableDateSchema = z.iso.date().refine((date) => Number(date.slice(0, 4)) >= 1, { message: 'The year must be 0001 or later' })

/**
 * Characters that cannot be seen or that change how text around them shows:
 * control (Cc) and format (Cf) characters, such as tabs, zero-width spaces
 * and bidi overrides, and every default-ignorable code point, such as the
 * combining grapheme joiner U+034F, the Hangul filler U+3164 and the
 * variation selector U+FE0F. Line and paragraph separators (Zl, Zp) too:
 * a name is one line. Also the Braille blank U+2800, which most fonts draw
 * as a space, and private-use characters (Co), which many fonts draw as
 * nothing.
 */
const INVISIBLE_OR_CONTROL = /[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}⠀]/u

/** Any space separator (Zs), such as a no-break space U+00A0, in a run. */
const SPACE_RUN = /[\p{Zs}]+/gu

export const INVISIBLE_CHARACTER_MESSAGE = 'Use visible characters only: no control, zero-width or text-direction characters'

/**
 * True when `text` holds a character that cannot be seen or that changes
 * how text around it shows, so two names that look the same could differ.
 * A shared rule, applied so far to tag names only. Record titles have the
 * same gap (a known limit). Letters that look alike across scripts, such as
 * Cyrillic "Н" for Latin "H", are not caught. Pure.
 */
export function hasInvisibleCharacter(text: string): boolean {
  return INVISIBLE_OR_CONTROL.test(text)
}

const LINE_FEED_AND_TAB = /[\n\t]/gu

const INVISIBLE_OR_CONTROL_ALL = new RegExp(INVISIBLE_OR_CONTROL.source, 'gu')

/**
 * `text` with every character `hasInvisibleCharacter` finds removed. For
 * text Lumen keeps from an outside system, which it cannot refuse. Pure.
 */
export function stripHiddenCharacters(text: string): string {
  return text.replace(INVISIBLE_OR_CONTROL_ALL, '')
}

/** As `stripHiddenCharacters`, keeping line feeds and tabs (see `hasHiddenMultilineCharacter`). Pure. */
export function stripHiddenMultilineCharacters(text: string): string {
  return text.replace(/[^\n\t]+/gu, (run) => stripHiddenCharacters(run))
}

/**
 * The same check for a multiline field: a line feed and a tab are kept, and
 * every other character in `hasInvisibleCharacter` is still refused. A
 * carriage return is refused: a browser textarea already sends line feeds
 * only, so a carriage return means the text came from somewhere else. Pure.
 */
export function hasHiddenMultilineCharacter(text: string): boolean {
  return hasInvisibleCharacter(text.replace(LINE_FEED_AND_TAB, ''))
}

/**
 * Refuses a string field that holds an invisible or text-direction character.
 * Written as a refinement, not a transform, so the field still converts to
 * JSON Schema for the types API.
 */
export function visibleText<Schema extends z.ZodString>(schema: Schema): Schema {
  return schema.refine((text) => !hasInvisibleCharacter(text), { message: INVISIBLE_CHARACTER_MESSAGE })
}

/** As `visibleText`, for a field that may span lines (see `hasHiddenMultilineCharacter`). */
export function multilineText<Schema extends z.ZodString>(schema: Schema): Schema {
  return schema.refine((text) => !hasHiddenMultilineCharacter(text), { message: INVISIBLE_CHARACTER_MESSAGE })
}

/**
 * A name as it is stored and compared: NFC, every space separator as a plain
 * space, runs of spaces as one, and trimmed. So "Sales and" written with a
 * no-break space, or with two spaces, is the same name as "Sales and". Pure.
 */
export function normaliseName(text: string): string {
  return text.normalize('NFC').replace(SPACE_RUN, ' ').trim()
}

/**
 * A short visible name: normalised by `normaliseName`, then checked for
 * length and invisible characters.
 */
export function visibleNameSchema(maxCharacters: number) {
  return z
    .string()
    .transform(normaliseName)
    .pipe(
      z
        .string()
        .min(1, { message: 'Enter a name' })
        .max(maxCharacters)
        .refine((text) => !hasInvisibleCharacter(text), { message: INVISIBLE_CHARACTER_MESSAGE }),
    )
}
