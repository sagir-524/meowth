import CategoryTransformer from '#transformers/category_transformer'
import {
  CategoryError,
  addStarterCategories,
  archiveCategory,
  categoryOverview,
  createCategory,
  deleteCategory,
  findCategoryOrFail,
  restoreCategory,
  updateCategory,
} from '#services/categories'
import { validateCategory } from '#validators/category'
import { errors as vineErrors } from '@vinejs/vine'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'

function fieldError(field: string, message: string) {
  return new vineErrors.E_VALIDATION_ERROR([{ field, message, rule: 'category' }])
}

/** For forms: shows a business rule error next to its field */
async function asFieldError<T>(write: () => Promise<T>): Promise<T> {
  try {
    return await write()
  } catch (error) {
    if (error instanceof CategoryError) throw fieldError(error.field, error.message)
    throw error
  }
}

export default class CategoriesController {
  async index(ctx: HttpContext) {
    const { inertia } = ctx
    const rows = await categoryOverview(memberOf(ctx))

    return inertia.render('categories/index', {
      categories: CategoryTransformer.transform(rows),
    })
  }

  async store(ctx: HttpContext) {
    const { request, response, session } = ctx
    const input = await validateCategory(request, 'create')

    const category = await asFieldError(() => createCategory(memberOf(ctx), input))

    session.flash('success', `Added "${category.name}"`)
    response.redirect().toRoute('categories.index')
  }

  async update(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const member = memberOf(ctx)
    await findCategoryOrFail(member, params.id)
    const input = await validateCategory(request, 'update')

    const category = await asFieldError(() => updateCategory(member, params.id, input))

    session.flash('success', `Saved "${category.name}"`)
    response.redirect().toRoute('categories.index')
  }

  async archive(ctx: HttpContext) {
    await this.#act(ctx, archiveCategory, (name) => `Archived "${name}"`)
  }

  async restore(ctx: HttpContext) {
    await this.#act(ctx, restoreCategory, (name) => `Restored "${name}"`)
  }

  async destroy(ctx: HttpContext) {
    await this.#act(ctx, deleteCategory, (name) => `Deleted "${name}"`)
  }

  /** Adds the starter set. Only when no custom category exists yet. */
  async starter(ctx: HttpContext) {
    const { response, session } = ctx

    try {
      const count = await addStarterCategories(memberOf(ctx))
      session.flash('success', `Added ${count} starter categories`)
    } catch (error) {
      if (!(error instanceof CategoryError)) throw error
      session.flash('error', error.message)
    }

    response.redirect().toRoute('categories.index')
  }

  /** A button without a form, so a refusal is shown as a toast */
  async #act(ctx: HttpContext, action: typeof archiveCategory, done: (name: string) => string) {
    const { params, response, session } = ctx
    const member = memberOf(ctx)
    await findCategoryOrFail(member, params.id)
    try {
      const category = await action(member, params.id)
      session.flash('success', done(category.name))
    } catch (error) {
      if (!(error instanceof CategoryError)) throw error
      session.flash('error', error.message)
    }

    response.redirect().toRoute('categories.index')
  }
}
