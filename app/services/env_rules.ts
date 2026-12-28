/**
 * Rules of "start/env.ts" for values that must be refused at start. Each is
 * read before the app boots, so this file imports nothing of the app.
 */

import { isIP, isIPv4 } from 'node:net'

/** An empty value counts as missing, as with the other optional variables */
export function wholeNumberFrom(min: number) {
  return (key: string, value?: string): number | undefined => {
    if (!value) return undefined

    const number = Number(value)
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < min) {
      throw new Error(
        `"${key}" env variable must be a whole number from ${min} up (Current value: "${value}")`
      )
    }

    return number
  }
}

/** The names proxy-addr knows for groups of networks */
const NAMED_NETWORKS = ['loopback', 'linklocal', 'uniquelocal']

/**
 * The proxies of "http.trustProxy": names, addresses and subnets, separated by
 * commas. Trusting everyone, or a number of hops, would let a visitor write
 * their own address and get past the rate limits.
 */
export function proxyList(key: string, value?: string): string[] | undefined {
  if (!value) return undefined

  const proxies = value.split(',').map((proxy) => proxy.trim())
  const wrong = proxies.find((proxy) => !NAMED_NETWORKS.includes(proxy) && !isNetwork(proxy))
  if (wrong !== undefined) {
    throw new Error(
      `"${key}" env variable must list ${NAMED_NETWORKS.join(', ')}, IP addresses or subnets, ` +
        `separated by commas, never "true" or a number of hops (Wrong item: "${wrong}")`
    )
  }

  return proxies
}

/**
 * An address, or a subnet as "address/24" or "address/255.255.255.0". Stricter
 * than proxy-addr, which reads "1" as the address 0.0.0.1.
 */
function isNetwork(text: string) {
  const [address, range, ...rest] = text.split('/')
  const version = isIP(address)
  if (!version || address.includes('%') || rest.length > 0) return false
  if (range === undefined) return true
  if (version === 4 && isIPv4(range)) return isNetmask(range)

  return /^\d+$/.test(range) && Number(range) >= 1 && Number(range) <= (version === 4 ? 32 : 128)
}

/** Ones followed by zeros, and not only zeros, which would be everyone */
function isNetmask(mask: string) {
  const bits = mask.split('.').reduce((all, part) => all * 256 + Number(part), 0)
  const zeros = 2 ** 32 - 1 - bits

  return bits !== 0 && Number.isInteger(Math.log2(zeros + 1))
}

/**
 * The address of a server without a path, by HTTP or HTTPS. The value is not shown
 * when it is refused, as someone may have put a password in it.
 */
export function serverAddress(isNeeded: () => boolean) {
  return (key: string, value?: string): string | undefined => {
    if (!value) {
      if (isNeeded()) throw new Error(`Missing environment variable "${key}"`)
      return undefined
    }

    const url = URL.canParse(value) ? new URL(value) : null
    if (!url || !/^https?:$/.test(url.protocol) || url.href !== `${url.origin}/`) {
      throw new Error(
        `"${key}" env variable must be an address such as "http://127.0.0.1:8333", ` +
          'without a path, a user or a password'
      )
    }

    return url.origin
  }
}
