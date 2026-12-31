import type { CategoryRow } from '#services/planning/category_service'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class CategoryTransformer extends BaseTransformer<CategoryRow> {
  toObject() {
    const { category, parentName, hasEntries, hasChildren, activeChildren } = this.resource

    return {
      id: category.id,
      name: category.name,
      kind: category.kind,
      parentId: category.parentId,
      parentName,
      builtIn: category.systemKey !== null,
      archived: category.archivedAt !== null,
      hasEntries,
      hasChildren,
      activeChildren,
    }
  }
}
