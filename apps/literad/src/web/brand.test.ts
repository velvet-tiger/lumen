import { describe, expect, it } from 'vitest'

import { parseBrand } from '@velvet-tiger/lumen-web'
import { brand } from './brand.ts'

// The browser runs this check when the page loads, where a bad value leaves the page blank.
describe('this instance’s brand', () => {
  it('passes the check core runs when the page loads', () => {
    expect(parseBrand(brand)).toEqual(brand)
  })
})
