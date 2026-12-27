import { AccountPermissionSchema } from '#database/schema'

/** Read and written only by app/services/account_access.ts */
export default class AccountPermission extends AccountPermissionSchema {}
