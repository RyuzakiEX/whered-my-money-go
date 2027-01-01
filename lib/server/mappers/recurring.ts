// Recurring rule rows -> the recurring list's domain type (M8-F04).
//
// MAY BE IMPORTED BY: lib/server/**.
//
// The only place, with the timeline's mapper, that knows the
// `recurring_transactions` column names.

import {
  toCalendarDate,
  type CalendarDate,
} from '@/lib/core/dates/calendar-date';
import { isSupportedCurrency } from '@/lib/core/money/currency';
import {
  nextUnpaidOccurrence,
  type MaterializedActual,
} from '@/lib/core/recurrence';
import type { RecurringListItem } from '@/lib/core/types';
import { ruleLabel } from '@/lib/server/mappers/timeline';
import type { Tables } from '@/types/database';

const PAYMENTS = 'transactions!transactions_recurring_transaction_id_fkey';

/**
 * Named columns, never `*`, with what the list shows from the rows a rule
 * references, in one query. `ahead` is filtered by the query to payments of
 * occurrences from today on: the only ones that can move the next date.
 */
export const RECURRING_LIST_COLUMNS = `id, account_id, category_id, type, amount_minor, currency, description, frequency, start_on, end_on, next_on, is_active, created_at, updated_at, account:accounts(name, currency, archived_at, exclude_from_safe_to_spend), category:categories(id, name), paid:${PAYMENTS}(count), ahead:${PAYMENTS}(id, recurring_occurrence_on, occurred_on, amount_minor)`;

type RecurringRow = Omit<Tables<'recurring_transactions'>, 'user_id'> & {
  account: Pick<
    Tables<'accounts'>,
    'name' | 'currency' | 'archived_at' | 'exclude_from_safe_to_spend'
  > | null;
  category: Pick<Tables<'categories'>, 'id' | 'name'> | null;
  paid: { count: number }[];
  ahead: Pick<
    Tables<'transactions'>,
    'id' | 'recurring_occurrence_on' | 'occurred_on' | 'amount_minor'
  >[];
};

const dateOrNull = (date: string | null): CalendarDate | null =>
  date === null ? null : toCalendarDate(date);

/**
 * The database guarantees everything that throws here. Reaching one is a
 * schema bug, and it stops rather than becoming a wrong figure.
 */
export function toRecurringListItem(
  row: RecurringRow,
  today: CalendarDate,
): RecurringListItem {
  const { account, category, type } = row;
  if (type === 'transfer') throw new Error('a recurring rule is a transfer');
  if (!account) throw new Error('a recurring rule has no account');
  if (
    !isSupportedCurrency(row.currency) ||
    !isSupportedCurrency(account.currency)
  ) {
    throw new Error(`recurring rule has an unsupported currency`);
  }
  const rule = {
    id: row.id,
    accountId: row.account_id,
    categoryId: row.category_id,
    type,
    amountMinor: row.amount_minor,
    currency: row.currency,
    description: row.description,
    frequency: row.frequency,
    startOn: toCalendarDate(row.start_on),
    endOn: dateOrNull(row.end_on),
    nextOn: dateOrNull(row.next_on),
    isActive: row.is_active,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
  const payments: MaterializedActual[] = row.ahead.map((payment) => ({
    id: payment.id,
    recurringTransactionId: row.id,
    occurrenceOn: dateOrNull(payment.recurring_occurrence_on),
    date: toCalendarDate(payment.occurred_on),
    amountMinor: payment.amount_minor,
  }));
  return {
    rule,
    label: ruleLabel({
      description: row.description,
      category_name: category?.name ?? null,
      type,
    }),
    account: {
      name: account.name,
      currency: account.currency,
      archived: account.archived_at !== null,
      excludeFromSafeToSpend: account.exclude_from_safe_to_spend,
    },
    category,
    nextUnpaidOn: nextUnpaidOccurrence(rule, payments, today),
    hasPayments: (row.paid[0]?.count ?? 0) > 0,
  };
}
