import { describe, expect, it } from 'vitest'

import { initialsOf } from './initials.ts'

describe('initialsOf', () => {
  it.each([
    ['Test Person', 'TP'],
    ['  ada   lovelace  king ', 'AK'],
    ['Cher', 'C'],
    ['   ', '?'],
  ])('gives %j as %j', (name, expected) => {
    expect(initialsOf(name)).toBe(expected)
  })
})
