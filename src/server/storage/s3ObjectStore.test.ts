import { randomUUID } from 'node:crypto'
import { buffer } from 'node:stream/consumers'

import { describe, expect, it } from 'vitest'

import { parseTestStorageConfig } from '../config.ts'
import { createS3ObjectStore } from './s3ObjectStore.ts'

/**
 * The S3 store against the local emulator (SeaweedFS, ADR-0023), on the test
 * bucket `make up` names in S3_TEST_BUCKET. Without the emulator's settings
 * this fails, rather than skipping, like the database tests.
 *
 * Each run writes under its own prefix, so runs never see each other's
 * objects.
 */

const config = parseTestStorageConfig(process.env)
const store = createS3ObjectStore(config)

describe('the S3 object store', () => {
  it('puts, gets, lists and deletes an object, and reads a missing key as null', async () => {
    const prefix = `contract-test/${randomUUID()}/`
    const key = `${prefix}object`
    const body = new TextEncoder().encode('contract test bytes')
    const before = Date.now()

    await store.put(key, { body, contentLength: body.byteLength, contentType: 'text/plain' })

    const read = await store.get(key)

    if (read === null) {
      throw new Error('The object just put was not found')
    }

    expect(read.contentLength).toBe(body.byteLength)
    expect(new TextDecoder().decode(await buffer(read.body))).toBe('contract test bytes')

    const listed = []

    for await (const object of store.list(prefix)) {
      listed.push(object)
    }

    expect(listed.map((object) => object.key)).toEqual([key])
    // The emulator's clock may differ from this machine's, so allow a minute either side.
    expect(Math.abs((listed[0]?.lastModified.getTime() ?? 0) - before)).toBeLessThan(60_000)

    await store.delete(key)
    expect(await store.get(key)).toBeNull()
    await expect(store.delete(key)).resolves.toBeUndefined()
  })

  it('lists past one page', async () => {
    const prefix = `contract-test/${randomUUID()}/`
    const keys = Array.from({ length: 1_005 }, (_, index) => `${prefix}${String(index).padStart(4, '0')}`)
    const body = new Uint8Array([1])

    for (let start = 0; start < keys.length; start += 50) {
      await Promise.all(keys.slice(start, start + 50).map((key) => store.put(key, { body, contentLength: 1, contentType: 'application/octet-stream' })))
    }

    const listed: string[] = []

    for await (const object of store.list(prefix)) {
      listed.push(object.key)
    }

    expect(listed.sort()).toEqual(keys)

    for (let start = 0; start < keys.length; start += 50) {
      await Promise.all(keys.slice(start, start + 50).map((key) => store.delete(key)))
    }
  }, 120_000)

  it('refuses a body whose length does not match', async () => {
    const key = `contract-test/${randomUUID()}/short`

    await expect(store.put(key, { body: new Uint8Array([1, 2]), contentLength: 3, contentType: 'application/octet-stream' })).rejects.toThrow()
    expect(await store.get(key)).toBeNull()
  })
})
