/**
 * Money for the interface. The parsing and formatting rules are the server's.
 */
// Written to run in the browser too, so it is the one server file imported here
// eslint-disable-next-line @adonisjs/no-backend-import-in-frontend
import { formatTaka } from '#services/money'

export { formatTaka, parseTaka, InvalidAmountError } from '#services/money'

/** Paisa as shown to people: -50000 gives "-৳500.00" */
export function taka(paisa: number) {
  return `${paisa < 0 ? '-' : ''}৳${formatTaka(Math.abs(paisa))}`
}
