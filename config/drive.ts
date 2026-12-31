import env from '#start/env'
import { defineConfig } from '@adonisjs/drive'
import { attachmentsPath, PrivateFolderDriver } from '#services/attachments/attachment_disks'
import type { DriverContract, InferDriveDisks } from '@adonisjs/drive/types'

/**
 * One disk, for attached files. It has no "serveFiles", "routeBasePath" or
 * "urlBuilder", so Drive adds no route and no link to a file: they are only opened
 * through "GET /attachments/:id", which checks who asks.
 */
const driveConfig = defineConfig({
  default: 'attachments',

  services: {
    attachments: {
      type: 'provider',
      async resolver(): Promise<() => DriverContract> {
        if (env.get('DRIVE_DISK') !== 's3') return () => new PrivateFolderDriver(attachmentsPath())

        const { bucketDriver } = await import('#services/attachments/s3_driver')
        return bucketDriver
      },
    },
  },
})

export default driveConfig

declare module '@adonisjs/drive/types' {
  export interface DriveDisks extends InferDriveDisks<typeof driveConfig> {}
}
