// First: charts read the nonce when their code is loaded
import { nonce } from '~/lib/csp'
import './css/app.css'
import 'vue-sonner/style.css'
import { client } from '~/client'
import { initTheme } from '~/composables/use_theme'
import { sendPageHousehold } from '~/lib/household'
import { createInertiaApp } from '@inertiajs/vue3'
import { ConfigProvider } from 'reka-ui'
import { TuyauProvider } from '@adonisjs/inertia/vue'
import { createApp, type DefineComponent, h } from 'vue'
import { resolvePageComponent } from '@adonisjs/inertia/helpers'

initTheme()
sendPageHousehold()

const appName = import.meta.env.VITE_APP_NAME || 'Meowth'

createInertiaApp({
  // For the style of the progress bar and of the error dialog
  nonce,
  title: (title) => (title ? `${title} - ${appName}` : appName),
  resolve: (name) => {
    return resolvePageComponent(
      `./pages/${name}.vue`,
      import.meta.glob<DefineComponent>('./pages/**/*.vue')
    )
  },
  setup({ el, App, props, plugin }) {
    createApp({
      // ConfigProvider gives the nonce to the style elements of the components
      render: () =>
        h(ConfigProvider, { nonce }, () =>
          h(TuyauProvider, { client }, { default: () => h(App, props) })
        ),
    })
      .use(plugin)
      .mount(el)
  },
  progress: {
    color: 'var(--primary)',
  },
})
