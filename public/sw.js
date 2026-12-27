/**
 * The service worker. It only shows limit alerts and reminders that arrive by web
 * push: it keeps no pages for offline use and leaves every request alone.
 *
 * Served as it is, so plain JavaScript without imports.
 */

/* global clients, registration */

const LIST = '/notifications'

self.addEventListener('install', () => self.skipWaiting())
self.addEventListener('activate', (event) => event.waitUntil(clients.claim()))

self.addEventListener('push', (event) => event.waitUntil(show(event.data)))

/**
 * Always shows a notification: browsers take the permission away from a site
 * that does not. An open, visible screen shows the alert too, so then it is silent.
 */
async function show(data) {
  let message = {}
  try {
    message = data.json()
  } catch {
    // Still shows something below
  }

  const windows = await openWindows()
  await registration.showNotification(message.title ?? 'Meowth', {
    body: message.body ?? 'Open the app to see your notifications.',
    // A repeat of the same alert replaces it, without a sound
    tag: message.tag,
    icon: '/icons/icon-192.png',
    badge: '/icons/badge-96.png',
    silent: windows.some((window) => window.visibilityState === 'visible'),
  })
}

self.addEventListener('notificationclick', (event) => {
  event.notification.close()
  event.waitUntil(openList())
})

async function openList() {
  const [window] = await openWindows()
  if (!window) return clients.openWindow(LIST)

  await window.focus()
  await window.navigate(LIST)
}

/** Screens of the app, the latest used first. An opened attachment is not one. */
async function openWindows() {
  const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true })
  return windows.filter(({ url }) => !new URL(url).pathname.startsWith('/attachments/'))
}

/**
 * The browser replaced the subscription by itself. Not every browser says so,
 * and it fails if the session has ended: then the next visit renews it.
 */
self.addEventListener('pushsubscriptionchange', (event) => event.waitUntil(renew(event)))

async function renew({ newSubscription }) {
  const response = await fetch('/push/key', { headers: { Accept: 'application/json' } })
  if (!response.ok) return
  const { key, csrfToken } = await response.json()
  if (!key) return

  const subscription =
    newSubscription ??
    (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))
  await fetch('/push/subscription', {
    method: 'POST',
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'X-CSRF-TOKEN': csrfToken,
    },
    body: JSON.stringify(subscription),
  })
}
