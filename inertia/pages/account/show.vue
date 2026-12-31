<script setup lang="ts">
/** One's own login: who it is, the password, and deleting it */
import { computed } from 'vue'
import { usePage } from '@inertiajs/vue3'
import { Link } from '@adonisjs/inertia/vue'
import type { BeforeDeletingLogin } from '#services/workflows/login_deletion_service'
import OwnLoginLayout from '~/layouts/own_login.vue'
import Page from '~/components/page.vue'
import DeleteLogin from '~/components/account/delete_login.vue'
import { Button } from '~/components/ui/button'
import { Card, CardContent } from '~/components/ui/card'

defineOptions({ layout: OwnLoginLayout })
defineProps<{ deleting: BeforeDeletingLogin }>()

const page = usePage()
const user = computed(() => page.props.user!)
/** In the app each section is a card. The unconfirmed are in one already */
const inApp = computed(() => page.props.householdId !== undefined)
/** Where "Back" leads for those who have no menu to go by */
const back = computed(() => {
  if (!inApp.value) return 'email_verification.show'
  return page.props.householdId === null ? 'households.create' : null
})
</script>

<template>
  <Page title="Your login">
    <div class="grid max-w-2xl gap-6">
      <component :is="inApp ? Card : 'div'" :class="inApp && 'py-0'">
        <component :is="inApp ? CardContent : 'div'" :class="['grid gap-2', inApp && 'px-4 py-3']">
          <div class="min-w-0 text-sm">
            <p v-if="user.fullName" class="font-medium wrap-anywhere">{{ user.fullName }}</p>
            <p class="text-muted-foreground wrap-anywhere">{{ user.email }}</p>
          </div>
          <p class="text-muted-foreground text-sm">
            For a new password, we send a link to your address.
          </p>
          <Button as-child variant="outline" class="h-11 justify-self-start md:h-9">
            <Link route="password_reset.create">Change password</Link>
          </Button>
        </component>
      </component>

      <section aria-labelledby="delete-login">
        <h2 id="delete-login" class="mb-2 font-semibold">Delete your login</h2>
        <component :is="inApp ? Card : 'div'" :class="inApp && 'py-0'">
          <component :is="inApp ? CardContent : 'div'" :class="inApp && 'px-4 py-3'">
            <DeleteLogin :deleting="deleting" />
          </component>
        </component>
      </section>

      <Button
        v-if="back"
        as-child
        variant="ghost"
        class="h-11 md:h-9"
        :class="inApp && 'justify-self-start'"
      >
        <Link :route="back">Back</Link>
      </Button>
    </div>
  </Page>
</template>
