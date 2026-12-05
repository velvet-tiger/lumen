import type { Readable } from 'node:stream'

/**
 * Where attachment bytes live (VEL-530, ADR-0023): an S3-compatible bucket
 * in production and development (`s3ObjectStore.ts`), and memory in tests
 * (`memoryObjectStore.ts`). Services take an `ObjectStore` as a dependency,
 * so nothing outside this folder knows which.
 *
 * Keys are Lumen's own, built from ids (`services/attachments.ts`). The
 * store never sees a file name a person typed.
 */

export interface PutObjectInput {
  readonly body: Uint8Array
  /** The exact length of `body`, which the store checks. */
  readonly contentLength: number
  readonly contentType: string
}

/** An object read back: its bytes as a stream, and how many there are. */
export interface StoredObject {
  readonly body: Readable
  readonly contentLength: number
}

/** One object a listing found. */
export interface StoredObjectSummary {
  readonly key: string
  /** When the store last wrote it. The orphan sweep leaves young objects alone. */
  readonly lastModified: Date
}

export interface ObjectStore {
  /** Writes the object, replacing any with the same key. */
  readonly put: (key: string, input: PutObjectInput) => Promise<void>
  /** The object, or null when the store has no object with this key. */
  readonly get: (key: string) => Promise<StoredObject | null>
  /** Deletes the object. Deleting a key the store does not have succeeds, so a retry is safe. */
  readonly delete: (key: string) => Promise<void>
  /** Every object whose key starts with `prefix`, a page at a time. */
  readonly list: (prefix: string) => AsyncIterable<StoredObjectSummary>
}
