import { AccountPermissionSchema } from '#database/schema'

/** Read and written only by app/services/access/ */
export default class AccountPermission extends AccountPermissionSchema {}
