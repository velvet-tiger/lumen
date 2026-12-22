import { randomUUID } from 'node:crypto'

import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { user } from '../db/schema/index.ts'
import { uniqueEmail } from '../testing/auth.ts'
import { connectTestDatabase } from '../testing/database.ts'
import type { TestDatabase } from '../testing/database.ts'
import { describeMakeAdminOutcome, makePlatformAdmin } from './makeAdmin.ts'
import { isPlatformAdmin } from './platformAdmins.ts'

let database: TestDatabase

beforeAll(async () => {
  database = await connectTestDatabase()
})

afterAll(async () => {
  await database.close()
})

describe('makePlatformAdmin', () => {
  it('makes an existing account a platform admin, and a repeat changes nothing', async () => {
    const id = randomUUID()
    const email = uniqueEmail('admin')
    await database.db.insert(user).values({ id, name: 'Admin', email })

    expect(await makePlatformAdmin(database.db, { email: email.toUpperCase() })).toEqual({ kind: 'granted', email })
    expect(await isPlatformAdmin(database.db, id)).toBe(true)
    expect(await makePlatformAdmin(database.db, { email })).toEqual({ kind: 'already_admin', email })
  })

  it('refuses an address with no account', async () => {
    const email = uniqueEmail('no-account')
    const outcome = await makePlatformAdmin(database.db, { email })

    expect(outcome).toEqual({ kind: 'no_account', email })
    expect(describeMakeAdminOutcome(outcome)).toContain('sign in once')
  })
})
