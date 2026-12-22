import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import {
  INSTANCE_MIGRATIONS_SCHEMA,
  INSTANCE_MIGRATIONS_TABLE,
  readJournal,
  readRecordedMigrations,
  runMigrations,
} from '../../../server/db/migrations.ts'
import { createScratchDatabase } from '../../../server/testing/database.ts'
import type { ScratchDatabase } from '../../../server/testing/database.ts'
import { silentLogger } from '../../../server/testing/logger.ts'
import { instance } from '../instance.ts'

// Core tests apply the fixture instance's empty folder. This test applies this
// instance's real folder, so a broken migration or a wrong path fails here
// rather than at `make migrate`.
let scratch: ScratchDatabase | undefined

beforeAll(async () => {
  scratch = await createScratchDatabase('instance')
})

afterAll(async () => {
  await scratch?.drop()
})

describe('this instance’s migrations', () => {
  it('apply after core’s on a new database, each recorded in the instance’s own table', async () => {
    if (scratch === undefined) {
      throw new Error('The scratch database was not created.')
    }

    await runMigrations(scratch.url, instance.migrationsFolder, silentLogger)

    const journal = await readJournal(instance.migrationsFolder)
    const recorded = await readRecordedMigrations(scratch.db, INSTANCE_MIGRATIONS_SCHEMA, INSTANCE_MIGRATIONS_TABLE)

    expect(recorded.sort((left, right) => left - right)).toEqual(journal.map((entry) => entry.when))
  })
})
