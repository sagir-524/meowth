import env from '#start/env'
import { S3Driver } from '@adonisjs/drive/drivers/s3'
import {
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  type ListObjectsV2CommandOutput,
  type S3ClientConfig,
} from '@aws-sdk/client-s3'
import { STORE_LIMITS, type Listing, type StoredPage } from '#services/attachments/attachment_disks'
import type { WriteOptions } from '@adonisjs/drive/types'

/**
 * Attached files in a bucket of an S3 store. Imported only with DRIVE_DISK=s3, as
 * the SDK takes some 12 MB of memory in each process.
 */

type Settings = { endpoint: string; region: string; bucket: string; key: string; secret: string }

/** Everything but an upload, which has a signal of its own, has to be answered in time */
class LimitedClient extends S3Client {
  constructor(config: S3ClientConfig) {
    super(config)

    const send = this.send.bind(this) as (command: unknown, options: object) => Promise<unknown>
    const limited = async (command: unknown, options?: { abortSignal?: AbortSignal }) => {
      if (options?.abortSignal) return send(command, options)

      // Counts all attempts. It has to end with the answer: a signal that comes
      // later would cut off a file that is still being read
      const late = new AbortController()
      const timer = setTimeout(() => late.abort(), STORE_LIMITS.answer)
      try {
        return await send(command, { ...options, abortSignal: late.signal })
      } finally {
        clearTimeout(timer)
      }
    }
    this.send = limited as typeof this.send
  }
}

export class BucketDriver extends S3Driver implements Listing {
  #client: S3Client
  #bucket: string
  #endpoint: string

  constructor({ endpoint, region, bucket, key, secret }: Settings) {
    const client = new LimitedClient({
      endpoint,
      region,
      credentials: { accessKeyId: key, secretAccessKey: secret },
      // The bucket in the path, not as a subdomain, which needs DNS for each
      forcePathStyle: true,
      // Not every S3 server knows the newer checksums
      requestChecksumCalculation: 'WHEN_REQUIRED',
      responseChecksumValidation: 'WHEN_REQUIRED',
      // Once more, for a connection that the store had just closed
      maxAttempts: 2,
      // Each file that is being read holds one, for as long as its reader takes.
      // With the 50 of the SDK, a few slow readers would keep out everyone else
      requestHandler: { httpAgent: { maxSockets: 500 }, httpsAgent: { maxSockets: 500 } },
    })
    super({ client, bucket, visibility: 'private', supportsACL: false })
    this.#client = client
    this.#bucket = bucket
    this.#endpoint = endpoint
  }

  describe() {
    // Without a name and password that the address may carry
    const { origin, pathname } = new URL(this.#endpoint)
    return `the bucket ${this.#bucket} at ${origin}${pathname.replace(/\/$/, '')}`
  }

  /** Each page is one question, with the time limit of any other */
  async *pages(size: number): AsyncGenerator<StoredPage> {
    let token: string | undefined
    do {
      const answer: ListObjectsV2CommandOutput = await this.#client.send(
        new ListObjectsV2Command({
          Bucket: this.#bucket,
          Delimiter: '/',
          MaxKeys: size,
          ContinuationToken: token,
        })
      )
      token = answer.NextContinuationToken
      // Part of a list must not pass for all of it
      if (answer.IsTruncated && !token) throw new Error('The list of the bucket ended early')

      yield {
        files: (answer.Contents ?? []).map((file) => ({
          name: file.Key!,
          size: file.Size ?? 0,
          modifiedAt: new Date(file.LastModified!),
        })),
        folders: answer.CommonPrefixes?.length ?? 0,
      }
    } while (token)
  }

  /** As Drive's own, which cannot be broken off */
  async put(key: string, contents: string | Uint8Array, options?: WriteOptions) {
    const command = new PutObjectCommand({ Bucket: this.#bucket, Key: key, Body: contents })
    await this.#client.send(command, { abortSignal: options?.signal })
  }
}

/** From the environment, where "start/env.ts" has checked that all of it is there */
export function bucketDriver() {
  return new BucketDriver({
    endpoint: env.get('S3_ENDPOINT')!,
    region: env.get('S3_REGION')!,
    bucket: env.get('S3_BUCKET')!,
    key: env.get('S3_ACCESS_KEY')!.release(),
    secret: env.get('S3_SECRET_KEY')!.release(),
  })
}
