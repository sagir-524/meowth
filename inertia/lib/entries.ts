/** Helpers for showing entries and linking to the list of them */
import { urlFor } from '~/client'
import { setDates, type Dates, type Period } from '~/lib/months'

/** Of another household, on an account of this one. The server sends nothing else of it. */
export type OtherEntry = {
  date: string
  direction: 'in' | 'out'
  amount: number
  /** Only for someone who belongs to that household too */
  household: string | null
}

/** The list with one filter, in a month, a period or all time */
function listHref(filter: 'account' | 'category' | 'for', id: number, dates: Dates) {
  const query = new URLSearchParams({ [filter]: String(id) })
  setDates(query, dates)
  return `${urlFor('transactions.index')}?${query}`
}

/** The list of one account's entries, of all time */
export function entriesHref(accountId: number) {
  return listHref('account', accountId, null)
}

/** One category's entries in a month or period. A parent includes its subcategories. */
export function categoryEntriesHref(categoryId: number, dates: string | Period) {
  return listHref('category', categoryId, dates)
}

/** The expenses that were personal costs for one person, in a month or period */
export function personalForHref(personId: number, dates: string | Period) {
  return listHref('for', personId, dates)
}

/** The name of a person, with words for someone who has left the household */
export function formerLabel(name: string, former?: boolean) {
  return former ? `${name} (former member)` : name
}

type CategoryName = { name: string; parentName?: string | null }

/** "Food → Groceries" for a subcategory */
export function categoryLabel({ name, parentName }: CategoryName) {
  return parentName ? `${parentName} → ${name}` : name
}

export function archivedLabel(label: string, archived?: boolean) {
  return archived ? `${label} (archived)` : label
}

/** Categories as they are offered: each parent followed by its subcategories */
export function categoryTree<T extends { id: number; name: string; parentId: number | null }>(
  categories: T[]
) {
  const ids = new Set(categories.map((item) => item.id))

  return categories
    .filter((item) => item.parentId === null || !ids.has(item.parentId))
    .flatMap((top) => [
      { ...top, parentName: null as string | null },
      ...categories
        .filter((item) => item.parentId === top.id)
        .map((item) => ({ ...item, parentName: top.name as string | null })),
    ])
}
