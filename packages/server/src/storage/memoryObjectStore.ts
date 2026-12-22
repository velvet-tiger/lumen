import { Readable } from 'node:stream'

import type { ObjectStore, StoredObjectSummary } from './objectStore.ts'

/**
 * An `ObjectStore` held in memory, for tests. It keeps what the S3 store
 * keeps: the bytes, the content type and when the object was written. A test
 * can read `objects` to check what is stored, and make a call fail with
 * `failNext`.
 */

export interface MemoryObject {
  readonly body: Uint8Array
  readonly contentType: string
  readonly lastModified: Date
}

export type MemoryStoreOperation = 'put' | 'get' | 'delete' | 'list'

export interface MemoryObjectStore extends ObjectStore {
  readonly objects: Map<string, MemoryObject>
  /** Makes the next call of `operation` throw this error, once. */
  readonly failNext: (operation: MemoryStoreOperation, error: Error) => void
}

/** Builds an empty store. `now` stamps each write, so a test can age an object. */
export function createMemoryObjectStore(now: () => Date = () => new Date()): MemoryObjectStore {
  const objects = new Map<string, MemoryObject>()
  const failures = new Map<MemoryStoreOperation, Error>()

  const failIfAsked = (operation: MemoryStoreOperation): void => {
    const failure = failures.get(operation)

    if (failure !== undefined) {
      failures.delete(operation)
      throw failure
    }
  }

  return {
    objects,
    failNext: (operation, error) => {
      failures.set(operation, error)
    },
    put: (key, input) => {
      failIfAsked('put')

      if (input.body.byteLength !== input.contentLength) {
        return Promise.reject(new Error(`Object ${key}: body is ${input.body.byteLength} bytes, but contentLength says ${input.contentLength}`))
      }

      objects.set(key, { body: Uint8Array.from(input.body), contentType: input.contentType, lastModified: now() })
      return Promise.resolve()
    },
    get: (key) => {
      failIfAsked('get')
      const stored = objects.get(key)

      return Promise.resolve(stored === undefined ? null : { body: Readable.from([Buffer.from(stored.body)]), contentLength: stored.body.byteLength })
    },
    delete: (key) => {
      failIfAsked('delete')
      objects.delete(key)
      return Promise.resolve()
    },
    list: (prefix) => {
      failIfAsked('list')
      const found: StoredObjectSummary[] = [...objects.entries()]
        .filter(([key]) => key.startsWith(prefix))
        .map(([key, stored]) => ({ key, lastModified: stored.lastModified }))

      return (async function* listed() {
        yield* found
      })()
    },
  }
}
