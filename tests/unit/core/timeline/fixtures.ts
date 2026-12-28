import { addDays, toCalendarDate } from '@/lib/core/dates/calendar-date';
import type { TimelineInput, TimelineInputEvent } from '@/lib/core/timeline';

/** The canonical fixtures of docs/domain/money-timeline.md, transcribed. */

export function event(
  date: string,
  label: string,
  direction: 'in' | 'out',
  amountMinor: number,
  rest: Partial<TimelineInputEvent> = {},
): TimelineInputEvent {
  return {
    sourceId: `txn-${label.toLowerCase().replaceAll(' ', '-')}-${date}`,
    sourceKind: 'scheduled',
    date: toCalendarDate(date),
    label,
    amountMinor,
    direction,
    currency: 'PHP',
    accountId: 'acc-bank',
    categoryId: null,
    recurringTransactionId: null,
    ...rest,
  };
}

export const TODAY = toCalendarDate('2026-09-09');

export function input(
  events: readonly TimelineInputEvent[],
  rest: Partial<TimelineInput> = {},
): TimelineInput {
  return {
    today: TODAY,
    horizonDays: 30,
    openingBalanceMinor: 4_200_000,
    currency: 'PHP',
    events,
    ...rest,
  };
}

const S10 = [
  event('2026-09-10', 'Salary', 'in', 3_500_000),
  event('2026-09-12', 'Rent', 'out', 1_500_000),
  event('2026-09-15', 'Credit Card', 'out', 850_000),
  event('2026-09-20', 'Freelance', 'in', 1_200_000),
  event('2026-09-25', 'Internet', 'out', 180_000),
];

export const TIMELINE_FIXTURE_SPEC_S10 = input(S10);
export const TIMELINE_FIXTURE_SHUFFLED = input([...S10].reverse());
export const TIMELINE_FIXTURE_EMPTY = input([]);

export const TIMELINE_FIXTURE_SHORTFALL = input(
  [
    event('2026-09-12', 'Rent', 'out', 1_500_000),
    event('2026-09-15', 'Salary', 'in', 3_500_000),
  ],
  { openingBalanceMinor: 1_000_000 },
);

export const TIMELINE_FIXTURE_OPENING_NEGATIVE = input(
  [
    event('2026-09-12', 'Salary', 'in', 3_500_000),
    event('2026-09-15', 'Rent', 'out', 1_500_000),
  ],
  { openingBalanceMinor: -200_000 },
);

export const TIMELINE_FIXTURE_EXACT_ZERO = input(
  [event('2026-09-12', 'Rent', 'out', 1_500_000)],
  { openingBalanceMinor: 1_500_000 },
);

export const TIMELINE_FIXTURE_SAME_DAY_TIE = input(
  [
    event('2026-09-12', 'Rent', 'out', 1_500_000),
    event('2026-09-12', 'Salary', 'in', 3_500_000),
  ],
  { openingBalanceMinor: 0 },
);

export const TIMELINE_FIXTURE_ALL_INCOME = input([
  event('2026-09-12', 'Salary', 'in', 3_500_000),
  event('2026-09-20', 'Freelance', 'in', 1_200_000),
]);

export const TIMELINE_FIXTURE_FILTERED_EMPTY = input(S10, {
  filters: { accountIds: ['acc-nothing-here'] },
});

export const TIMELINE_FIXTURE_TRUNCATED = input(S10, { maxEvents: 3 });

export const TIMELINE_FIXTURE_MULTI_CROSSING = input(
  [
    event('2026-09-12', 'Rent', 'out', 1_500_000),
    event('2026-09-15', 'Salary', 'in', 3_500_000),
    event('2026-09-20', 'Tuition', 'out', 4_000_000),
  ],
  { openingBalanceMinor: 1_000_000 },
);

/** Today counts only for an occurrence: a transaction today is balance. */
export const TIMELINE_FIXTURE_HORIZON_BOUNDARY = input([
  event(TODAY, 'Netflix', 'out', 54_900, {
    sourceId: `rule-netflix:${TODAY}`,
    sourceKind: 'recurring',
    recurringTransactionId: 'rule-netflix',
  }),
  event(TODAY, 'Lunch', 'out', 25_000),
  event(addDays(TODAY, 30), 'Rent', 'out', 1_500_000),
  event(addDays(TODAY, 31), 'Too late', 'out', 1),
  event(addDays(TODAY, -1), 'Too early', 'out', 1),
]);
