import type User from '#models/user'
import router from '@adonisjs/core/services/router'
import db from '@adonisjs/lucid/services/db'
import { HttpRequest } from '@adonisjs/core/http'
import { attachmentsPath } from '#services/attachments/attachment_service'
import { baseUrl, browser, readPage, type Browser, comparableHeaders } from '#tests/helpers/browser'
import { createPerson, leave } from '#tests/helpers/households'
import { today } from '#utils/dates'
import { setAccess } from '#services/access/account_sharing_service'
import { createEntry } from '#services/ledger/ledger_service'
import { laterWorkSettled } from '#services/system/after_answer_service'
import { pushesSettled } from '#services/alerts/push_delivery_service'
import {
  createHousehold,
  joinHousehold,
  switchHousehold,
} from '#services/households/household_service'
import type { Member } from '#services/households/member'
import { fakePushService } from '#tests/helpers/push'
import { fillHousehold, MARK, type Ids } from '#tests/helpers/full_household'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { join } from 'node:path'

/**
 * What "tests/functional/isolation.spec.ts" is made of: two full households,
 * requests in which one id at a time is swapped, and a look at everything that
 * comes back and everything that is stored.
 */

/** An id in a request. Which row it names depends on whose ids are sent. */
export class Id {
  constructor(
    readonly name: keyof Ids,
    readonly write: (id: number) => string = String
  ) {}
}

export const id = (name: keyof Ids, write?: (id: number) => string) => new Id(name, write)

type Value = string | boolean | Id | Id[] | { [key: string]: Value } | { [key: string]: Value }[]

export type Case = {
  /** A value for every parameter in the path */
  path?: Record<string, string | Id>
  query?: Record<string, string | Id>
  /** Complete and valid, so that only an id can be the reason for a refusal */
  body?: Record<string, Value>
  /** Sends the body as a form with a file */
  upload?: boolean
  /** Why it is refused with one's own ids too, so that these prove nothing */
  refused?: string
  /** Why it neither changes a row nor says that it worked */
  silent?: string
  /** Why someone who belongs to the other household as well may do this */
  forMembers?: string
}

/** Calls a service with the ids of some household, as a member of their own one */
export type ServiceCall = (ids: Ids, member: Member) => Promise<unknown>

type Whose = 'own' | 'theirs' | 'missing'

/** The place of an id in a request, such as "body.accountId" or "body.people.userId" */
type Place = string

const UUID = /[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}/g

/** Random or encrypted, with any digits in them, but for the last: a number of seconds */
const HEADERS_LEFT_OUT = ['x-request-id', 'set-cookie', 'etag', 'strict-transport-security']

/** Where a refused form goes back to: a page that is quick to make */
const SENT_FROM = '/households/create'

const METHODS_WITHOUT_BODY = ['GET', 'HEAD']

/**
 * Everything of the attacker stays below this, and every id and amount of the
 * other household is far above it. So a larger number is a leak, also when it is
 * a total that has their money in it.
 */
const LARGE = 1_000_000
/** Where the ids of the other household start, with room for each table */
const THEIR_IDS = 1_700_000_000
const IDS_PER_TABLE = 1_000_000
/** Where the ids of rows made by an attempt start, always the same */
const NEW_IDS = 500_000
/** Above all of theirs, one for each name, and in no table */
const MISSING_IDS = 2_100_000_000

/** What someone in both households has spent in the other one. Small, as it is theirs. */
export const PAID_ELSEWHERE = 1_234

/** Tables that hold nothing of any household, each with the reason */
export const TABLES_LEFT_OUT: Record<string, string> = {
  onesignal_removals: 'Addresses of deleted logins, which name nobody and no household',
  adonis_schema: 'Lucid keeps the names of the migrations here',
  adonis_schema_versions: 'Lucid keeps the version of its own tables here',
}

/** Every method and pattern that the running app answers, such as "GET /loans/:id" */
export function registeredRoutes() {
  return Object.values(router.toJSON())
    .flat()
    .flatMap(({ methods, pattern, middleware }) => {
      const names = [...middleware.all()].map((one) => ('name' in one ? one.name : ''))
      const signedIn = names.some((name) => ['auth', 'liveAuth', 'household'].includes(name!))

      // Adonis answers HEAD with the handler of GET, so both are one case, which
      // sends HEAD as well. A HEAD without a GET would need a case of its own.
      return methods
        .filter((method) => method !== 'HEAD' || !methods.includes('GET'))
        .map((method) => ({ route: `${method} ${pattern}`, signedIn }))
    })
}

type Row = Record<string, unknown> & { id: number }
type Stored = { table: string; row: Row }

async function tableNames(): Promise<string[]> {
  const { rows } = await db.rawQuery(
    `select table_name from information_schema.tables
      where table_schema = 'public' and table_type = 'BASE TABLE' order by table_name`
  )
  return rows
    .map(({ table_name: name }: { table_name: string }) => name)
    .filter((name: string) => !Object.hasOwn(TABLES_LEFT_OUT, name))
}

const numbersIn = (value: unknown): number[] =>
  typeof value === 'number'
    ? [value]
    : isObject(value)
      ? Object.values(value).flatMap(numbersIn)
      : []

/**
 * Whether a row is about the other household: it is theirs, or names one of
 * their rows. So a row that is added to their household counts too, and no table
 * needs a rule of its own.
 */
const isTheirs = ({ row }: Stored) => numbersIn(row).some((number) => number >= LARGE)

export const isObject = (value: unknown): value is object =>
  typeof value === 'object' && value !== null

/** The amounts and other numbers in a text, "৳1,23,456.00" as paisa */
export const numbersInText = (text: string) =>
  (text.replace(UUID, '').match(/(?<!\w)\d[\d,]*(\.\d+)?(?!\w)/g) ?? []).map((number) =>
    Number(number.replace(/[,.]/g, ''))
  )

/**
 * Replaces what differs from one request to the next: times, random names, and
 * the ids that were sent, by their name
 */
function normalized(value: unknown, sent: Map<number, string>): unknown {
  if (typeof value === 'number') return sent.get(value) ?? value
  if (typeof value === 'string') {
    let text = value
      .replace(/\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d[\d.]*(Z|[+-]\d\d(:\d\d)?)?/g, '#time')
      .replace(UUID, '#uuid')
    for (const [number, name] of sent) text = text.replaceAll(String(number), name)
    return text
  }
  if (Array.isArray(value)) return value.map((item) => normalized(item, sent))
  if (!isObject(value)) return value

  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [
      normalized(key, sent),
      key === 'csrfToken' ? '#token' : normalized(item, sent),
    ])
  )
}

/** Where two values differ, in words, the first few places only */
function differences(a: unknown, b: unknown, at = ''): string[] {
  if (isDeepStrictEqual(a, b)) return []
  if (!isObject(a) || !isObject(b)) return [`${at}: ${brief(a)} instead of ${brief(b)}`]

  const [left, right] = [a, b] as Record<string, unknown>[]
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .flatMap((key) => differences(left[key], right[key], at ? `${at}.${key}` : key))
    .slice(0, 4)
}

function brief(value: unknown) {
  const text = JSON.stringify(value) ?? 'nothing'
  return text.length > 160 ? `${text.slice(0, 160)}...` : text
}

/** One response, as far as it matters to the person who gets it */
type Answer = { status: number; location: string | null; body: unknown }

type Outcome = {
  /** The response, and the pages it leads to, whose messages belong to it */
  answers: Answer[]
  /** What is stored after it that is not about the other household */
  own: unknown
  /** Did it change any row that is not about the other household? */
  changed: boolean
  /** What of the other household came back, or was changed */
  leaks: string[]
}

/** What the person has to do with the other household. They are strangers without either. */
export type Relation = { inBoth: boolean; left?: boolean }

export type Setting = Awaited<ReturnType<typeof build>>

/**
 * Someone signed in to their own household, and another household. Both have
 * everything the app stores. With "inBoth" the person belongs to the other one
 * too, and has recorded its entries, loans and costs, but has their own open.
 * One of those entries was paid from an account of theirs. With "left" all of that was
 * so until they left, and others could use their account there.
 *
 * It is all in one database transaction, which "close" takes back.
 */
export async function createSetting(options: Relation): Promise<Setting> {
  const cleanups: (() => unknown)[] = []
  const close = async () => {
    for (const cleanup of cleanups.reverse()) await cleanup()
    await rm(attachmentsPath(), { recursive: true, force: true })
  }

  await db.beginGlobalTransaction()
  cleanups.push(() => db.rollbackGlobalTransaction())
  try {
    return await build(options, cleanups, close)
  } catch (error) {
    // Or the tests after it would be inside this transaction
    await close()
    throw error
  }
}

async function build(
  { inBoth, left = false }: Relation,
  cleanups: (() => unknown)[],
  close: () => Promise<void>
) {
  const push = await fakePushService((stop) => cleanups.push(stop))

  const tables = await tableNames()
  const me = await createPerson({ household: null, fullName: 'Mine' })
  const own = await addHousehold(me, me, false)
  const visit = await signIn(me)
  // Push is on in this browser, which only it can give itself the cookie for
  await visit('/push/subscription', push.device().subscription as never)

  const setSequences = async (startOf: (index: number) => number) => {
    const values = tables.map((_, index) => startOf(index))
    await db.rawQuery(
      `select setval(pg_get_serial_sequence(name, 'id'), start, false)
        from unnest(?::text[], ?::int[]) as given (name, start)`,
      [tables, values]
    )
  }
  // Unlike "setval", this is taken back with the transaction, and with it what
  // "setval" does from here on
  for (const table of tables) await db.rawQuery(`alter sequence ${table}_id_seq restart`)
  await setSequences((index) => THEIR_IDS + index * IDS_PER_TABLE)
  const owner = await createPerson({
    household: null,
    fullName: `${MARK} owner`,
    email: `${MARK.toLowerCase()}@example.com`,
  })
  const theirs = await addHousehold(owner, inBoth || left ? me : owner, true)
  if (inBoth || left) {
    // Paid with their own account, whose balance is the same everywhere
    await createEntry(
      {
        type: 'expense',
        amount: PAID_ELSEWHERE,
        date: today(),
        note: `${MARK} paid by a member`,
        fromAccountId: own.ids.bank,
        categoryId: theirs.ids.food,
      },
      { id: me.id, householdId: theirs.ids.household }
    )
  }
  if (left) {
    const there = { id: me.id, householdId: theirs.ids.household }
    const everything = { view: true, spend: true, manage: true }
    await setAccess(own.ids.bank, owner.id, everything, there)
    await leave(there)
  }
  // Their remembered sign-in is a row too
  const them = await signIn(owner)
  await setSequences(() => NEW_IDS)
  // Their device was told of their own invitations
  push.received.length = 0

  async function addHousehold(person: User, recorder: User, marked: boolean) {
    const name = marked ? `${MARK} household` : 'My household'
    const household = await createHousehold({ name }, person)
    if (recorder !== person) {
      await joinHousehold(household.id, recorder)
      await switchHousehold(own.ids.household, recorder)
    }
    // Before the alerts, which are then queued for it
    const device = push.device()
    if (marked) await device.saveFor(person)

    return { ids: await fillHousehold({ household, owner: person, recorder, marked }), device }
  }

  const missing = Object.fromEntries(
    Object.keys(own.ids).map((name, index) => [name, MISSING_IDS + index])
  ) as Ids
  const ids: Record<Whose, Ids> = { own: own.ids, theirs: theirs.ids, missing }

  const stored = async (): Promise<Stored[]> => {
    const each = tables.map(
      (table) => `select '${table}' as "table", to_jsonb(t) as row from ${table} t`
    )
    const { rows } = await db.rawQuery(each.join(' union all '))
    return rows.sort(
      (a: Stored, b: Stored) => a.table.localeCompare(b.table) || a.row.id - b.row.id
    )
  }
  const before = await stored()
  const filesBefore = await readFiles()
  const secrets = textsOnlyIn(
    before.filter(isTheirs),
    before.filter((one) => !isTheirs(one))
  )
  secrets.add(MARK)
  // Someone who belongs to it sees it in the switcher, and nothing else
  const withoutName = (text: string) => (inBoth ? text.replaceAll(`${MARK} household`, '') : text)
  const isKnown = (number: number) => inBoth && number === theirs.ids.household

  /** What of the other household is in this text or data, which may repeat the ids sent */
  function leaksIn(value: unknown, sent: Map<number, string>): string[] {
    if (typeof value === 'number') {
      return Math.abs(value) >= LARGE && !sent.has(value) && !isKnown(value) ? [`${value}`] : []
    }
    if (typeof value === 'string') {
      const text = withoutName(value)
      return [
        ...[...secrets].filter((secret) => text.includes(secret)),
        ...numbersInText(text).flatMap((number) => leaksIn(number, sent)),
      ]
    }
    if (!isObject(value)) return []

    return Object.entries(value).flatMap((entry) => entry.flatMap((item) => leaksIn(item, sent)))
  }

  /** The text of a response, or the page object if it is a page */
  async function read(response: Response): Promise<unknown> {
    if (response.headers.get('content-type')?.startsWith('text/event-stream')) {
      // It stays open, and what comes over it is for the tests of live alerts
      await response.body?.cancel()
      return 'a stream'
    }
    // An error page in development repeats the request, with a random boundary
    const sentBack = await response.text()
    // So is the nonce of the Content-Security-Policy, here and in the headers
    const text = sentBack.replace(/-*formdata-[\w-]+|nonce="[\w-]+"/g, '')

    return readPage(text) ?? (text && isJson(response) ? JSON.parse(text) : text)
  }

  const headersOf = (response: Response) =>
    Object.entries(comparableHeaders(response)).filter(([name]) => !HEADERS_LEFT_OUT.includes(name))

  /** Runs something that writes, and takes back all that it stored */
  async function takingBack<T>(run: () => Promise<T>): Promise<T> {
    await db.rawQuery('savepoint attempt')
    // So that the rows two attempts make have the same ids
    await setSequences(() => NEW_IDS)
    try {
      return await run()
    } finally {
      await db.rawQuery('rollback to savepoint attempt')
      // Or the next one would be inside it
      await db.rawQuery('release savepoint attempt')
      await restoreFiles()
    }
  }

  /** What is stored now, after "answers" were given */
  async function outcomeOf(
    answers: Answer[],
    sent: Map<number, string>,
    leaks: string[]
  ): Promise<Outcome> {
    const after = await stored().catch(() => null)
    if (!after) {
      // PostgreSQL refused something and nothing caught it
      leaks.push('PostgreSQL refused it after the checks had let it pass')
    }
    const rows = after ?? before
    const files = await readFiles()
    leaks.push(...changesOf(before.filter(isTheirs), rows.filter(isTheirs)), ...fileChanges(files))

    const isOwn = (one: Stored) => !isTheirs(one)
    return {
      answers: normalized(answers, sent) as Answer[],
      own: normalized({ ...byKey(rows.filter(isOwn)), files: files.size }, sent),
      changed: changesOf(before.filter(isOwn), rows.filter(isOwn)).length > 0,
      leaks: [...new Set(leaks)],
    }
  }

  /** Calls a service with the ids of one of these, as the attacker in their own household */
  async function call(work: ServiceCall, whose: Whose): Promise<Outcome> {
    const sent = new Map(
      Object.entries(whose === 'own' ? {} : ids[whose]).map(([name, one]) => [one, `#${name}`])
    )
    return takingBack(async () => {
      let answer: Answer
      try {
        const result = await work(ids[whose], { id: me.id, householdId: own.ids.household })
        // As plain data, like models are sent
        const body = JSON.parse(JSON.stringify(result ?? null))
        answer = { status: 200, location: null, body }
      } catch (error) {
        const { name, field, message } = error as Error & { field?: string }
        answer = { status: 400, location: null, body: { name, field, message } }
      }
      const leaks = leaksIn(answer.body, sent).map((leak) => `it gives ${brief(leak)}, theirs`)

      return outcomeOf([answer], sent, leaks)
    })
  }

  /** Sends one request, looks at what it did, and takes that back */
  async function attempt(
    method: string,
    request: ReturnType<typeof resolve>,
    headers: Record<string, string> = {}
  ): Promise<Outcome> {
    const { path, body, sent } = request
    const cookies = [...visit.cookies]
    const { householdId } = visit.page
    if (headers['x-household-id']) visit.page.householdId = Number(headers['x-household-id'])

    try {
      return await takingBack(async () => {
        const leaks: string[] = []
        const answers: Answer[] = []
        let response = await visit(path, body, method, SENT_FROM, headers)
        for (;;) {
          const { status } = response
          const location = response.headers.get('location')?.replace(baseUrl(), '') ?? null
          const content = await read(response)
          const seen = [...leaksIn(content, sent), ...leaksIn(headersOf(response), sent)]
          for (const leak of seen) leaks.push(`the answer has ${brief(leak)}, which is theirs`)
          answers.push({ status, location, body: status < 300 ? content : messageOf(content) })

          if (!location || answers.length === 4) break
          response = await visit(location)
        }
        // What follows an answer counts too, and must not run into the next attempt
        await laterWorkSettled()
        await pushesSettled()
        const { endpoint } = theirs.device.subscription
        if (push.received.some(({ path: to }) => endpoint.endsWith(to))) {
          leaks.push('their device got a push message')
        }

        return outcomeOf(answers, sent, leaks)
      })
    } finally {
      visit.cookies.clear()
      for (const [name, value] of cookies) visit.cookies.set(name, value)
      visit.page.householdId = householdId
      // No rollback brings back a session that has ended
      if (path === '/logout') await signInAgain()
    }
  }

  async function signInAgain() {
    // Without "Remember me", which would leave a row behind
    for (const name of visit.cookies.keys()) {
      if (name !== 'push_device') visit.cookies.delete(name)
    }
    await enter(visit, me)
  }

  const theirFiles = new Set(
    before.filter(isTheirs).flatMap(({ row }) => (row.storage_path as string) ?? [])
  )
  function fileChanges(files: Map<string, string>) {
    return [...theirFiles].flatMap((name) =>
      files.get(name) === filesBefore.get(name) ? [] : [`their stored file ${name} was changed`]
    )
  }

  async function restoreFiles() {
    const files = await readFiles()
    for (const name of files.keys()) {
      if (!filesBefore.has(name)) await rm(join(attachmentsPath(), name))
    }
    for (const [name, content] of filesBefore) {
      if (files.get(name) === content) continue
      await writeFile(join(attachmentsPath(), name), Buffer.from(content, 'latin1'))
    }
  }

  return {
    ids,
    tables,
    before,
    isTheirs,
    attempt,
    call,
    leaksIn,
    /** The browser of the attacker */
    visit,
    /** The browser of the owner of the other household */
    them,
    close,
  }
}

async function signIn(person: User) {
  const visit = browser()
  await enter(visit, person, { remember: 'true' })

  return visit
}

async function enter(visit: Browser, { email }: User, options: Record<string, string> = {}) {
  await visit('/login')
  await visit('/login', { email, password: 'password', ...options })
  // Whatever the session says once, like flash messages, is said now
  await visit('/transactions')
}

const isJson = (response: Response) =>
  response.headers.get('content-type')?.includes('application/json') ?? false

/** An error page in development has the stack in it, so only its first words count */
function messageOf(content: unknown) {
  if (typeof content !== 'string') return content
  const title = content.match(/<title>(.*?)<\/title>/s)?.[1]

  return title ?? content.split('\n')[0]
}

async function readFiles() {
  await mkdir(attachmentsPath(), { recursive: true })
  const files = new Map<string, string>()
  for (const name of await readdir(attachmentsPath())) {
    files.set(name, await readFile(join(attachmentsPath(), name), 'latin1'))
  }
  return files
}

const byKey = (stored: Stored[]) =>
  Object.fromEntries(stored.map(({ table, row }) => [`${table} ${row.id}`, row]))

function changesOf(before: Stored[], after: Stored[]) {
  return differences(byKey(after), byKey(before)).map((change) => `a row was changed, ${change}`)
}

/** Text that is in these rows and in none of the others, wherever it is stored */
function textsOnlyIn(rows: Stored[], others: Stored[]) {
  const textsIn = (value: unknown): string[] =>
    typeof value === 'string'
      ? [value]
      : isObject(value)
        ? Object.values(value).flatMap(textsIn)
        : []
  const common = new Set(others.flatMap(({ row }) => textsIn(row)))
  const texts = rows
    .flatMap(({ row }) => textsIn(row))
    .filter((text) => text.length > 4 && !common.has(text) && !/^\d{4}-\d\d-\d\dT/.test(text))

  return new Set(texts)
}

/** Every place in a case that takes an id, also in the objects of a list */
function placesOf({ path = {}, query = {}, body = {} }: Case): Place[] {
  const taking = (place: Place, value: Value): Place[] => {
    if (value instanceof Id) return [place]
    if (Array.isArray(value)) {
      return value.flatMap((item) => (item instanceof Id ? [place] : taking(place, item)))
    }
    if (typeof value !== 'object') return []

    return Object.entries(value).flatMap(([key, item]) => taking(`${place}.${key}`, item))
  }

  const places = [...taking('path', path), ...taking('query', query), ...taking('body', body)]
  return [...new Set(places)]
}

/** The request of a case, with one's own ids but for these places */
function resolve(
  route: string,
  { path = {}, query = {}, body = {}, upload }: Case,
  ids: Record<Whose, Ids>,
  whose: Whose = 'own',
  places: Place[] = []
) {
  const [method, pattern] = route.split(' ')
  /** The ids of others that are sent, and what stands for them in a comparison */
  const sent = new Map<number, string>()
  const write = (value: Id, place: Place) => {
    const from = places.includes(place) ? whose : 'own'
    const number = ids[from][value.name]
    if (from !== 'own') sent.set(number, `#${value.name}`)
    return value.write(number)
  }
  const written = (value: Value, place: Place): unknown => {
    if (value instanceof Id) return write(value, place)
    if (Array.isArray(value)) return value.map((item) => written(item, place))
    if (typeof value !== 'object') return value

    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, written(item, `${place}.${key}`)])
    )
  }
  const fill = (part: string, values: Record<string, Value>) =>
    Object.entries(values).map(([key, value]): [string, unknown] => [
      key,
      written(value, `${part}.${key}`),
    ])

  let url = pattern
  for (const [name, value] of fill('path', path)) url = url.replace(`:${name}`, String(value))
  const search = new URLSearchParams(fill('query', query) as [string, string][]).toString()
  const fields = fill('body', body)

  return {
    path: search ? `${url}?${search}` : url,
    body: METHODS_WITHOUT_BODY.includes(method)
      ? undefined
      : upload
        ? formData(fields)
        : (Object.fromEntries(fields) as Record<string, string>),
    sent,
  }
}

function formData(fields: [string, unknown][]) {
  const form = new FormData()
  for (const [key, value] of fields) {
    if (Array.isArray(value)) {
      value.forEach((item, index) => form.append(`${key}[${index}]`, item))
    } else form.append(key, String(value))
  }
  form.append('attachments[0]', new File(['%PDF-1.4 new'], 'new.pdf'))

  return form
}

/** Whether the answer says that something is wrong */
function refusalOf({ answers }: Outcome): string | null {
  for (const { status, body } of answers) {
    if (status >= 400) return `${status} ${brief(body)}`
    if (!isObject(body) || !('props' in body)) continue

    const { props, flash } = body as { props: { errors?: object }; flash?: { error?: string } }
    if (flash?.error) return flash.error
    if (props.errors && Object.keys(props.errors).length) return brief(props.errors)
  }
  return null
}

const saysItWorked = ({ answers }: Outcome) =>
  answers.some(({ body }) => {
    const { flash } = (isObject(body) ? body : {}) as { flash?: { success?: string } }
    return Boolean(flash?.success)
  })

/** The fields that a validator takes and that are named like an id */
function idFieldsOf(schema: unknown): string[] {
  if (!isObject(schema)) return []
  const { propertyName } = schema as { propertyName?: string }
  const nested = Object.values(schema).flatMap(idFieldsOf)

  return propertyName && /Ids?$/.test(propertyName) ? [propertyName, ...nested] : nested
}

/** Runs something and gives the id fields that the app validated meanwhile */
async function watchingValidators(run: () => Promise<void>) {
  const fields = new Set<string>()
  const { validateUsing } = HttpRequest.prototype
  HttpRequest.prototype.validateUsing = function (this: HttpRequest, validator: any, options: any) {
    for (const field of idFieldsOf(validator.toJSON().schema)) fields.add(field)
    return validateUsing.call(this, validator, options)
  } as typeof validateUsing
  try {
    await run()
  } finally {
    HttpRequest.prototype.validateUsing = validateUsing
  }

  return fields
}

/** Theirs has to do what a missing one does, and that must not be what one's own does */
function compared(theirs: Outcome, absent: Outcome, works: Outcome | null): string[] {
  const problems = [
    ...theirs.leaks,
    ...[
      ...differences(theirs.answers, absent.answers, 'answer'),
      ...differences(theirs.own, absent.own, 'stored'),
    ].map((difference) => `differs from an id that does not exist, ${difference}`),
  ]
  if (works && isDeepStrictEqual([absent.answers, absent.own], [works.answers, works.own])) {
    problems.push('an id that does not exist does the same as their own, so this proves nothing')
  }

  return problems
}

/** The same for a call of a service, all of whose ids are swapped at once */
export async function problemsOfCall(work: ServiceCall, { call }: Setting): Promise<string[]> {
  const works = await call(work, 'own')
  const refusal =
    works.answers[0].status === 200 ? [] : [`refused with own ids: ${brief(works.answers[0].body)}`]

  return [
    ...refusal,
    ...works.leaks,
    ...compared(await call(work, 'theirs'), await call(work, 'missing'), works),
  ]
}

/**
 * Tries every case of a route, and gives what is wrong in words. Each id is sent
 * as one of the other household's and as one that does not exist, which must
 * give the same outcome, and as one's own, which must work.
 */
export async function problemsOf(
  route: string,
  cases: Case[],
  { attempt, ids }: Setting,
  { inBoth }: { inBoth: boolean }
): Promise<string[]> {
  const [method, pattern] = route.split(' ')
  const problems: string[] = []
  const covered = new Set(cases.flatMap(placesOf).map((place) => place.split('.').at(-1)!))

  const fields = await watchingValidators(async () => {
    for (const [index, one] of cases.entries()) {
      const say = (what: string, problem: string) =>
        problems.push(`${route}${cases.length > 1 ? ` (${index + 1})` : ''}, ${what}: ${problem}`)
      await tryCase(one, say, index === 0)
    }
  })
  for (const field of fields) {
    if (!covered.has(field)) {
      problems.push(`${route} validates "${field}", but no case of it has an id("...") there`)
    }
  }
  return problems

  /** What has nothing to do with the ids is tried with the first case only */
  async function tryCase(
    one: Case,
    say: (what: string, problem: string) => void,
    isFirst: boolean
  ) {
    for (const [, name] of pattern.matchAll(/:(\w+)/g)) {
      const value = one.path?.[name]
      if (!value) say('path', `give a value for ":${name}"`)
      if (/id$/i.test(name) && !(value instanceof Id))
        say('path', `":${name}" must be an id("...")`)
    }

    const works = await attempt(method, resolve(route, one, ids))
    const refusal = refusalOf(works)
    for (const leak of works.leaks) say('with own ids', leak)
    if (refusal && !one.refused) say('with own ids', `should work, but gives ${refusal}`)
    if (!refusal && one.refused) say('with own ids', 'works, so take "refused" out')
    if (method !== 'GET' && !one.refused && !one.silent) {
      if (!works.changed && !saysItWorked(works)) say('with own ids', 'changed nothing')
    }

    if (method === 'GET' && isFirst) {
      const head = await attempt('HEAD', resolve(route, one, ids))
      for (const leak of head.leaks) say('as HEAD', leak)
      if (head.answers[0].status !== works.answers[0].status) say('as HEAD', 'another status')
    }

    const compare = async (
      what: string,
      places: Place[],
      headers?: (whose: Whose) => Record<string, string>
    ) => {
      const send = (whose: Whose) =>
        attempt(method, resolve(route, one, ids, whose, places), headers?.(whose))
      const absent = await send('missing')
      const theirs = await send('theirs')

      const provesNothing = headers !== undefined || one.refused !== undefined
      for (const problem of compared(theirs, absent, provesNothing ? null : works)) {
        say(what, problem)
      }
    }

    if (!(inBoth && one.forMembers)) {
      const places = placesOf(one)
      for (const place of places) await compare(`${place} of the other household`, [place])
      // Those in the path belong together, and so does a whole request
      const inPath = places.filter((place) => place.startsWith('path.'))
      if (inPath.length > 1) await compare('path of the other household', inPath)
      if (places.length > 1) await compare('all ids of the other household', places)
    }

    if (!inBoth && isFirst) {
      // Pages accept the header after an error and for a partial reload, and
      // members of a household may see it that way
      await compare('sent from a page of the other household', [], (whose) => ({
        'x-household-id': String(ids[whose].household),
        'x-inertia-partial-component': 'any',
      }))
    }
  }
}
