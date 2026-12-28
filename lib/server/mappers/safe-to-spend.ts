// safe_to_spend_schedule's jsonb -> lib/core's Safe to Spend inputs (M7-B04).
//
// MAY BE IMPORTED BY: lib/server/**.
//
// Parsed, not cast: a shape the code does not expect throws here rather than
// becoming a plausible wrong figure.

import { z } from 'zod';

import type { PlannedSavingsContribution } from '@/lib/core/goals';
import {
  SUPPORTED_CURRENCIES,
  type SupportedCurrency,
} from '@/lib/core/money/currency';
import type { ScheduledItem } from '@/lib/core/safe-to-spend';
import type { Json } from '@/types/database';

/** A jsonb amount: numeric in Postgres, a safe integer here or an error. */
export const minor = z
  .union([z.number(), z.string()])
  .transform((v) => Number(v))
  .refine(Number.isSafeInteger, 'amount is not a safe integer');
const currency = z.enum(SUPPORTED_CURRENCIES);

const scheduleSchema = z.object({
  scheduled: z.array(
    z.object({
      id: z.uuid(),
      occurred_on: z.iso.date(),
      amount_minor: minor,
      currency,
      description: z.string().nullable(),
      category_name: z.string().nullable(),
      to_account_name: z.string().nullable(),
      direction: z.enum(['in', 'out']),
      is_debt_payment: z.boolean(),
    }),
  ),
  received_income: z.array(z.object({ currency, amount_minor: minor })),
  contributions: z.array(
    z.object({
      id: z.uuid(),
      goal_id: z.uuid(),
      amount_minor: minor,
      moved_minor: minor,
      currency,
      occurred_on: z.iso.date(),
    }),
  ),
});

type ScheduledRow = z.output<typeof scheduleSchema>['scheduled'][number];

export interface SafeToSpendSchedule {
  readonly scheduled: readonly (ScheduledItem & {
    readonly currency: SupportedCurrency;
  })[];
  /** One sum per currency. */
  readonly receivedIncome: readonly {
    readonly currency: SupportedCurrency;
    readonly amountMinor: number;
  }[];
  /**
   * Contributions dated this month or later, by goal. One whose transaction
   * moved only part of it is two entries: the part that moved and the rest.
   */
  readonly contributions: ReadonlyMap<
    string,
    readonly PlannedSavingsContribution[]
  >;
}

/**
 * What a scheduled line is called: the user's words, else what it is. Shared
 * with the timeline, so one bill has one name on both.
 */
export function scheduledLabel(
  row: Pick<
    ScheduledRow,
    'description' | 'to_account_name' | 'category_name' | 'direction'
  >,
): string {
  const description = row.description?.trim();
  if (description) return description;
  if (row.to_account_name !== null) return `Transfer to ${row.to_account_name}`;
  return (
    row.category_name ??
    (row.direction === 'in' ? 'Scheduled income' : 'Scheduled expense')
  );
}

export function toSafeToSpendSchedule(
  json: Json,
  today: string,
): SafeToSpendSchedule {
  const parsed = scheduleSchema.parse(json);

  const contributions = new Map<string, PlannedSavingsContribution[]>();
  for (const row of parsed.contributions) {
    const list = contributions.get(row.goal_id) ?? [];
    for (const [amountMinor, moved] of [
      [row.moved_minor, true],
      [row.amount_minor - row.moved_minor, false],
    ] as const) {
      if (amountMinor === 0) continue;
      list.push({
        id: row.id,
        amountMinor,
        currency: row.currency,
        occurredOn: row.occurred_on,
        chargedAsScheduled: moved && row.occurred_on > today,
        movedNoMoney: !moved,
      });
    }
    contributions.set(row.goal_id, list);
  }

  return {
    scheduled: parsed.scheduled.map((row) => ({
      id: row.id,
      label: scheduledLabel(row),
      date: row.occurred_on,
      amountMinor: row.amount_minor,
      currency: row.currency,
      direction: row.direction,
      isDebtPayment: row.is_debt_payment,
      sourceKind: 'transaction',
    })),
    receivedIncome: parsed.received_income.map((row) => ({
      currency: row.currency,
      amountMinor: row.amount_minor,
    })),
    contributions,
  };
}
