<script setup lang="ts">
/** Creates a household, which is then the open one */
import { Form } from '@adonisjs/inertia/vue'
import FormField from '~/components/form_field.vue'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'

defineEmits<{ saved: [] }>()

/** The route's types only know the fields of its validator, not those of the service */
const refusal = (errors: object) => (errors as Partial<Record<string, string>>).household
</script>

<template>
  <Form
    v-slot="{ errors, processing }"
    route="households.store"
    class="grid gap-4"
    @success="$emit('saved')"
  >
    <p v-if="refusal(errors)" role="alert" class="text-destructive text-sm">
      {{ refusal(errors) }}
    </p>
    <FormField
      id="household-name"
      v-slot="{ attrs }"
      label="Name"
      hint="For example Home, or your family's name."
      :error="errors.name"
    >
      <Input v-bind="attrs" name="name" maxlength="100" autocomplete="off" class="h-11 md:h-9" />
    </FormField>
    <Button type="submit" class="h-11 w-full md:h-9" :disabled="processing">
      {{ processing ? 'Creating…' : 'Create household' }}
    </Button>
  </Form>
</template>
