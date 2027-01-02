import { addDays, toCalendarDate } from '@/lib/core/dates/calendar-date';
import type { DemoData } from '@/scripts/seed-demo/generate.mjs';

/**
 * The demo seed's recurring rules as rows, and what they still owe, worked out
 * by day of the month rather than by lib/core (M8-B11).
 */

/** A rule as the table takes it, and how to find its row again. */
export function demoRuleRows(
  data: DemoData,
  userId: string,
  accountIds: ReadonlyMap<string, string>,
) {
  return data.rules.map((rule) => ({
    user_id: userId,
    account_id: accountIds.get(rule.account) ?? '',
    type: rule.type,
    amount_minor: rule.amountMinor,
    currency: 'PHP',
    description: rule.description,
    frequency: rule.frequency,
    start_on: rule.startOn,
    next_on: rule.nextOn,
  }));
}

/** Rule keys to row ids: no two rules share a name and a start date. */
export function demoRuleIds(
  data: DemoData,
  rows: readonly { id: string; description: string | null; start_on: string }[],
): ReadonlyMap<string, string> {
  return new Map(
    data.rules.map((rule) => [
      rule.key,
      rows.find(
        (row) =>
          row.description === rule.description && row.start_on === rule.startOn,
      )?.id ?? '',
    ]),
  );
}

/** Every unpaid date after `today` up to `until`, with its signed amount. */
export function demoDue(data: DemoData, today: string, until: string) {
  const due: { date: string; signedMinor: number; onCard: boolean }[] = [];
  const nextMonth = addDays(toCalendarDate(`${today.slice(0, 7)}-01`), 32);
  for (
    let date = addDays(toCalendarDate(today), 1);
    date <= until;
    date = addDays(date, 1)
  ) {
    const day = Number(date.slice(8));
    const isLast = addDays(date, 1).slice(8) === '01';
    const owed = {
      'payday-mid': day === 15,
      'payday-end': isLast,
      // Next month's is paid early.
      rent: day === 1 && date.slice(0, 7) !== nextMonth.slice(0, 7),
      internet: day === 5,
      streaming: day === 8,
    };
    for (const rule of data.rules) {
      if (!owed[rule.key as keyof typeof owed]) continue;
      due.push({
        date,
        signedMinor:
          rule.type === 'income' ? rule.amountMinor : -rule.amountMinor,
        onCard: rule.account === 'card',
      });
    }
  }
  return due;
}
