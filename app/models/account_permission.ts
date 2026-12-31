import { AccountPermissionSchema } from '#database/schema'

/** Read and written only by app/services/access/account_access_service.ts */
export default class AccountPermission extends AccountPermissionSchema {}
