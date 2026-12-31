import { test } from '@japa/runner'
import {
  addDays,
  aroundPeriod,
  currentHour,
  currentMonth,
  dayInMonth,
  endOfDay,
  isDate,
  isMonth,
  monthRange,
  nextMonth,
  nextPeriod,
  occurrence,
  occurrencesBetween,
  previousMonth,
  previousPeriod,
  today,
} from '#utils/dates'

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

  test('steps between days, also across a year', ({ assert }) => {
    assert.equal(addDays('2026-12-30', 3), '2027-01-02')
    assert.equal(addDays('2028-03-01', -1), '2028-02-29')
  })

  test('knows the hour and the end of a day in Dhaka', ({ assert }) => {
    assert.equal(currentHour(new Date('2026-01-31T01:59:59Z')), 7)
    assert.equal(currentHour(new Date('2026-01-31T02:00:00Z')), 8)
    assert.equal(currentHour(new Date('2026-01-31T18:00:00Z')), 0)
    assert.equal(endOfDay('2026-01-31').toMillis(), Date.parse('2026-01-31T18:00:00Z'))
  })

  test('day {day} of {month} is {date}')
    .with([
      { month: '2026-02', day: 31, date: '2026-02-28' },
      { month: '2028-02', day: 30, date: '2028-02-29' },
      { month: '2026-04', day: 31, date: '2026-04-30' },
      { month: '2026-04', day: 5, date: '2026-04-05' },
    ])
    .run(({ assert }, { month, day, date }) => {
      assert.equal(dayInMonth(month, day), date)
    })
})

test.group('Dates that repeat', () => {
  const first = (anchor: string, frequency: Parameters<typeof occurrence>[1], count: number) =>
    Array.from({ length: count }, (_, index) => occurrence(anchor, frequency, index))

  test('the 31st comes back after a shorter month', ({ assert }) => {
    assert.deepEqual(first('2026-12-31', 'monthly', 5), [
      '2026-12-31',
      '2027-01-31',
      '2027-02-28',
      '2027-03-31',
      '2027-04-30',
    ])
    assert.equal(occurrence('2028-01-31', 'monthly', 1), '2028-02-29')
  })

  test('29 February comes back in a leap year', ({ assert }) => {
    assert.deepEqual(first('2028-02-29', 'yearly', 5), [
      '2028-02-29',
      '2029-02-28',
      '2030-02-28',
      '2031-02-28',
      '2032-02-29',
    ])
  })

  test('weeks cross a year, and once is once', ({ assert }) => {
    assert.deepEqual(first('2026-12-24', 'weekly', 3), ['2026-12-24', '2026-12-31', '2027-01-07'])
    assert.deepEqual(first('2026-12-24', 'once', 2), ['2026-12-24', null])
  })

  test('a period includes both its ends', ({ assert }) => {
    const between = (frequency: Parameters<typeof occurrence>[1], from: string, to: string) =>
      occurrencesBetween('2026-01-31', frequency, { from, to })

    assert.deepEqual(between('monthly', '2026-02-28', '2026-04-30'), [
      '2026-02-28',
      '2026-03-31',
      '2026-04-30',
    ])
    assert.deepEqual(between('monthly', '2026-03-01', '2026-03-30'), [])
    assert.deepEqual(between('monthly', '2025-01-01', '2026-01-31'), ['2026-01-31'])
    assert.deepEqual(between('weekly', '2026-02-07', '2026-02-14'), ['2026-02-07', '2026-02-14'])
    assert.deepEqual(between('yearly', '2030-01-31', '2030-12-31'), ['2030-01-31'])
    assert.deepEqual(between('once', '2026-01-01', '2026-12-31'), ['2026-01-31'])
    assert.deepEqual(between('once', '2026-02-01', '2026-12-31'), [])
  })

  test('a period gives the same dates as counting from the anchor', ({ assert }) => {
    for (const anchor of ['2024-02-29', '2025-08-31', '2025-12-30']) {
      for (const frequency of ['weekly', 'monthly', 'yearly'] as const) {
        const all = first(anchor, frequency, 300) as string[]
        for (let from = '2026-01-25'; from < '2026-03-05'; from = addDays(from, 1)) {
          const to = addDays(from, 40)
          assert.deepEqual(
            occurrencesBetween(anchor, frequency, { from, to }),
            all.filter((date) => date >= from && date <= to),
            `${anchor} ${frequency} from ${from}`
          )
        }
      }
    }
  })
})

test.group('Periods beside each other', () => {
  const period = (text: string) => {
    const [start, end] = text.split(' to ')
    return { start, end }
  }

  test('{of} comes after {before} and before {after}')
    .with([
      {
        of: '2026-11-28 to 2026-12-27',
        before: '2026-10-28 to 2026-11-27',
        after: '2026-12-28 to 2027-01-27',
      },
      {
        of: '2026-02-01 to 2026-02-28',
        before: '2026-01-01 to 2026-01-31',
        after: '2026-03-01 to 2026-03-31',
      },
      {
        of: '2028-02-01 to 2028-02-29',
        before: '2028-01-01 to 2028-01-31',
        after: '2028-03-01 to 2028-03-31',
      },
      {
        of: '2026-01-01 to 2026-03-31',
        before: '2025-10-01 to 2025-12-31',
        after: '2026-04-01 to 2026-06-30',
      },
      // Not whole months, so as many days
      {
        of: '2026-03-05 to 2026-03-14',
        before: '2026-02-23 to 2026-03-04',
        after: '2026-03-15 to 2026-03-24',
      },
      {
        of: '2026-03-01 to 2026-03-01',
        before: '2026-02-28 to 2026-02-28',
        after: '2026-03-02 to 2026-03-02',
      },
      // February is shorter, but the month after it counts from the 31st again
      {
        of: '2026-01-31 to 2026-02-27',
        before: '2025-12-31 to 2026-01-30',
        after: '2026-02-28 to 2026-03-30',
      },
    ])
    .run(({ assert }, { of, before, after }) => {
      assert.deepEqual(previousPeriod(period(of)), period(before))
      assert.deepEqual(nextPeriod(period(of)), period(after))
    })

  test('has {before} and {after} around {of}, on {now}')
    .with([
      {
        of: '2026-02-01 to 2026-02-28',
        now: '2026-03-01',
        before: '2026-01-01 to 2026-01-31',
        after: '2026-03-01 to 2026-03-31',
      },
      {
        of: '2025-12-28 to 2026-01-27',
        now: '2026-02-10',
        before: '2025-11-28 to 2025-12-27',
        after: '2026-01-28 to 2026-02-27',
      },
      {
        of: '2026-03-05 to 2026-03-14',
        now: '2026-03-20',
        before: '2026-02-23 to 2026-03-04',
        after: '2026-03-15 to 2026-03-24',
      },
      // The one after it has not started
      {
        of: '2026-02-01 to 2026-02-28',
        now: '2026-02-28',
        before: '2026-01-01 to 2026-01-31',
        after: null,
      },
      {
        of: '2026-02-28 to 2026-03-27',
        now: '2026-03-10',
        before: '2026-01-28 to 2026-02-27',
        after: null,
      },
    ])
    .run(({ assert }, { of, now, before, after }) => {
      assert.deepEqual(aroundPeriod(period(of), now), {
        previous: period(before),
        next: after && period(after),
      })
    })

  test('touch, without a gap or a shared day', ({ assert }) => {
    for (let start = '2027-12-25'; start < '2028-03-05'; start = addDays(start, 1)) {
      for (const days of [0, 6, 27, 28, 29, 30, 59, 90]) {
        const shown = { start, end: addDays(start, days) }
        assert.equal(addDays(previousPeriod(shown).end, 1), start)
        assert.equal(nextPeriod(shown).start, addDays(shown.end, 1))
        assert.isTrue(previousPeriod(shown).start <= previousPeriod(shown).end)
        assert.isTrue(nextPeriod(shown).start <= nextPeriod(shown).end)
      }
    }
  })
})
