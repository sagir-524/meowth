import env from '#start/env'

export const baseUrl = () => `http://${env.get('HOST')}:${env.get('PORT')}`

/**
 * A minimal cookie jar around "fetch", which does not keep cookies by itself.
 *
 * Give an "ip" to appear as that client: the app trusts "X-Forwarded-For" from
 * the loopback address, and the login rate limit is keyed on it.
 */
export function browser({ ip }: { ip?: string } = {}) {
  const cookies = new Map<string, string>()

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
    from = path
  ) {
    const headers: Record<string, string> = {
      cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
    }
    if (ip) headers['x-forwarded-for'] = ip
    if (body) {
      // "fetch" writes the content type of a multipart body itself
      if (!(body instanceof FormData)) headers['content-type'] = 'application/json'
      headers['referer'] = `${baseUrl()}${from}`
      headers['x-xsrf-token'] = decodeURIComponent(cookies.get('XSRF-TOKEN') ?? '')
    }

    const response = await fetch(`${baseUrl()}${path}`, {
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

    return response
  }

  return Object.assign(visit, {
    cookies,
    setCookie: (name: string) => setCookies.find((cookie) => cookie.startsWith(`${name}=`)),
  })
}

export type Browser = ReturnType<typeof browser>

/**
 * The page object Inertia embeds in the HTML of a full page load.
 */
export async function inertiaPage(visit: Browser, path: string) {
  const response = await visit(path)
  const html = await response.text()
  const json = html.match(/<script data-page="app" type="application\/json">(.*?)<\/script>/s)
  if (!json) throw new Error(`No Inertia page in the response of ${path}`)

  return JSON.parse(json[1]) as {
    component: string
    props: { errors: Record<string, string>; [key: string]: unknown }
    flash?: Record<string, string>
  }
}
