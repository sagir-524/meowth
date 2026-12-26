import type Category from '#models/category'
import { BaseTransformer } from '@adonisjs/core/transformers'

export default class CategoryOptionTransformer extends BaseTransformer<Category> {
  toObject() {
    const { id, name, kind, parentId, archivedAt } = this.resource

    return { id, name, kind, parentId, archived: archivedAt !== null }
  }
}
