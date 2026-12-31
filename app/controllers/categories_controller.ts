import CategoryTransformer from '#transformers/category_transformer'
import {
  addStarterCategories,
  archiveCategory,
  categoryOverview,
  createCategory,
  deleteCategory,
  findCategoryOrFail,
  restoreCategory,
  updateCategory,
} from '#services/planning/category_service'
import { validateCategory } from '#validators/category'
import { memberOf } from '#middleware/household_middleware'
import type { HttpContext } from '@adonisjs/core/http'
import { toastRefusal } from '#utils/refusals'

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

    const category = await createCategory(memberOf(ctx), input)

    session.flash('success', `Added "${category.name}"`)
    response.redirect().toRoute('categories.index')
  }

  async update(ctx: HttpContext) {
    const { params, request, response, session } = ctx
    const member = memberOf(ctx)
    await findCategoryOrFail(member, params.id)
    const input = await validateCategory(request, 'update')

    const category = await updateCategory(member, params.id, input)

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

    await toastRefusal(ctx, async () => {
      const count = await addStarterCategories(memberOf(ctx))
      session.flash('success', `Added ${count} starter categories`)
    })

    response.redirect().toRoute('categories.index')
  }

  /** A button without a form, so a refusal is shown as a toast */
  async #act(ctx: HttpContext, action: typeof archiveCategory, done: (name: string) => string) {
    const { params, response, session } = ctx
    const member = memberOf(ctx)
    await findCategoryOrFail(member, params.id)

    await toastRefusal(ctx, async () => {
      const category = await action(member, params.id)
      session.flash('success', done(category.name))
    })

    response.redirect().toRoute('categories.index')
  }
}
