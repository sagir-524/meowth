import { test } from '@japa/runner'
import {
  currentMonth,
  isDate,
  isMonth,
  monthRange,
  nextMonth,
  previousMonth,
  today,
} from '#services/dates'

test.group('Dates', () => {
  test('at {now} it is {date} in Dhaka')
    .with([
      { now: '2026-01-31T17:59:59.999Z', date: '2026-01-31', month: '2026-01' },
      { now: '2026-01-31T18:00:00Z', date: '2026-02-01', month: '2026-02' },
      { now: '2026-01-31T18:30:00Z', date: '2026-02-01', month: '2026-02' },
      { now: '2026-12-31T18:00:00Z', date: '2027-01-01', month: '2027-01' },
    ])
    .run(({ assert }, { now, date, month }) => {
      assert.equal(today(new Date(now)), date)
      assert.equal(currentMonth(new Date(now)), month)
    })

  test('uses the current time by default', ({ assert }) => {
    assert.isTrue(isDate(today()))
    assert.isTrue(isMonth(currentMonth()))
  })

  test('{month} runs to {end}')
    .with([
      { month: '2026-01', end: '2026-01-31' },
      { month: '2026-02', end: '2026-02-28' },
      { month: '2028-02', end: '2028-02-29' },
      { month: '2026-04', end: '2026-04-30' },
      { month: '2026-12', end: '2026-12-31' },
    ])
    .run(({ assert }, { month, end }) => {
      assert.deepEqual(monthRange(month), { start: `${month}-01`, end })
    })

  test('steps between months, also across a year', ({ assert }) => {
    assert.equal(nextMonth('2026-01'), '2026-02')
    assert.equal(nextMonth('2026-12'), '2027-01')
    assert.equal(previousMonth('2026-03'), '2026-02')
    assert.equal(previousMonth('2026-01'), '2025-12')
  })

  test('refuses "{$self}" as a month')
    .with(['', '2026', '2026-1', '2026-00', '2026-13', '2026-01-01', '0000-01', ' 2026-01', 'x'])
    .run(({ assert }, month) => {
      assert.isFalse(isMonth(month))
      assert.throws(() => monthRange(month), RangeError as any)
      assert.throws(() => nextMonth(month), RangeError as any)
      assert.throws(() => previousMonth(month), RangeError as any)
    })

  test('knows real dates from invalid ones', ({ assert }) => {
    assert.isTrue(isDate('2028-02-29'))
    for (const text of ['', '2026-02-29', '2026-04-31', '2026-1-1', '2026-01-01T00:00', 'today']) {
      assert.isFalse(isDate(text), text)
    }
  })
})
