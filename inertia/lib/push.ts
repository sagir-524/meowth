/**
 * Web push in this browser. The server says whether this browser has it on
 * (`push.device`, see app/services/alerts/push_subscription_service.ts); the browser holds the
 * permission and the subscription. The signed-in layout keeps the two in step.
 */

import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { router, usePage } from '@inertiajs/vue3'
import { urlFor } from '~/client'

const permission = ref<NotificationPermission>('default')

/** Its path is its reach, so it has to be at the root */
const SERVICE_WORKER = '/sw.js'

const supported =
  'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

/** iPads say that they are Macs, but a Mac has no touch screen */
export const isAppleMobile =
  /iPhone|iPad|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

export type PushStatus =
  | 'on'
  | 'off'
  | 'blocked'
  | 'unsupported'
  /** iPhones and iPads only allow push for an app on the Home Screen */
  | 'home-screen'
  /** Browsers only allow push over HTTPS and on localhost */
  | 'insecure'
  | 'not-set-up'

export function usePushStatus() {
  const page = usePage()

  return computed<PushStatus>(() => {
    const push = page.props.push
    if (!push?.key) return 'not-set-up'
    if (!window.isSecureContext) return 'insecure'
    if (!supported) {
      const installed = window.matchMedia('(display-mode: standalone)').matches
      return isAppleMobile && !installed ? 'home-screen' : 'unsupported'
    }
    if (permission.value === 'denied') return 'blocked'

    return push.device === 'on' && permission.value === 'granted' ? 'on' : 'off'
  })
}

/** Started once, by the signed-in layout */
export function usePushDevice() {
  const page = usePage()

  // It can be changed in the browser's settings at any time
  const readPermission = () => {
    if (supported) permission.value = Notification.permission
  }
  readPermission()

  onMounted(() => {
    document.addEventListener('visibilitychange', readPermission)
    if (!supported) return

    // Also when the server finds out later that the subscription has ended
    watch(
      () => page.props.push?.device,
      () => inTurn(reconcile),
      { immediate: true }
    )
  })
  onUnmounted(() => document.removeEventListener('visibilitychange', readPermission))

  /** Quietly repairs what differs. Never turns push on where it is meant to be off. */
  async function reconcile() {
    const { key, device } = page.props.push ?? {}
    if (!key || !device) return

    try {
      if (device === 'off') return await forget()
      if (permission.value !== 'granted') return

      const subscription = await currentSubscription()
      if (device === 'lost' || !subscription || !madeWith(subscription, key)) {
        await subscribe(key)
      }
    } catch {
      // Tried again at the next page load. Until then the screen shows it as it is
    }
  }
}

/** The server does not take this browser's subscription. The message is for people. */
export class PushRefused extends Error {}

let last: Promise<unknown> = Promise.resolve()

/**
 * One change at a time, each with its reload. Otherwise tidying up after "off"
 * could end the subscription that a click has just made.
 */
function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const turn = last.then(work)
  last = turn.catch(() => {})
  return turn
}

/** Call it straight from a click, or Safari does not ask. False if not allowed. */
export async function turnPushOn(key: string): Promise<boolean> {
  permission.value = await Notification.requestPermission()
  if (permission.value !== 'granted') return false

  await inTurn(() => subscribe(key))
  return true
}

export function turnPushOff() {
  return inTurn(async () => {
    await send('DELETE')
    await forget().catch(() => {})
    await reload()
  })
}

/** The browser's half of a logout. The server stops push by itself, so this may fail. */
export function forgetPush() {
  return inTurn(forget)
}

async function forget() {
  if (!supported) return

  const registration = await navigator.serviceWorker.getRegistration()
  const shown = (await registration?.getNotifications()) ?? []
  shown.forEach((notification) => notification.close())
  const subscription = await registration?.pushManager.getSubscription()
  await subscription?.unsubscribe()
}

/** Always a new subscription: an old one may have ended or belong to another key */
async function subscribe(key: string) {
  await navigator.serviceWorker.register(SERVICE_WORKER)
  const registration = await navigator.serviceWorker.ready
  const old = await registration.pushManager.getSubscription()
  await old?.unsubscribe()

  const subscription = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: key,
  })
  await send('POST', subscription)
  await reload()
}

async function currentSubscription() {
  // Registering again also fetches a newer version of the file
  const registration = await navigator.serviceWorker.register(SERVICE_WORKER)
  return registration.pushManager.getSubscription()
}

function madeWith({ options }: PushSubscription, key: string) {
  if (!options.applicationServerKey) return true

  const bytes = new Uint8Array(options.applicationServerKey)
  const text = btoa(String.fromCharCode(...bytes))
  return text.replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '') === key
}

/** Not a page visit, so it cannot disturb what the person is doing */
async function send(method: 'POST' | 'DELETE', subscription?: PushSubscription) {
  const token = document.cookie.match(/(?:^|; )XSRF-TOKEN=([^;]+)/)?.[1] ?? ''
  const response = await fetch(urlFor('push.store'), {
    method,
    headers: {
      'Accept': 'application/json',
      'Content-Type': 'application/json',
      'X-XSRF-TOKEN': decodeURIComponent(token),
    },
    body: subscription && JSON.stringify(subscription),
  })
  if (response.status === 422) {
    const { errors } = await response.json()
    throw new PushRefused(errors[0].message)
  }
  if (!response.ok) throw new Error(`The server answered ${response.status}`)
}

function reload() {
  return new Promise<void>((resolve) => {
    router.reload({ only: ['push'], onFinish: () => resolve() })
  })
}
