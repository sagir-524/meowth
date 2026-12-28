<script setup lang="ts">
/** One's own login. Only what is needed to delete it, for now. */
import { ref } from 'vue'
import { Head, usePage } from '@inertiajs/vue3'
import { Form, Link } from '@adonisjs/inertia/vue'
import type { BeforeDeletingLogin } from '#services/deleting_login'
import AuthLayout from '~/layouts/auth.vue'
import FormAlert from '~/components/auth/form_alert.vue'
import FormField from '~/components/form_field.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

defineOptions({ layout: AuthLayout })
defineProps<{ deleting: BeforeDeletingLogin }>()

const page = usePage()

/** Makes the password field anew, and so empty, after an error (see register.vue) */
const attempt = ref(0)
</script>

<template>
  <Head title="Delete your login" />
  <div class="mb-6 grid gap-3 text-sm">
    <h1 class="text-center text-xl font-semibold tracking-tight">Delete your login</h1>
    <p v-if="deleting.blockedBy.length" class="wrap-anywhere">
      You own a household with other members. Pass it on to one of them or remove them first:
      {{ deleting.blockedBy.map(({ name }) => `"${name}"`).join(', ') }}.
    </p>
    <template v-else>
      <div v-if="deleting.deletes.length">
        <p>These households are deleted, with everything in them:</p>
        <ul class="list-disc pl-5">
          <li v-for="{ id, name, entries, files } in deleting.deletes" :key="id">
            <span class="wrap-anywhere">{{ name }}</span>: entries that you can see: {{ entries }},
            files: {{ files }}
          </li>
        </ul>
      </div>
      <div v-if="deleting.leaves.length">
        <p>You leave these households. What others can see stays there, without your name:</p>
        <ul class="list-disc pl-5">
          <li v-for="{ id, name, entries, hiddenLoans } in deleting.leaves" :key="id">
            <span class="wrap-anywhere">{{ name }}</span>: entries that only you can see and that
            are deleted: {{ entries }}, open loans that nobody will see any more: {{ hiddenLoans }}
          </li>
        </ul>
      </div>
      <p>
        Entries that only you could see in households you have left are deleted too. This cannot be
        undone.
      </p>
    </template>
  </div>
  <Form
    v-if="!deleting.blockedBy.length"
    v-slot="{ processing, errors }"
    route="own_login.destroy"
    @error="attempt++"
  >
    <div class="grid gap-4">
      <FormAlert />
      <p v-if="page.props.errors.household" role="alert" class="text-destructive text-sm">
        {{ page.props.errors.household }}
      </p>
      <FormField
        id="password"
        :key="attempt"
        v-slot="{ attrs }"
        label="Your password"
        :error="errors.password"
      >
        <Input
          v-bind="attrs"
          name="password"
          type="password"
          autocomplete="current-password"
          class="h-11 md:h-9"
        />
      </FormField>
      <Button type="submit" variant="destructive" class="h-11 w-full md:h-9" :disabled="processing">
        {{ processing ? 'One moment…' : 'Delete my login' }}
      </Button>
    </div>
  </Form>
  <Button as-child variant="ghost" class="mt-3 h-11 w-full md:h-9">
    <Link route="home">Back</Link>
  </Button>
</template>
