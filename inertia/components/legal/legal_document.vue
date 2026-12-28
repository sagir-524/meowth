<script setup lang="ts">
/**
 * The frame of the terms and the privacy page: title, date, contents and the
 * sections, which the page writes as "section" with the ids of "contents".
 */
import { computed } from 'vue'
import { formatDate } from '~/lib/months'

const props = defineProps<{
  title: string
  /** YYYY-MM-DD */
  changedOn: string
  contents: { id: string; title: string }[]
}>()

const changed = computed(() =>
  formatDate(props.changedOn, { day: 'numeric', month: 'long', year: 'numeric' })
)
</script>

<template>
  <article class="wrap-anywhere">
    <h1 class="text-2xl font-semibold tracking-tight">{{ title }}</h1>
    <p class="text-muted-foreground mt-1 text-sm">
      Last changed <time :datetime="changedOn">{{ changed }}</time>
    </p>

    <nav aria-label="Contents" class="mt-6">
      <ul class="columns-1 gap-6 text-sm sm:columns-2">
        <li v-for="section in contents" :key="section.id">
          <a
            :href="`#${section.id}`"
            class="focus-visible:ring-ring inline-flex min-h-11 items-center rounded-md underline underline-offset-4 outline-none focus-visible:ring-[3px] md:min-h-7"
          >
            {{ section.title }}
          </a>
        </li>
      </ul>
    </nav>

    <div
      class="leading-relaxed [&_a]:underline [&_a]:underline-offset-4 [&_h2]:mt-10 [&_h2]:scroll-mt-4 [&_h2]:text-lg [&_h2]:font-semibold [&_h3]:mt-6 [&_h3]:font-semibold [&_li]:mt-1 [&_p]:mt-3 [&_ul]:mt-3 [&_ul]:list-disc [&_ul]:pl-5"
    >
      <slot />
    </div>
  </article>
</template>
