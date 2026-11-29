/**
 * Hints a type can add to a field's JSON Schema so a generic form shows it
 * well. They change nothing about what the field accepts. JSON Schema allows
 * keywords it does not define, so agents that read `type_describe` can
 * ignore them.
 */

/** Set on a string field to show it as several lines of text. Add with `.meta(MULTILINE)`. */
export const MULTILINE_KEYWORD = 'x-lumen-multiline'

export const MULTILINE = { [MULTILINE_KEYWORD]: true } as const

/**
 * Set on a string field whose value is a Person's id, so a generic form shows a
 * Person picker in place of a text box. Add with `.meta(PERSON_PICKER)`.
 */
export const PERSON_PICKER_KEYWORD = 'x-lumen-person'

export const PERSON_PICKER = { [PERSON_PICKER_KEYWORD]: true } as const
