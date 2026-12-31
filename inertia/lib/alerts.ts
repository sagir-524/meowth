/**
 * Limit alerts, reminders and news of invitations and loans on an open screen: the live
 * stream, their toasts and the unread count behind the bell. The signed-in layout
 * starts it once; it survives page visits and stops when the layout goes away, as
 * on logout.
 */

import { onMounted, onUnmounted, ref, watch } from 'vue'
import { router, usePage } from '@inertiajs/vue3'
import { Transmit } from '@adonisjs/transmit-client'
import { toast } from 'vue-sonner'
import { urlFor } from '~/client'
// Written to run in the browser too, like the money service
// eslint-disable-next-line @adonisjs/no-backend-import-in-frontend
import { alertBody, alertChannel, alertTitle, type AlertMessage } from '#services/alerts/alert_text'

export { alertBody, alertTitle, isInvitation, type AlertMessage } from '#services/alerts/alert_text'

/** The server pings every 25 seconds, so a stream this quiet is dead */
const SILENT_FOR = 70_000

export const unreadCount = ref(0)

/**
 * Goes up with each live alert, for a page that shows them. It has to reload
 * "unreadNotifications" too, or its older number comes back.
 */
export const alertsReceived = ref(0)

export function useLiveAlerts() {
  const page = usePage()

  // Every page load brings the count with it
  watch(
    () => page.props,
    (props) => (unreadCount.value = props.unreadNotifications ?? 0),
    { immediate: true }
  )

  let cleanUp = () => {}
  const start = () => {
    cleanUp()
    const id = page.props.user?.id
    cleanUp = id ? listen(id) : () => {}
  }
  onMounted(start)
  onUnmounted(() => cleanUp())
  // Someone else may have signed in from another tab
  watch(() => page.props.user?.id, start)
}

/** To the alerts of this person, who has to be the one signed in */
function listen(userId: number) {
  let transmit: Transmit | undefined
  let source: EventSource | undefined
  let retry: number | undefined
  let attempts = 0
  let lastHeard = 0
  let lastAlert = 0
  let visitStarted = 0
  let request = 0
  const shown = new Set<string>()

  /** Not a page visit, so it cannot disturb what the person is doing */
  async function refresh() {
    const mine = ++request
    try {
      const response = await fetch(urlFor('notifications.unread'), {
        headers: { Accept: 'application/json' },
      })
      if (!response.ok) return

      const { unread } = await response.json()
      // An older answer must not replace a newer one
      if (mine === request) unreadCount.value = unread
    } catch {
      // Offline. The next page or reconnection brings the count
    }
  }

  function show(alert: AlertMessage) {
    const id = `alert-${alert.id}`
    shown.add(id)
    const notify = alert.kind === 'limit' ? toast.warning : toast.info
    notify(alertTitle(alert), {
      id,
      description: alertBody(alert),
      duration: 20_000,
      action: {
        label: 'View',
        onClick: () => router.visit(urlFor('notifications.index')),
      },
      classes: { actionButton: 'max-md:!h-11 max-md:!px-4' },
    })
  }

  function connect() {
    window.clearTimeout(retry)
    lastHeard = Date.now()

    // Ignored once another client has taken its place
    const retryThis = () => {
      if (client === transmit) startAgainLater()
    }

    const client: Transmit = new Transmit({
      baseUrl: window.location.origin,
      // Keep trying for as long as the browser does
      maxReconnectAttempts: 0,
      eventSourceFactory: (url, options) => {
        const events = new EventSource(url, options)
        events.addEventListener('message', () => (lastHeard = Date.now()))
        // A refusal or a server error closes it for good, so start afresh later
        events.addEventListener('error', () => {
          if (events.readyState === EventSource.CLOSED) retryThis()
        })
        source = events
        return events
      },
      // Also after a reconnection: alerts may have been missed in between
      onSubscription: () => {
        attempts = 0
        void refresh()
      },
      onSubscribeFailed: retryThis,
    })

    const subscription = client.subscription(alertChannel(userId))
    subscription.onMessage<{ alerts: AlertMessage[] }>(({ alerts }) => {
      lastAlert = Date.now()
      alertsReceived.value++
      alerts.forEach(show)
      void refresh()
    })
    // Subscribing before the stream is open would leave the client retrying forever
    client.on('connected', () => {
      if (!subscription.isCreated) void subscription.create()
    })

    transmit = client
  }

  function disconnect() {
    window.clearTimeout(retry)
    source?.close()
    transmit = undefined
  }

  function startAgainLater() {
    disconnect()
    retry = window.setTimeout(connect, Math.min(60_000, 2000 * 2 ** attempts++))
  }

  function restart() {
    disconnect()
    connect()
  }

  /** A phone that slept can hold a stream that looks open but is not */
  function check() {
    if (transmit && Date.now() - lastHeard > SILENT_FOR) restart()
  }

  function wake() {
    if (document.visibilityState !== 'visible') return

    if (!transmit) restart()
    else check()
    void refresh()
  }

  const stopWatching = [
    router.on('start', () => {
      visitStarted = Date.now()
    }),
    // A page that was being made as an alert arrived may carry the older count
    router.on('finish', () => {
      if (visitStarted && lastAlert >= visitStarted) void refresh()
      // Signed in again, for example through "Remember me"
      if (!transmit) connect()
    }),
  ]
  document.addEventListener('visibilitychange', wake)
  window.addEventListener('online', wake)
  const timer = window.setInterval(check, 30_000)
  connect()

  return () => {
    stopWatching.forEach((stop) => stop())
    document.removeEventListener('visibilitychange', wake)
    window.removeEventListener('online', wake)
    window.clearInterval(timer)
    disconnect()
    // Nothing about their households stays on the login screen
    shown.forEach((id) => toast.dismiss(id))
  }
}
