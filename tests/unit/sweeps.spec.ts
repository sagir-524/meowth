import { test } from '@japa/runner'
import logger from '@adonisjs/core/services/logger'
import testUtils from '@adonisjs/core/services/test_utils'
import limiter from '@adonisjs/limiter/services/main'
import { listNotifications } from '#services/alerts/notification_service'
import { sweepOnce, type Sweep } from '#services/workflows/sweep_service'
import { createOtherHousehold, createPerson } from '#tests/helpers/households'
import { invitationsSettled, inviteTo } from '#tests/helpers/invitations'

const running = () => new AbortController().signal

test.group('Sweeps of the worker', (group) => {
  group.each.setup(() => testUtils.db().wrapInGlobalTransaction())
  group.each.setup(() => limiter.clear(['memory']))

  test('one that fails is logged, and the others still run in order', async ({
    assert,
    cleanup,
  }) => {
    const ran: string[] = []
    const logged: unknown[] = []
    const { error } = logger
    logger.error = ((_: unknown, message: string) => logged.push(message)) as typeof logger.error
    cleanup(() => void (logger.error = error))
    const sweep = (name: string, fails = false): Sweep => ({
      run: async () => {
        ran.push(name)
        if (fails) throw new Error('Broken')
      },
      failure: `Could not do ${name}`,
    })

    await sweepOnce(running(), [sweep('first'), sweep('second', true), sweep('third')])

    assert.deepEqual(ran, ['first', 'second', 'third'])
    assert.deepEqual(logged, ['Could not do second'])
  })

  test('tell of an invitation that nobody was told of', async ({ assert }) => {
    const { household } = await createOtherHousehold()
    // Nobody has a login with this address yet, so there is nobody to tell
    const invitation = await inviteTo(household, 'guest@example.com')
    const person = await createPerson({ email: 'guest@example.com', household: null })

    await sweepOnce(running())
    await invitationsSettled()

    const { items } = await listNotifications(person)
    assert.deepEqual(
      items.map(({ notification: { kind, invitationId } }) => [kind, invitationId]),
      [['invited', invitation.id]]
    )
  })
})
