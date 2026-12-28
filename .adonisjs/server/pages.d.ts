import '@adonisjs/inertia/types'

import type { VNodeProps, AllowedComponentProps, ComponentInstance } from 'vue'

type ExtractProps<T> = Omit<
  ComponentInstance<T>['$props'],
  keyof VNodeProps | keyof AllowedComponentProps
>

declare module '@adonisjs/inertia/types' {
  export interface InertiaPages {
    'account/deleted': ExtractProps<(typeof import('../../inertia/pages/account/deleted.vue'))['default']>
    'account/show': ExtractProps<(typeof import('../../inertia/pages/account/show.vue'))['default']>
    'accounts/index': ExtractProps<(typeof import('../../inertia/pages/accounts/index.vue'))['default']>
    'auth/confirm_email': ExtractProps<(typeof import('../../inertia/pages/auth/confirm_email.vue'))['default']>
    'auth/forgot_password': ExtractProps<(typeof import('../../inertia/pages/auth/forgot_password.vue'))['default']>
    'auth/login': ExtractProps<(typeof import('../../inertia/pages/auth/login.vue'))['default']>
    'auth/register': ExtractProps<(typeof import('../../inertia/pages/auth/register.vue'))['default']>
    'auth/reset_password': ExtractProps<(typeof import('../../inertia/pages/auth/reset_password.vue'))['default']>
    'auth/verify_email': ExtractProps<(typeof import('../../inertia/pages/auth/verify_email.vue'))['default']>
    'budgets/index': ExtractProps<(typeof import('../../inertia/pages/budgets/index.vue'))['default']>
    'categories/index': ExtractProps<(typeof import('../../inertia/pages/categories/index.vue'))['default']>
    'dashboard': ExtractProps<(typeof import('../../inertia/pages/dashboard.vue'))['default']>
    'errors/file_unavailable': ExtractProps<(typeof import('../../inertia/pages/errors/file_unavailable.vue'))['default']>
    'errors/not_found': ExtractProps<(typeof import('../../inertia/pages/errors/not_found.vue'))['default']>
    'errors/server_error': ExtractProps<(typeof import('../../inertia/pages/errors/server_error.vue'))['default']>
    'households/create': ExtractProps<(typeof import('../../inertia/pages/households/create.vue'))['default']>
    'households/show': ExtractProps<(typeof import('../../inertia/pages/households/show.vue'))['default']>
    'invitations/show': ExtractProps<(typeof import('../../inertia/pages/invitations/show.vue'))['default']>
    'legal/privacy': ExtractProps<(typeof import('../../inertia/pages/legal/privacy.vue'))['default']>
    'legal/terms': ExtractProps<(typeof import('../../inertia/pages/legal/terms.vue'))['default']>
    'loans/index': ExtractProps<(typeof import('../../inertia/pages/loans/index.vue'))['default']>
    'loans/show': ExtractProps<(typeof import('../../inertia/pages/loans/show.vue'))['default']>
    'notifications/index': ExtractProps<(typeof import('../../inertia/pages/notifications/index.vue'))['default']>
    'reports/index': ExtractProps<(typeof import('../../inertia/pages/reports/index.vue'))['default']>
    'scheduled/index': ExtractProps<(typeof import('../../inertia/pages/scheduled/index.vue'))['default']>
    'transactions/index': ExtractProps<(typeof import('../../inertia/pages/transactions/index.vue'))['default']>
  }
}
