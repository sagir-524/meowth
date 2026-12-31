import app from '@adonisjs/core/services/app'
import env from '#start/env'
import logger from '@adonisjs/core/services/logger'
import { Disk } from '@adonisjs/drive'
import { STORE_LIMITS } from '#services/attachments/attachment_disks'
import { BucketDriver } from '#services/attachments/s3_driver'
import {
  CreateBucketCommand,
  DeleteBucketCommand,
  DeleteObjectCommand,
  ListObjectsV2Command,
  S3Client,
} from '@aws-sdk/client-s3'
import type { test } from '@japa/runner'

/** Attached files in the local SeaweedFS, in the bucket that "suite_env.ts" names */

type Group = Parameters<Parameters<typeof test.group>[1]>[0]
type Settings = ConstructorParameters<typeof BucketDriver>[0]
type Cleanup = (undo: () => void) => void

const settings = (): Settings => ({
  endpoint: env.get('S3_ENDPOINT')!,
  region: env.get('S3_REGION')!,
  bucket: env.get('S3_BUCKET')!,
  key: env.get('S3_ACCESS_KEY')!.release(),
  secret: env.get('S3_SECRET_KEY')!.release(),
})

function connect() {
  const { endpoint, region, bucket, key, secret } = settings()
  // The bucket is emptied and removed
  if (!bucket.startsWith('meowth-test-')) throw new Error(`"${bucket}" is no bucket for tests`)
  const client = new S3Client({
    endpoint,
    region,
    credentials: { accessKeyId: key, secretAccessKey: secret },
    forcePathStyle: true,
  })

  return { client, Bucket: bucket }
}

/** What is stored, by name */
export async function storedInBucket() {
  const { client, Bucket } = connect()
  const { Contents = [] } = await client.send(new ListObjectsV2Command({ Bucket }))

  return Contents.map(({ Key }) => Key!)
}

async function emptyBucket() {
  const { client, Bucket } = connect()
  for (const Key of await storedInBucket()) {
    await client.send(new DeleteObjectCommand({ Bucket, Key }))
  }
}

async function makeBucket() {
  const { client, Bucket } = connect()
  try {
    await client.send(new CreateBucketCommand({ Bucket }))
  } catch (error) {
    // Left by a run that was killed
    if ((error as Error).name === 'BucketAlreadyOwnedByYou') return emptyBucket()
    if ((error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode)
      throw error
    throw new Error('SeaweedFS is not running. Start it with "npm run services:up"', {
      cause: error,
    })
  }
}

/** Has the app keep attached files in this store until the test ends */
export function useStore(cleanup: Cleanup, changes: Partial<Settings> = {}) {
  const disk = new Disk(new BucketDriver({ ...settings(), ...changes }))
  app.container.swap(Disk, () => disk)
  cleanup(() => app.container.restore(Disk))
}

/** Has every test of the group keep attached files in an empty bucket */
export function useBucket(group: Group) {
  group.setup(async () => {
    await makeBucket()

    return async () => {
      await emptyBucket()
      const { client, Bucket } = connect()
      await client.send(new DeleteBucketCommand({ Bucket }))
    }
  })
  group.each.setup(() => {
    useStore(() => {})

    return async () => {
      app.container.restore(Disk)
      await emptyBucket()
    }
  })
}

/** Shorter, so that a test does not wait for minutes */
export function limitStore(cleanup: Cleanup, limits: Partial<typeof STORE_LIMITS>) {
  const before = { ...STORE_LIMITS }
  Object.assign(STORE_LIMITS, limits)
  cleanup(() => Object.assign(STORE_LIMITS, before))
}

/** What is logged as an error from now on, as it would be written */
export function errorLines(cleanup: Cleanup) {
  const lines: string[] = []
  const { error } = logger
  logger.error = ((...line: unknown[]) => void lines.push(JSON.stringify(line))) as typeof error
  cleanup(() => (logger.error = error))

  return lines
}
