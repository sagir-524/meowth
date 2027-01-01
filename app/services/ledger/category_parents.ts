import Category from '#models/category'
import { relate } from '#utils/relations'

/** The categories with these ids and their parents, in one query, for "byId" */
export const withParents = (ids: number[]) =>
  Category.query()
    .whereIn('id', ids)
    .orWhereIn('id', Category.query().whereIn('id', ids).select('parentId'))

/** Sets the parent of each, which "withParents" has read too */
export function relateParents(categories: Map<number, Category>) {
  for (const category of categories.values()) {
    relate(category, 'parent', categories, category.parentId)
  }
}
