/** Helpers for showing entries and linking to the list of them */
import { urlFor } from '~/client'

/** The list of one account's entries, of all time */
export function entriesHref(accountId: number) {
  return `${urlFor('transactions.index')}?account=${accountId}&month=all`
}

/** One category's entries in a month. A parent includes its subcategories. */
export function categoryEntriesHref(categoryId: number, month: string) {
  return `${urlFor('transactions.index')}?category=${categoryId}&month=${month}`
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
