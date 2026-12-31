/**
 * Money for the interface. The parsing and formatting rules are the server's.
 */
// Written to run in the browser too
export { formatTaka, formatWithSign as taka, parseTaka, InvalidAmountError } from '#utils/money'
