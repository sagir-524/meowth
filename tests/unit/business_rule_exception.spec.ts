import { test } from '@japa/runner'
import testUtils from '@adonisjs/core/services/test_utils'
import { Exception } from '@adonisjs/core/exceptions'
import HttpExceptionHandler from '#exceptions/handler'
import LoanException from '#exceptions/loan_exception'
import PasswordException from '#exceptions/password_exception'
import StaleHouseholdException from '#exceptions/stale_household_exception'
import { toastRefusal } from '#utils/refusals'

/** A request with a session, as a page of the app sends it, or a script that wants JSON */
async function visit(accept = 'text/html, application/xhtml+xml') {
  const ctx = await testUtils.createHttpContext()
  ctx.request.request.headers.accept = accept
  ctx.request.request.headers.referer = '/loans/7?from=list'
  ctx.request.request.headers.host = 'localhost'
  const flashed: Record<string, unknown> = {}
  const session = {
    flash: (key: string, value: unknown) => (flashed[key] = value),
    // A redirect asks for the previous page
    pull: () => undefined,
  }
  Object.assign(ctx, { session })

  return { ctx, flashed }
}

test.group('Business rule exceptions', () => {
  test('go back to the form, with the message at the field', async ({ assert }) => {
    const { ctx, flashed } = await visit()
    await new HttpExceptionHandler().handle(new LoanException('amount', 'Too much'), ctx)

    // No toast: the form shows it
    assert.deepEqual(flashed, { inputErrorsBag: { amount: ['Too much'] } })
    assert.equal(ctx.response.getStatus(), 302)
    assert.include(String(ctx.response.getHeader('location')), '/loans/7')
  })

  test('answer JSON like a validation error', async ({ assert }) => {
    const { ctx, flashed } = await visit('application/json')
    await new HttpExceptionHandler().handle(new LoanException('amount', 'Too much'), ctx)

    assert.deepEqual(flashed, {})
    assert.equal(ctx.response.getStatus(), 422)
    assert.deepEqual(ctx.response.getBody(), {
      errors: [{ message: 'Too much', rule: 'businessRule', field: 'amount' }],
    })
  })

  test('are named after their class, and know their field', ({ assert }) => {
    const error = new PasswordException('Wrong')
    assert.deepEqual(
      [error.name, error.field, error.message],
      ['PasswordException', 'password', 'Wrong']
    )
    assert.instanceOf(error, Exception)
  })

  test('a page of another household gets a toast, and its form stays open', async ({ assert }) => {
    const { ctx, flashed } = await visit()
    await new HttpExceptionHandler().handle(new StaleHouseholdException('Reload'), ctx)

    assert.deepEqual(flashed, { error: 'Reload', inputErrorsBag: { household: ['Reload'] } })
  })
})

test.group('Refusals of a button', () => {
  test('are shown as a toast', async ({ assert }) => {
    const { ctx, flashed } = await visit()
    const refuse = async () => {
      throw new LoanException('loan', 'Delete the repayments first')
    }

    assert.isFalse(await toastRefusal(ctx, refuse))
    assert.deepEqual(flashed, { error: 'Delete the repayments first' })
  })

  test('nothing is said about what worked', async ({ assert }) => {
    const { ctx, flashed } = await visit()

    assert.isTrue(await toastRefusal(ctx, async () => {}))
    assert.deepEqual(flashed, {})
  })

  test('a mistake of the app is not shown to people', async ({ assert }) => {
    const { ctx, flashed } = await visit()
    const fail = async () => {
      throw new Error('relation "loans" does not exist')
    }

    await assert.rejects(() => toastRefusal(ctx, fail), 'relation "loans" does not exist')
    assert.deepEqual(flashed, {})
  })
})
