import { describe, expect, it } from 'vitest'

import { KELPIE_PROVIDER_DECLARATION } from '../externalRefs/kelpieProvider.ts'
import { EXAMPLE_DESK_DECLARATION } from '../testing/fixtureInstance/exampleDesk.ts'
import { everyItemExample, nameExample, oneItemExample, wordList } from './externalRefWords.ts'
import { lumenGuide } from './lumenGuideText.ts'

/** The guide names the systems an instance has, and no other (VEL-763). */

const whole = (guide: ReturnType<typeof lumenGuide>) => Object.values(guide).join('\n')

describe('lumenGuide', () => {
  it('says how to follow a Kelpie reference when Kelpie is the only system', () => {
    const guide = lumenGuide([KELPIE_PROVIDER_DECLARATION])

    expect(guide.markdown).toContain('## Following a reference to Kelpie')
    expect(guide.markdown).toContain("The address is the item's Kelpie id, or its web address.")
    expect(guide.markdown).not.toContain('## References to other systems')
    expect(guide.resourceDescription).toBe('How to use Lumen, starting with its Kelpie references.')
  })

  it('names the instance’s own system, its provider and its object types, and no Kelpie', () => {
    const guide = lumenGuide([EXAMPLE_DESK_DECLARATION])

    expect(guide.markdown).toContain('- Example Desk: provider example_desk. Object types: ticket and queue.')
    expect(guide.toolDescription).toContain('Example Desk')
    expect(whole(guide)).not.toMatch(/kelpie/iu)
  })

  it('names both when the instance has both', () => {
    const guide = lumenGuide([KELPIE_PROVIDER_DECLARATION, EXAMPLE_DESK_DECLARATION])

    expect(guide.markdown).toContain('## Following a reference to Kelpie')
    expect(guide.markdown).toContain('- Example Desk: provider example_desk.')
    expect(guide.resourceDescription).toContain('Kelpie or Example Desk')
  })

  it('says there is nothing to point at when the instance has no provider', () => {
    const guide = lumenGuide([])

    expect(guide.markdown).toContain('points at no other system')
    expect(guide.markdown).toContain('external_ref_remove')
    expect(guide.markdown).not.toContain('external_ref_add')
    expect(whole(guide)).not.toMatch(/kelpie/iu)
  })
})

describe('the words for a provider’s items', () => {
  it('come from its declaration', () => {
    expect(everyItemExample([KELPIE_PROVIDER_DECLARATION, EXAMPLE_DESK_DECLARATION])).toBe(', such as a Kelpie company, deal, opportunity or partnership, or an Example Desk ticket or queue')
    expect(oneItemExample([EXAMPLE_DESK_DECLARATION])).toBe(', such as an Example Desk ticket')
    expect(nameExample(EXAMPLE_DESK_DECLARATION)).toBe(', such as example_desk')
  })

  it('are left out when there is no provider', () => {
    expect([everyItemExample([]), oneItemExample([]), nameExample(undefined), wordList([], 'and')]).toEqual(['', '', '', ''])
  })
})
