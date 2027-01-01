import User from '#models/user'
import env from '#start/env'
import { findMember } from '#services/households/household_service'
import type { EntryFormOptions } from '#services/ledger/entry_options_service'

export const baseUrl = () => `http://${env.get('HOST')}:${env.get('PORT')}`

/**
 * The headers of two answers, to compare them: each has a nonce of its own in
 * its Content-Security-Policy, and the rest of the policy has to be the same
 */
export function comparableHeaders(response: Response) {
  const headers = Object.fromEntries(response.headers)
  headers['content-security-policy'] = headers['content-security-policy']?.replace(
    /'nonce-[\w-]+'/g,
    "'nonce-...'"
  )
  return headers
}

/**
 * A minimal cookie jar around "fetch", which does not keep cookies by itself.
 *
 * Give an "ip" to appear as that client: the app trusts "X-Forwarded-For" from
 * the loopback address, and the login rate limit is keyed on it.
 *
 * Like a tab, it remembers the household of the last page it loaded, or had open
 * on signing in, and sends it along. Set "page.householdId" to change that.
 *
 * A "url" is for an app in another process (see "app_process.ts").
 */
export function browser({ ip, url }: { ip?: string; url?: string } = {}) {
  const base = url ?? baseUrl()
  const cookies = new Map<string, string>()

  /** Sent with everything, as the app's own script does */
  const page: { householdId?: number } = {}

  /** The "Set-Cookie" headers of the latest response */
  let setCookies: string[] = []

  /**
   * A GET, or a POST when there is a body, unless "method" says otherwise. The
   * body is sent as if from "from", or from "path" itself.
   */
  async function visit(
    path: string,
    body?: Record<string, string> | FormData,
    method = body ? 'POST' : 'GET',
    from = path,
    extraHeaders: Record<string, string> = {}
  ) {
    const headers: Record<string, string> = {
      ...extraHeaders,
      cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
    }
    if (ip) headers['x-forwarded-for'] = ip
    if (page.householdId) headers['x-household-id'] = String(page.householdId)
    if (body) {
      // "fetch" writes the content type of a multipart body itself
      if (!(body instanceof FormData)) headers['content-type'] = 'application/json'
      headers['referer'] = `${base}${from}`
      headers['x-xsrf-token'] = decodeURIComponent(cookies.get('XSRF-TOKEN') ?? '')
    }

    const response = await fetch(`${base}${path}`, {
      method,
      redirect: 'manual',
      headers,
      body: body instanceof FormData ? body : body && JSON.stringify(body),
    })

    setCookies = response.headers.getSetCookie()
    for (const cookie of setCookies) {
      const [pair, ...attributes] = cookie.split(';')
      const separator = pair.indexOf('=')
      const name = pair.slice(0, separator)
      const value = pair.slice(separator + 1)
      const expired = attributes.some((attribute) => {
        const [key, at] = attribute.trim().split('=')
        if (key.toLowerCase() === 'max-age') return Number(at) <= 0
        return key.toLowerCase() === 'expires' && Date.parse(at) < Date.now()
      })

      if (expired || !value) cookies.delete(name)
      else cookies.set(name, value)
    }

    await readHousehold(response, path, body)
    return response
  }

  async function readHousehold(response: Response, path: string, body?: object) {
    // Signing in leads to the dashboard, which tests do not load
    if (path === '/login' && body && 'email' in body) {
      const user = await User.findBy('email', String(body.email))
      const member = user && (await findMember(user))
      page.householdId = member?.householdId
    }
    if (!response.headers.get('content-type')?.includes('text/html')) return

    const loaded = readPage(await response.clone().text())
    if (loaded) page.householdId = (loaded.props.householdId as number | null) ?? undefined
  }

  return Object.assign(visit, {
    page,
    cookies,
    setCookie: (name: string) => setCookies.find((cookie) => cookie.startsWith(`${name}=`)),
  })
}

export type Browser = ReturnType<typeof browser>

type InertiaPage = {
  component: string
  props: { errors: Record<string, string>; [key: string]: unknown }
  flash?: Record<string, string>
  /** Of the built assets, which Inertia sends back */
  version: string
}

/**
 * The page object Inertia embeds in the HTML of a full page load.
 */
export function readPage(html: string): InertiaPage | null {
  const json = html.match(/<script data-page="app" type="application\/json">(.*?)<\/script>/s)

  return json && JSON.parse(json[1])
}

export async function inertiaPage(visit: Browser, path: string) {
  const response = await visit(path)
  const page = readPage(await response.text())
  if (!page) throw new Error(`No Inertia page in the response of ${path}`)

  return page
}

/** What a form offers when it opens, in the household of the last page */
export async function formChoices(visit: Browser) {
  const response = await visit('/entry-form')
  if (response.status !== 200) throw new Error(`/entry-form answered ${response.status}`)

  return (await response.json()) as EntryFormOptions
}
