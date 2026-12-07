/**
 * Part 11, Step 5.1: Europe/Lisbon date, milestone and delivery-window utilities.
 *
 * Pure unit tests of src/modules/expiry-reminder: no database, no Redis, no network, no .env, no
 * clock (every instant is a fixed literal). The results must not depend on the machine's timezone;
 * run it under different `TZ` values to check, e.g. `TZ=Asia/Dhaka npm run test:expiry-reminder-dates`.
 * The PostgreSQL agreement check lives in scripts/test-expiry-reminder-sql-agreement.ts.
 * Run: `npm run test:expiry-reminder-dates`.
 */
import assert from 'node:assert/strict';
import { buildExpiryCandidate } from '../src/modules/expiry-reminder/expiry-reminder.candidate';
import {
  addLisbonDays,
  calendarDaysBetween,
  daysUntilExpiry,
  evaluateExpiryReminder,
  getLisbonDayStart,
  getReminderExpiryWindow,
  getLisbonToday,
  getNextDeliveryTime,
  getReminderMilestone,
  isInsideDeliveryWindow,
  parseLisbonDate,
  toLisbonDate,
  toLisbonDateTime,
} from '../src/modules/expiry-reminder/expiry-reminder.date';
import { EXPIRY_REMINDER_MILESTONES } from '../src/modules/expiry-reminder/expiry-reminder.constant';

let passed = 0;
const failures: string[] = [];

const test = (name: string, fn: () => void): void => {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (error) {
    failures.push(name);
    console.error(`  ✗ ${name}\n    ${error instanceof Error ? error.message : String(error)}`);
  }
};

const at = (iso: string): Date => {
  assert.match(iso, /Z$/, 'test instants must be explicit UTC');
  return new Date(iso);
};
const lisbon = (iso: string): string => {
  const { date, hour, minute, second } = toLisbonDateTime(at(iso));
  const p = (n: number): string => String(n).padStart(2, '0');
  return `${date} ${p(hour)}:${p(minute)}:${p(second)}`;
};
const d = (value: string) => parseLisbonDate(value);

console.log('Part 11 / Step 5.1: Lisbon date utilities\n');

console.log('Calendar conversion');
test('winter instant is UTC+0', () => {
  assert.equal(lisbon('2030-01-15T12:00:00Z'), '2030-01-15 12:00:00');
});
test('summer instant is UTC+1', () => {
  assert.equal(lisbon('2030-07-15T12:00:00Z'), '2030-07-15 13:00:00');
});
test('winter midnight: 23:59:59.999Z is still the 15th, 00:00Z is the 16th', () => {
  assert.equal(toLisbonDate(at('2030-01-15T23:59:59.999Z')), '2030-01-15');
  assert.equal(toLisbonDate(at('2030-01-16T00:00:00.000Z')), '2030-01-16');
});
test('summer midnight: 22:59:59.999Z is still the 15th, 23:00Z is the 16th', () => {
  assert.equal(toLisbonDate(at('2030-07-15T22:59:59.999Z')), '2030-07-15');
  assert.equal(toLisbonDate(at('2030-07-15T23:00:00.000Z')), '2030-07-16');
  assert.equal(lisbon('2030-07-15T23:00:00Z'), '2030-07-16 00:00:00');
});
test('spring DST (Sun 2030-03-31, 01:00Z): clocks jump 00:59:59 -> 02:00:00', () => {
  assert.equal(lisbon('2030-03-31T00:59:59Z'), '2030-03-31 00:59:59');
  assert.equal(lisbon('2030-03-31T01:00:00Z'), '2030-03-31 02:00:00');
  assert.equal(lisbon('2030-03-30T23:30:00Z'), '2030-03-30 23:30:00');
  assert.equal(lisbon('2030-03-31T00:00:00Z'), '2030-03-31 00:00:00');
});
test('spring DST day ends at 22:59Z (UTC+1 afterwards)', () => {
  assert.equal(toLisbonDate(at('2030-03-31T22:59:59Z')), '2030-03-31');
  assert.equal(toLisbonDate(at('2030-03-31T23:00:00Z')), '2030-04-01');
});
test('autumn DST (Sun 2030-10-27, 01:00Z): the 01:xx hour repeats', () => {
  assert.equal(lisbon('2030-10-27T00:59:59Z'), '2030-10-27 01:59:59'); // still summer time
  assert.equal(lisbon('2030-10-27T01:00:00Z'), '2030-10-27 01:00:00'); // winter time, clock set back
  assert.equal(lisbon('2030-10-26T23:00:00Z'), '2030-10-27 00:00:00');
});
test('autumn DST day ends at 00:00Z (UTC+0 afterwards)', () => {
  assert.equal(toLisbonDate(at('2030-10-27T23:59:59Z')), '2030-10-27');
  assert.equal(toLisbonDate(at('2030-10-28T00:00:00Z')), '2030-10-28');
});
test('year boundary', () => {
  assert.equal(toLisbonDate(at('2030-12-31T23:59:59Z')), '2030-12-31');
  assert.equal(toLisbonDate(at('2031-01-01T00:00:00Z')), '2031-01-01');
});
test('getLisbonToday is the Lisbon date of the injected now', () => {
  assert.equal(getLisbonToday(at('2030-07-15T23:30:00Z')), '2030-07-16');
});
test('an invalid Date is rejected', () => {
  assert.throws(() => toLisbonDate(new Date('not a date')), TypeError);
  assert.throws(() => getLisbonToday(new Date(NaN)), TypeError);
});

console.log('\nLisbon date parsing and day arithmetic');
test('parseLisbonDate accepts real dates only', () => {
  assert.equal(parseLisbonDate('2030-02-28'), '2030-02-28');
  assert.equal(parseLisbonDate('2032-02-29'), '2032-02-29'); // leap day
  for (const bad of [
    '2030-02-29', // not a leap year
    '2030-02-30',
    '2030-13-01',
    '2030-00-10',
    '2030-04-31',
    '2030-04-00',
    '2030-1-5',
    '2030/01/05',
    '2030-01-05T00:00:00Z',
    ' 2030-01-05',
    '0000-01-01',
    '',
  ]) {
    assert.throws(() => parseLisbonDate(bad), RangeError, bad);
  }
});
test('same date is 0 days apart', () => {
  assert.equal(calendarDaysBetween(d('2030-06-10'), d('2030-06-10')), 0);
});
test('one day apart, both directions', () => {
  assert.equal(calendarDaysBetween(d('2030-06-10'), d('2030-06-11')), 1);
  assert.equal(calendarDaysBetween(d('2030-06-11'), d('2030-06-10')), -1);
});
test('month boundary (30/31-day months, February, leap year)', () => {
  assert.equal(calendarDaysBetween(d('2030-01-31'), d('2030-02-01')), 1);
  assert.equal(calendarDaysBetween(d('2030-04-30'), d('2030-05-01')), 1);
  assert.equal(calendarDaysBetween(d('2030-02-28'), d('2030-03-01')), 1);
  assert.equal(calendarDaysBetween(d('2032-02-28'), d('2032-03-01')), 2);
});
test('year boundary', () => {
  assert.equal(calendarDaysBetween(d('2030-12-31'), d('2031-01-01')), 1);
  assert.equal(calendarDaysBetween(d('2030-12-20'), d('2031-01-10')), 21);
  assert.equal(calendarDaysBetween(d('2030-01-01'), d('2031-01-01')), 365);
  assert.equal(calendarDaysBetween(d('2032-01-01'), d('2033-01-01')), 366);
});
test('across the spring DST change (a 23-hour day) days are still whole', () => {
  assert.equal(calendarDaysBetween(d('2030-03-30'), d('2030-04-01')), 2);
  assert.equal(calendarDaysBetween(d('2030-03-31'), d('2030-04-01')), 1);
});
test('across the autumn DST change (a 25-hour day) days are still whole', () => {
  assert.equal(calendarDaysBetween(d('2030-10-26'), d('2030-10-28')), 2);
  assert.equal(calendarDaysBetween(d('2030-10-27'), d('2030-10-28')), 1);
});
test('negative difference', () => {
  assert.equal(calendarDaysBetween(d('2030-03-05'), d('2030-03-01')), -4);
  assert.equal(calendarDaysBetween(d('2031-01-05'), d('2030-12-25')), -11);
});
test('addLisbonDays agrees with an independent UTC calendar for 1900-2100', () => {
  const base = Date.UTC(1900, 0, 1);
  let checked = 0;
  for (let n = 0; n <= 200 * 366; n += 1) {
    const expected = new Date(base + n * 86_400_000).toISOString().slice(0, 10); // pure UTC dates
    assert.equal(addLisbonDays(d('1900-01-01'), n), expected);
    checked += 1;
  }
  assert.ok(checked > 70000);
  assert.equal(addLisbonDays(d('2030-03-01'), -1), '2030-02-28');
  assert.equal(addLisbonDays(d('2030-12-31'), 1), '2031-01-01');
});
test('addLisbonDays rejects fractional days', () => {
  assert.throws(() => addLisbonDays(d('2030-01-01'), 1.5), RangeError);
});

console.log('\ndaysUntilExpiry / evaluateExpiryReminder (instants -> Lisbon dates)');
test('same Lisbon day is 0 even when the UTC dates differ', () => {
  // 23:30Z on the 15th is already the 16th in Lisbon summer time.
  assert.equal(daysUntilExpiry(at('2030-07-16T10:00:00Z'), at('2030-07-15T23:30:00Z')), 0);
});
test('expiry just after Lisbon midnight is 1 day away from the evening before', () => {
  assert.equal(daysUntilExpiry(at('2030-07-15T23:30:00Z'), at('2030-07-15T12:00:00Z')), 1);
});
test('time of day on the expiry date does not matter', () => {
  const now = at('2030-01-10T12:00:00Z');
  assert.equal(daysUntilExpiry(at('2030-01-20T00:00:00Z'), now), 10);
  assert.equal(daysUntilExpiry(at('2030-01-20T23:59:59.999Z'), now), 10);
});
test('across the spring DST change the count follows Lisbon dates, not elapsed hours', () => {
  // Lisbon: 2030-03-30 -> 2030-04-01 is 2 days, though only 1.96 days (47 h) elapse.
  assert.equal(daysUntilExpiry(at('2030-03-31T23:30:00Z'), at('2030-03-30T12:00:00Z')), 2);
});
test('an already-passed expiry is negative', () => {
  assert.equal(daysUntilExpiry(at('2030-01-09T23:59:59Z'), at('2030-01-10T00:00:00Z')), -1);
});
test('evaluateExpiryReminder combines date, days and milestone', () => {
  const result = evaluateExpiryReminder(at('2030-07-25T20:00:00Z'), at('2030-07-15T08:00:00Z'));
  assert.deepEqual(result, {
    expiryDate: '2030-07-25',
    today: '2030-07-15',
    daysRemaining: 10,
    milestone: 15,
  });
});

console.log('\nMilestone selection');
const MILESTONE_CASES: Array<[number, number | null]> = [
  [45, null],
  [31, null],
  [30, 30],
  [29, 30],
  [20, 30],
  [16, 30],
  [15, 15],
  [14, 15],
  [10, 15],
  [8, 15],
  [7, 7],
  [6, 7],
  [3, 7],
  [2, 7],
  [1, 1],
  [0, 0],
  [-1, null],
  [-30, null],
  [1000, null],
];
for (const [days, expected] of MILESTONE_CASES) {
  test(`${days} day(s) remaining -> ${expected === null ? 'none' : `milestone ${expected}`}`, () => {
    assert.equal(getReminderMilestone(days), expected);
  });
}
test('milestones are exactly 30, 15, 7, 1, 0 and each exact value maps to itself', () => {
  assert.deepEqual(
    [...EXPIRY_REMINDER_MILESTONES].sort((a, b) => b - a),
    [30, 15, 7, 1, 0],
  );
  for (const milestone of EXPIRY_REMINDER_MILESTONES) {
    assert.equal(getReminderMilestone(milestone), milestone);
  }
});
test('exactly one milestone per value 0..30 and it never decreases as the expiry nears', () => {
  let previous = Infinity;
  for (let days = 30; days >= 0; days -= 1) {
    const milestone = getReminderMilestone(days);
    assert.notEqual(milestone, null);
    assert.ok((milestone as number) >= days);
    assert.ok((milestone as number) <= previous);
    previous = milestone as number;
  }
});
test('non-integer or non-finite day counts are rejected, not rounded', () => {
  for (const bad of [1.5, NaN, Infinity, -0.5]) {
    assert.throws(() => getReminderMilestone(bad), RangeError, String(bad));
  }
});

console.log('\nDelivery window (08:00 inclusive - 21:00 exclusive, Lisbon)');
const WINDOW_CASES: Array<[string, string, boolean]> = [
  ['summer 07:59 (06:59Z)', '2030-07-15T06:59:00Z', false],
  ['summer 07:59:59.999', '2030-07-15T06:59:59.999Z', false],
  ['summer 08:00 (07:00Z)', '2030-07-15T07:00:00Z', true],
  ['summer 20:59 (19:59Z)', '2030-07-15T19:59:00Z', true],
  ['summer 20:59:59.999', '2030-07-15T19:59:59.999Z', true],
  ['summer 21:00 (20:00Z)', '2030-07-15T20:00:00Z', false],
  ['winter 07:59 (07:59Z)', '2030-01-15T07:59:00Z', false],
  ['winter 08:00 (08:00Z)', '2030-01-15T08:00:00Z', true],
  ['winter 20:59 (20:59Z)', '2030-01-15T20:59:00Z', true],
  ['winter 21:00 (21:00Z)', '2030-01-15T21:00:00Z', false],
  ['midnight', '2030-01-15T00:00:00Z', false],
  ['noon', '2030-01-15T12:00:00Z', true],
  ['spring DST day 07:59:59 (06:59:59Z)', '2030-03-31T06:59:59Z', false],
  ['spring DST day 08:00 (07:00Z)', '2030-03-31T07:00:00Z', true],
  ['spring DST day 21:00 (20:00Z)', '2030-03-31T20:00:00Z', false],
  ['autumn DST day 07:59:59 (07:59:59Z)', '2030-10-27T07:59:59Z', false],
  ['autumn DST day 08:00 (08:00Z)', '2030-10-27T08:00:00Z', true],
  ['autumn DST day 20:59:59 (20:59:59Z)', '2030-10-27T20:59:59Z', true],
  ['autumn DST day 21:00 (21:00Z)', '2030-10-27T21:00:00Z', false],
];
for (const [name, iso, expected] of WINDOW_CASES) {
  test(`${name} is ${expected ? 'inside' : 'outside'}`, () => {
    assert.equal(isInsideDeliveryWindow(at(iso)), expected);
  });
}

console.log('\nNext delivery time');
const NEXT_CASES: Array<[string, string, string]> = [
  ['inside the window: unchanged', '2030-07-15T12:34:56.789Z', '2030-07-15T12:34:56.789Z'],
  ['exactly 08:00 summer: unchanged', '2030-07-15T07:00:00Z', '2030-07-15T07:00:00Z'],
  ['before 08:00 summer -> 08:00 same day', '2030-07-15T05:00:00Z', '2030-07-15T07:00:00Z'],
  ['07:59:59.999 summer -> 08:00 same day', '2030-07-15T06:59:59.999Z', '2030-07-15T07:00:00Z'],
  ['exactly 21:00 summer -> 08:00 next day', '2030-07-15T20:00:00Z', '2030-07-16T07:00:00Z'],
  [
    'after Lisbon midnight (23:30Z summer) -> 08:00 that Lisbon day',
    '2030-07-15T23:30:00Z',
    '2030-07-16T07:00:00Z',
  ],
  ['after 21:00 winter -> 08:00 next day', '2030-01-15T22:00:00Z', '2030-01-16T08:00:00Z'],
  ['before 08:00 winter -> 08:00 same day', '2030-01-15T03:00:00Z', '2030-01-15T08:00:00Z'],
  [
    'evening before spring DST -> 08:00 WEST (07:00Z)',
    '2030-03-30T22:00:00Z',
    '2030-03-31T07:00:00Z',
  ],
  ['night of spring DST (00:30 WET) -> 08:00 WEST', '2030-03-31T00:30:00Z', '2030-03-31T07:00:00Z'],
  [
    'evening of spring DST (21:30 WEST) -> 08:00 next day',
    '2030-03-31T20:30:00Z',
    '2030-04-01T07:00:00Z',
  ],
  [
    'evening before autumn DST (21:30 WEST) -> 08:00 WET (08:00Z)',
    '2030-10-26T20:30:00Z',
    '2030-10-27T08:00:00Z',
  ],
  ['night of autumn DST (01:30 WEST) -> 08:00 WET', '2030-10-27T00:30:00Z', '2030-10-27T08:00:00Z'],
  [
    'evening of autumn DST (21:30 WET) -> 08:00 next day',
    '2030-10-27T21:30:00Z',
    '2030-10-28T08:00:00Z',
  ],
  ['year boundary', '2030-12-31T22:00:00Z', '2031-01-01T08:00:00Z'],
];
for (const [name, input, expected] of NEXT_CASES) {
  test(name, () => {
    assert.equal(getNextDeliveryTime(at(input)).toISOString(), at(expected).toISOString());
  });
}
test('returns a new Date and never mutates the input', () => {
  const input = at('2030-07-15T12:00:00Z');
  const output = getNextDeliveryTime(input);
  assert.notEqual(output, input);
  assert.equal(input.toISOString(), '2030-07-15T12:00:00.000Z');
});
test('sweep of 2030 every 15 min: result is inside the window, never earlier, and the earliest such instant', () => {
  const step = 15 * 60_000;
  const start = Date.UTC(2030, 0, 1);
  const end = Date.UTC(2031, 0, 1);
  let outside = 0;
  for (let t = start; t < end; t += step) {
    const input = new Date(t);
    const next = getNextDeliveryTime(input);
    assert.ok(isInsideDeliveryWindow(next), `${input.toISOString()} -> ${next.toISOString()}`);
    assert.ok(next.getTime() >= t);
    if (isInsideDeliveryWindow(input)) {
      assert.equal(next.getTime(), t);
    } else {
      outside += 1;
      const local = toLisbonDateTime(next);
      assert.deepEqual([local.hour, local.minute, local.second], [8, 0, 0], next.toISOString());
      assert.ok(
        !isInsideDeliveryWindow(new Date(next.getTime() - 1)),
        'must be the first instant of the window',
      );
      assert.ok(next.getTime() - t <= 16 * 3_600_000);
    }
  }
  assert.ok(outside > 10000);
});

console.log('\nLisbon day start and the reminder query window (Step 5.3)');
const DAY_START_CASES: Array<[string, string]> = [
  ['2030-01-15', '2030-01-15T00:00:00.000Z'], // winter: UTC+0
  ['2030-07-15', '2030-07-14T23:00:00.000Z'], // summer: UTC+1
  ['2030-03-31', '2030-03-31T00:00:00.000Z'], // spring DST day starts in winter time
  ['2030-04-01', '2030-03-31T23:00:00.000Z'], // the day after starts in summer time
  ['2030-10-27', '2030-10-26T23:00:00.000Z'], // autumn DST day starts in summer time
  ['2030-10-28', '2030-10-28T00:00:00.000Z'], // the day after starts in winter time
];
for (const [date, expected] of DAY_START_CASES) {
  test(`getLisbonDayStart(${date}) = ${expected}`, () => {
    assert.equal(getLisbonDayStart(d(date)).toISOString(), expected);
  });
}
test('getLisbonDayStart round-trips for every day of 2029-2031 (starts at 00:00:00, 1 ms earlier is the day before)', () => {
  let date = d('2029-01-01');
  for (let n = 0; n < 3 * 366; n += 1) {
    const start = getLisbonDayStart(date);
    assert.equal(lisbon(start.toISOString()), `${date} 00:00:00`);
    assert.equal(toLisbonDate(new Date(start.getTime() - 1)), addLisbonDays(date, -1));
    date = addLisbonDays(date, 1);
  }
});
test('the window is [start of Lisbon today, start of Lisbon today + 31)', () => {
  const window = getReminderExpiryWindow(at('2030-07-15T12:00:00Z'));
  assert.equal(window.from.toISOString(), '2030-07-14T23:00:00.000Z'); // 2030-07-15 00:00 Lisbon
  assert.equal(window.to.toISOString(), '2030-08-14T23:00:00.000Z'); // 2030-08-15 00:00 Lisbon
});
test('the window follows the Lisbon date of now, not the UTC date', () => {
  // 23:30Z on the 15th is already the 16th in Lisbon summer time.
  const window = getReminderExpiryWindow(at('2030-07-15T23:30:00Z'));
  assert.equal(window.from.toISOString(), '2030-07-15T23:00:00.000Z');
});
test('the window contains exactly the instants whose Lisbon date is today..today+30', () => {
  for (const nowIso of [
    '2030-01-10T12:00:00Z',
    '2030-03-01T12:00:00Z',
    '2030-03-30T12:00:00Z',
    '2030-09-27T12:00:00Z',
    '2030-10-26T12:00:00Z',
    '2030-12-20T23:59:59Z',
  ]) {
    const now = at(nowIso);
    const { from, to } = getReminderExpiryWindow(now);
    const today = getLisbonToday(now);
    for (const t of [from.getTime() - 1, from.getTime(), to.getTime() - 1, to.getTime()]) {
      const days = calendarDaysBetween(today, toLisbonDate(new Date(t)));
      const inside = t >= from.getTime() && t < to.getTime();
      assert.equal(inside, days >= 0 && days <= 30, `${nowIso} @ ${new Date(t).toISOString()}`);
    }
  }
});

console.log('\nbuildExpiryCandidate (Step 5.3, pure)');
const RECORD = {
  sourceType: 'DRIVER_DOCUMENT',
  ownerId: 'owner-1',
  documentKind: 'DRIVING_LICENCE',
  sourceRowId: 'row-1',
} as const;
const candidateAt = (expiry: string, now: string) =>
  buildExpiryCandidate({ ...RECORD, expiryInstant: at(expiry) }, at(now));
test('a candidate carries the normalized fields and nothing else', () => {
  const candidate = candidateAt('2030-07-25T20:00:00Z', '2030-07-15T08:00:00Z');
  assert.deepEqual(candidate, {
    sourceType: 'DRIVER_DOCUMENT',
    ownerId: 'owner-1',
    documentKind: 'DRIVING_LICENCE',
    expiryInstant: at('2030-07-25T20:00:00Z'),
    expiryLocalDate: '2030-07-25',
    sourceRowId: 'row-1',
    milestone: 15,
    daysRemaining: 10,
  });
});
test('the Lisbon expiry date, not the UTC date, identifies the candidate', () => {
  const candidate = candidateAt('2030-07-25T23:30:00Z', '2030-07-15T08:00:00Z');
  assert.equal(candidate?.expiryLocalDate, '2030-07-26');
  assert.equal(candidate?.daysRemaining, 11);
});
test('past and beyond-30-day expiries produce no candidate; 30 and 0 days do', () => {
  assert.equal(candidateAt('2030-07-14T22:59:59Z', '2030-07-15T08:00:00Z'), null);
  assert.equal(candidateAt('2030-08-14T23:00:00Z', '2030-07-15T08:00:00Z'), null);
  assert.equal(candidateAt('2030-08-14T22:59:59Z', '2030-07-15T08:00:00Z')?.milestone, 30);
  assert.equal(candidateAt('2030-07-15T03:00:00Z', '2030-07-15T08:00:00Z')?.milestone, 0);
});
test('a null sourceRowId (Operator licence) is preserved', () => {
  const candidate = buildExpiryCandidate(
    {
      ...RECORD,
      sourceType: 'OPERATOR_LICENCE',
      documentKind: 'IMT_LICENCE',
      sourceRowId: null,
      expiryInstant: at('2030-07-16T10:00:00Z'),
    },
    at('2030-07-15T08:00:00Z'),
  );
  assert.equal(candidate?.sourceRowId, null);
  assert.equal(candidate?.milestone, 1);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length > 0) {
  console.error(`Failed: ${failures.join('; ')}`);
  process.exit(1);
}
