import { expect, it } from 'vitest'

import { createRecordingLogger } from '../testing/logger.ts'
import { createScratchDatabase } from '../testing/scratchDatabase.ts'
import { warnOfUnusedKelpieKeys } from './unusedKelpieKeys.ts'

/** What the count says is tested on the real server, in `startUp.test.ts`. */
it('a count that fails is logged, and stops nothing', async () => {
  // It has no tables, so the count is refused.
  const scratch = await createScratchDatabase('no_tables')
  const { logger, lines } = createRecordingLogger()

  try {
    await warnOfUnusedKelpieKeys({ db: scratch.db, logger })
  } finally {
    await scratch.drop()
  }

  expect(lines).toHaveLength(1)
  expect(lines[0]).toContain('kelpie: could not count the sealed workspace keys still held')
})
