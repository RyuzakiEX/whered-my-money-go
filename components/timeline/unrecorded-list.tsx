// Recurring bills and income whose day has passed with nothing recorded
// (M8-F06). Kept apart from the forecast because no balance counts them: the
// app cannot tell a bill paid but not recorded from one that was missed
// (docs/domain/recurrence.md#overdue-occurrences).

import Link from 'next/link';

import { RecordPaymentButton } from '@/components/recurring/record-payment-button';
import type { RecordableOccurrence } from '@/lib/core/recurrence';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import { recurringHref } from '@/lib/utils/source-links';

/** More than this many start folded, so the forecast stays in reach. */
const SHOWN = 3;

export function UnrecordedList({
  items,
}: {
  /** Null when they could not be read: not the same as none. */
  items: readonly RecordableOccurrence[] | null;
}) {
  if (items === null) {
    return (
      <p role="note" className="text-sm text-muted-foreground">
        We couldn’t check for bills you haven’t recorded yet. The forecast is
        fine; refresh to try again.
      </p>
    );
  }
  if (items.length === 0) return null;
  const rest = items.slice(SHOWN);
  return (
    <section
      aria-labelledby="unrecorded-title"
      className="flex flex-col gap-2 rounded-xl p-4 ring-1 ring-foreground/10"
    >
      <h2 id="unrecorded-title" className="text-lg font-semibold">
        Not recorded yet
      </h2>
      <p className="text-sm text-muted-foreground">
        These were due in the last 31 days, with no payment recorded from here.
        If one happened, record it. If you already added it as a transaction,
        leave it, or it will count twice.
      </p>
      <Items items={items.slice(0, SHOWN)} />
      {rest.length > 0 ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm underline underline-offset-4">
            Show {rest.length} more
          </summary>
          <Items items={rest} />
        </details>
      ) : null}
    </section>
  );
}

function Items({ items }: { items: readonly RecordableOccurrence[] }) {
  return (
    <ul className="flex flex-col divide-y">
      {items.map((item) => (
        <li
          key={`${item.ruleId}:${item.occurrenceOn}`}
          data-testid="unrecorded"
          className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
        >
          <div className="flex max-w-full min-w-0 flex-col">
            <Link
              href={recurringHref(item.ruleId)}
              className="inline-flex min-h-11 max-w-full items-center font-medium underline underline-offset-4"
            >
              <span className="min-w-0 break-words">{item.label}</span>
            </Link>
            <span className="text-sm text-muted-foreground">
              {item.type === 'income' ? '+' : '−'}
              {formatMoney(item.amountMinor, item.currency)}, due{' '}
              {formatCalendarDate(item.occurrenceOn)}
            </span>
          </div>
          <div className="ml-auto">
            <RecordPaymentButton occurrence={item} />
          </div>
        </li>
      ))}
    </ul>
  );
}
