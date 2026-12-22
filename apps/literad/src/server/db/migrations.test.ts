import { describe, expect, it } from 'vitest'

import { migrateScratchDatabase } from '@velvet-tiger/lumen-server/testing'
import { instance } from '../instance.ts'

// Core tests apply the fixture instance's empty folder. This test applies this
// instance's real folder, so a broken migration or a wrong path fails here
// rather than at `make migrate`.
describe('this instance’s migrations', () => {
  it('apply after core’s on a new database, each recorded as applied', async () => {
    const { declared, applied } = await migrateScratchDatabase(instance)

    expect(applied).toEqual(declared)
  })
})
