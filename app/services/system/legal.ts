/**
 * What the terms and privacy pages cannot take from the code: what only whoever
 * runs this installation knows. Fill in "value" here, and nowhere else. A page
 * shows what is still null as "[to be filled in: ...]", and
 * "node ace legal:gaps" lists it.
 *
 * Write no names or email addresses into this file before the owner says which.
 */

type Detail = {
  /** What is missing, as it reads after "to be filled in:" */
  label: string
  value: string | null
}

const gap = (label: string): Detail => ({ label, value: null })

export const LEGAL_DETAILS = {
  operatorName: gap('the name of the person or company that runs this service'),
  contactAddress: gap('the address to write to'),
  country: gap('the country of the operator'),
  serverLocation: gap('where the server, the database and the files are, and whose they are'),
  backups: gap('whether there are backups, where they are and how long they are kept'),
  logRetention: gap('how long logs are kept'),
  webServerLogs: gap('what the web server in front of the app records, such as IP addresses'),
  staffAccess: gap('who can look at stored data, and when they do'),
  emailTracking: gap('whether the email service records that a mail was opened'),
  sharing: gap('whether data is ever sold or given to anyone else, such as when a law requires it'),
  answerTime: gap('how soon requests about your data are answered'),
  price: gap('what the service costs, if anything'),
  minimumAge: gap('how old someone has to be to use the service'),
  contentRights: gap('a lawyer: who owns what people put in, and what the operator may do with it'),
  closing: gap(
    'when the operator may close a login or the service, and how long before it says so'
  ),
  changeNotice: gap('how and how long before people are told of changes'),
  liability: gap('a lawyer: what the operator is and is not responsible for'),
  law: gap('a lawyer: which law applies, and where disputes are settled'),
} satisfies Record<string, Detail>

export type LegalDetails = Record<keyof typeof LEGAL_DETAILS, Detail>

/** The day each text was last changed. Move it when you change what a page says. */
export const LEGAL_CHANGED_ON = { terms: '2026-12-30', privacy: '2027-01-02' }

/** What is still to be filled in */
export function openGaps(details: Record<string, Detail> = LEGAL_DETAILS) {
  return Object.entries(details)
    .filter(([, { value }]) => !value?.trim())
    .map(([key, { label }]) => ({ key, label }))
}
