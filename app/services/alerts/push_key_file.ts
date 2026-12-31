import { readFile, writeFile } from 'node:fs/promises'
import { parseEnv } from 'node:util'
import { generateVAPIDKeys } from 'web-push'

/** Why nothing was added, in words for the person at the terminal */
export class PushKeyFileError extends Error {}

/**
 * Adds the web push keys that an .env file lacks and returns their names. Never
 * replaces a value: every subscribed device depends on the pair.
 */
export async function addPushKeys(
  path: string,
  askSubject: () => Promise<string>
): Promise<string[]> {
  const contents = await readFile(path, 'utf8').catch(() => {
    throw new PushKeyFileError('There is no .env file. Use --print to see a new pair')
  })
  const current = parseEnv(contents)

  const [hasPublic, hasPrivate] = [!!current.VAPID_PUBLIC_KEY, !!current.VAPID_PRIVATE_KEY]
  if (hasPublic !== hasPrivate) {
    throw new PushKeyFileError(
      `.env has only the ${hasPublic ? 'public' : 'private'} key, so nothing was changed. ` +
        'Restore the other one, or remove this one if no device uses it'
    )
  }

  const added: Record<string, string> = {}
  if (!current.VAPID_SUBJECT) added.VAPID_SUBJECT = readSubject(await askSubject())
  if (!hasPublic) {
    const { publicKey, privateKey } = generateVAPIDKeys()
    Object.assign(added, { VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey })
  }

  const names = Object.keys(added)
  if (names.length > 0) await writeFile(path, withValues(contents, added))

  return names
}

function readSubject(text: string) {
  const subject = text.trim()
  if (/^(mailto:[^\s@]+@[^\s@]+|https:\/\/\S+)$/.test(subject)) return subject
  if (/^[^\s@:]+@[^\s@]+$/.test(subject)) return `mailto:${subject}`

  throw new PushKeyFileError('Enter an email address or an https address')
}

/** Fills in the empty lines copied from .env.example, and adds what has no line */
function withValues(contents: string, values: Record<string, string>) {
  const lines = contents.trimEnd().split('\n')
  for (const [name, value] of Object.entries(values)) {
    const line = `${name}=${value}`
    const index = lines.findIndex((one) => one.startsWith(`${name}=`))
    if (index === -1) lines.push(line)
    else lines[index] = line
  }

  return `${lines.join('\n')}\n`
}
