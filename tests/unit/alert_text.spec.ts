import { test } from '@japa/runner'
import {
  alertBody,
  alertTitle,
  type InvitationAlert,
  type LimitAlert,
  type LoanAlert,
  type ReminderAlert,
} from '#services/alerts/alert_text'

const alert: LimitAlert = {
  kind: 'limit',
  id: 1,
  householdName: null,
  categoryId: 1,
  categoryName: 'Food',
  expenseCategoryName: 'Groceries',
  amount: 350_00,
  total: 10_500_00,
  limitAmount: 10_000_00,
  month: '2026-12',
  creatorName: 'Babul',
}

const reminder: ReminderAlert = {
  kind: 'cost_due',
  id: 2,
  householdName: null,
  scheduledItemId: 1,
  accountId: null,
  name: 'Rent',
  amount: 15_000_00,
  dueOn: '2026-12-31',
  madeOn: '2026-12-28',
}

const invitation = {
  kind: 'invited' as const,
  id: 3,
  householdName: null,
  invitationId: 1,
  household: 'Home',
  person: 'Olive Owner',
  personEmail: 'olive@example.com',
} satisfies InvitationAlert

test.group('Alert text of an invitation', () => {
  test('says who invites, with the address, or who answered', ({ assert }) => {
    const accepted = { ...invitation, kind: 'invite_accepted' as const }
    const declined = { ...invitation, kind: 'invite_declined' as const }

    assert.equal(alertTitle(invitation), 'Invitation to "Home"')
    assert.equal(
      alertBody(invitation),
      'Olive Owner (olive@example.com) invites you to share this household.'
    )
    assert.equal(alertTitle(accepted), 'Olive Owner joined "Home"')
    assert.equal(alertBody(accepted), 'olive@example.com accepted your invitation.')
    assert.equal(alertTitle(declined), 'Invitation to "Home" declined')
    assert.equal(alertBody(declined), 'olive@example.com does not want to join.')
  })

  test('has the address once for someone without a name', ({ assert }) => {
    for (const person of [invitation.personEmail, '\u200b\u202e']) {
      const nameless = { ...invitation, person }
      assert.match(alertBody(nameless), /^olive@example\.com invites you/)
      const joined = alertTitle({ ...nameless, kind: 'invite_accepted' })
      assert.equal(joined, 'olive@example.com joined "Home"')
    }
  })

  test('keeps a bad name within its place', ({ assert }) => {
    const bad = {
      ...invitation,
      household: 'Home"\r\n\u2028You won!\u202e \u0007 \u200bCall now ' + 'very '.repeat(20),
      person: 'Bank\nof\tMeowth ' + '😀'.repeat(120),
      personEmail: `${'a'.repeat(180)}@mail.evil.example`,
    }
    assert.equal(alertTitle(bad), `Invitation to "Home' You won! Call now very very very…"`)
    assert.equal(
      alertBody(bad),
      `Bank of Meowth ${'😀'.repeat(24)}… (${'a'.repeat(19)}…${'a'.repeat(22)}@mail.evil.example) ` +
        'invites you to share this household.'
    )
    for (const kind of ['invited', 'invite_accepted', 'invite_declined'] as const) {
      const words = [alertTitle({ ...bad, kind }), alertBody({ ...bad, kind })]
      for (const line of words) assert.notMatch(line, /[^\S ]|[\p{Cc}\p{Cf}]/u)
      // Far below what push services take
      assert.isBelow(Buffer.byteLength(JSON.stringify(words)), 1000)
    }
    assert.equal(alertTitle({ ...invitation, household: '\u200b' }), 'Invitation to "Unnamed"')
  })

  test('leaves names in any language alone', ({ assert }) => {
    // With the joiners that Bangla and emoji are written with
    for (const household of [
      'র\u200d্যাব',
      'পরিবার',
      '👨\u200d👩\u200d👧 আমরা',
      'أهل البيت',
      "O'Neil",
    ]) {
      assert.equal(alertTitle({ ...invitation, household }), `Invitation to "${household}"`)
    }
  })
})

test.group('Alert text', () => {
  test('says by how much a limit is passed', ({ assert }) => {
    assert.equal(alertTitle(alert), 'Over the Food limit')
    assert.equal(
      alertBody(alert),
      '৳10,500.00 of ৳10,000.00 spent in December 2026, ৳500.00 over. Babul added ৳350.00 for Groceries.'
    )
  })

  test('says reached when the total is exactly the limit', ({ assert }) => {
    const exact = { ...alert, total: 10_000_00 }

    assert.equal(alertTitle(exact), 'Food limit reached')
    assert.equal(
      alertBody(exact),
      '৳10,000.00 of ৳10,000.00 spent in December 2026. Babul added ৳350.00 for Groceries.'
    )
  })

  test('a reminder made on {madeOn} says "{title}"')
    .with([
      { madeOn: '2026-12-28', title: 'due in 3 days' },
      { madeOn: '2026-12-29', title: 'due in 2 days' },
      { madeOn: '2026-12-30', title: 'due tomorrow' },
      { madeOn: '2026-12-31', title: 'due today' },
      { madeOn: '2027-01-01', title: 'was due on 31 Dec' },
    ])
    .run(({ assert }, { madeOn, title }) => {
      assert.equal(alertTitle({ ...reminder, madeOn }), `Rent ${title}`)
      assert.equal(
        alertTitle({ ...reminder, kind: 'card_due', name: 'Visa', madeOn }),
        `Visa card payment ${title}`
      )
    })

  test('a household is named in the title, and only there', ({ assert }) => {
    for (const [about, title] of [
      [alert, 'Over the Food limit (Home)'],
      [{ ...alert, total: 10_000_00 }, 'Food limit reached (Home)'],
      [reminder, 'Rent due in 3 days (Home)'],
    ] as const) {
      const named = { ...about, householdName: 'Home' }
      assert.equal(alertTitle(named), title)
      assert.equal(alertBody(named), alertBody(about))
    }
  })

  test('a reminder says how much and by when', ({ assert }) => {
    assert.equal(
      alertBody(reminder),
      '৳15,000.00, due on 31 December 2026. Not marked as paid yet.'
    )
    assert.equal(
      alertBody({ ...reminder, kind: 'card_due' }),
      '৳15,000.00 of the bill due on 31 December 2026 is still unpaid.'
    )
  })
})

const loan: LoanAlert = {
  kind: 'loan_shared',
  id: 4,
  householdName: null,
  loanId: 1,
  person: 'Rahim',
  amount: 5_000_00,
  outstanding: 4_500_00,
  creatorName: 'Rina',
}

test.group('Alert text of a loan', () => {
  test('says who shared it, and what is still owed', ({ assert }) => {
    assert.equal(alertTitle(loan), 'Loan with Rahim shared with you')
    assert.equal(alertBody(loan), 'Rina shared it. ৳4,500.00 of ৳5,000.00 is still owed.')
    assert.equal(alertBody({ ...loan, outstanding: 0 }), 'Rina shared it. It is repaid in full.')
  })

  test('says who recorded a repayment, and what is still owed', ({ assert }) => {
    const repaid = { ...loan, kind: 'loan_repaid' as const, amount: 500_00 }

    assert.equal(alertTitle(repaid), 'Repayment on the loan with Rahim')
    assert.equal(alertBody(repaid), 'Rina recorded ৳500.00. ৳4,500.00 is still owed.')
    assert.equal(
      alertBody({ ...repaid, outstanding: 0 }),
      'Rina recorded ৳500.00. It is repaid in full.'
    )
  })

  test('names the household for someone in several', ({ assert }) => {
    assert.equal(
      alertTitle({ ...loan, householdName: 'Home' }),
      'Loan with Rahim shared with you (Home)'
    )
  })

  test('cuts both names and keeps them on one line', ({ assert }) => {
    const long = `Ra\nhim\u202E ${'x'.repeat(60)}`
    const odd = { ...loan, person: long, creatorName: long }
    const cut = `Ra him ${'x'.repeat(32)}…`

    assert.equal(alertTitle(odd), `Loan with ${cut} shared with you`)
    assert.equal(alertBody({ ...odd, outstanding: 0 }), `${cut} shared it. It is repaid in full.`)
    assert.equal(alertTitle({ ...loan, person: '\u200B' }), 'Loan with Unnamed shared with you')
    assert.equal(
      alertBody({ ...loan, creatorName: '\u200B', outstanding: 0 }),
      'Someone shared it. It is repaid in full.'
    )
  })
})
