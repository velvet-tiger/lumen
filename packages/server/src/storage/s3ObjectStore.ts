import { Readable } from 'node:stream'

import { DeleteObjectCommand, GetObjectCommand, ListObjectsV2Command, NoSuchKey, PutObjectCommand, S3Client } from '@aws-sdk/client-s3'

import type { ObjectStorageConfig } from '../config.ts'
import type { ObjectStore, StoredObjectSummary } from './objectStore.ts'

/**
 * The `ObjectStore` on an S3-compatible bucket (ADR-0023), through the AWS
 * SDK v3. The endpoint, region, keys and path style come from config, so
 * the same code talks to the local SeaweedFS emulator and to whichever
 * provider hosts the bucket.
 *
 * Verified against SeaweedFS 4.56 by `s3ObjectStore.test.ts`: put, get,
 * delete of a missing key, paged listing, and a missing key read as
 * `NoSuchKey`. Not yet run against a hosted provider.
 */

/** Builds the store and its client. The client holds its own connection pool. */
export function createS3ObjectStore(config: ObjectStorageConfig): ObjectStore {
  const client = new S3Client({
    endpoint: config.endpoint,
    region: config.region,
    forcePathStyle: config.forcePathStyle,
    credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey },
  })
  const bucket = config.bucket

  return {
    put: async (key, input) => {
      // A short body under a longer Content-Length leaves the store waiting for bytes that never come.
      if (input.body.byteLength !== input.contentLength) {
        throw new Error(`Object ${key}: body is ${input.body.byteLength} bytes, but contentLength says ${input.contentLength}`)
      }

      await client.send(
        new PutObjectCommand({ Bucket: bucket, Key: key, Body: input.body, ContentLength: input.contentLength, ContentType: input.contentType }),
      )
    },
    get: async (key) => {
      try {
        const output = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }))

        // In Node the SDK gives the body as a stream. Anything else means the SDK changed underneath.
        if (!(output.Body instanceof Readable) || output.ContentLength === undefined) {
          throw new Error(`Object ${key}: the store answered without a body stream or a length`)
        }

        return { body: output.Body, contentLength: output.ContentLength }
      } catch (error: unknown) {
        if (error instanceof NoSuchKey) {
          return null
        }

        throw error
      }
    },
    delete: async (key) => {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }))
    },
    list: (prefix) => listAll(client, bucket, prefix),
  }
}

async function* listAll(client: S3Client, bucket: string, prefix: string): AsyncIterable<StoredObjectSummary> {
  let continuationToken: string | undefined

  do {
    const page = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: continuationToken }))

    for (const entry of page.Contents ?? []) {
      if (entry.Key === undefined || entry.LastModified === undefined) {
        throw new Error(`Listing ${bucket}/${prefix}: the store gave an object with no key or no time`)
      }

      yield { key: entry.Key, lastModified: entry.LastModified }
    }

    continuationToken = page.IsTruncated === true ? page.NextContinuationToken : undefined
  } while (continuationToken !== undefined)
}
