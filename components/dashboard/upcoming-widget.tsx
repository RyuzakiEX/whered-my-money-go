// The dashboard's upcoming expenses (M8-F05), in the slot M4-F05 reserved:
// the next few payments going out, and a shortfall if one is coming. Income
// stays on the timeline: upcoming expenses are outflows
// (docs/product/glossary.md). Every figure arrives computed (getTimeline);
// this only formats.

import Link from 'next/link';
import type { ReactNode } from 'react';

import { RecordPaymentButton } from '@/components/recurring/record-payment-button';
import { ConvertedNote } from '@/components/money/converted-note';
import {
  shortfallDetail,
  shortfallTitle,
} from '@/components/timeline/timeline-outlook';
import {
  upcomingPayments,
  type DashboardUpcoming,
  type RecordableEvents,
  type TimelineResult,
} from '@/lib/core/timeline';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import { DEFAULT_HORIZON } from '@/lib/validation/timeline-params';

/** How many payments the widget shows before "more on the timeline". */
export const UPCOMING_WIDGET_LIMIT = 5;

const WHY_NOT: Record<Exclude<DashboardUpcoming['kind'], 'ready'>, string> = {
  no_accounts: 'Add an account, and we’ll show the bills on their way.',
  all_excluded:
    'All your accounts are left out of Safe to Spend, so there’s nothing to look ahead from.',
  unavailable:
    'Some of your money is in another currency and there are no exchange rates yet, so what’s ahead can’t be worked out.',
  error: 'What’s coming up didn’t load this time. Refresh to try again.',
};

export function UpcomingWidget({ state }: { state: DashboardUpcoming }) {
  return (
    <section
      aria-labelledby="upcoming-title"
      className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3">
        <h2 id="upcoming-title" className="text-lg font-semibold">
          Upcoming expenses
        </h2>
        {state.kind === 'ready' ? (
          <Link
            href="/timeline"
            className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          >
            See the timeline
          </Link>
        ) : null}
      </div>
      {state.kind === 'ready' ? (
        <>
          <Ahead result={state.result} recordable={state.recordable} />
          {state.convertedAt ? (
            <ConvertedNote
              rateDate={state.convertedAt}
              currency={state.result.currency}
            />
          ) : null}
        </>
      ) : (
        <p className="text-muted-foreground">{WHY_NOT[state.kind]}</p>
      )}
    </section>
  );
}

function Ahead({
  result,
  recordable,
}: {
  result: TimelineResult;
  recordable: RecordableEvents;
}) {
  const { currency, shortfallDate, truncated } = result;
  const lastDay = result.days.at(-1);
  const { shown, more } = upcomingPayments(result, UPCOMING_WIDGET_LIMIT);
  return (
    <>
      {shortfallDate ? (
        <div
          data-testid="upcoming-shortfall"
          className="flex flex-col gap-1 rounded-lg p-3 ring-1 ring-foreground/25"
        >
          <p className="font-medium">{shortfallTitle(result, shortfallDate)}</p>
          <p className="text-sm">{shortfallDetail(result, shortfallDate)}</p>
        </div>
      ) : null}
      {shown.length > 0 ? (
        <ul aria-labelledby="upcoming-title" className="flex flex-col divide-y">
          {shown.map((payment) => {
            const occurrence = recordable[payment.sourceId];
            return (
              <li
                key={payment.sourceId}
                className="flex flex-wrap items-baseline justify-between gap-x-4 py-2"
              >
                <div className="flex max-w-full min-w-0 flex-col">
                  <span className="font-medium break-words">
                    {payment.label}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {formatCalendarDate(payment.date)}
                  </span>
                </div>
                <Amount>{formatMoney(payment.amountMinor, currency)}</Amount>
                {occurrence ? (
                  <div className="flex w-full justify-end pt-1">
                    <RecordPaymentButton occurrence={occurrence} />
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : (
        <Nothing truncated={truncated} short={shortfallDate !== null} />
      )}
      {more > 0 ? (
        <p className="text-sm text-muted-foreground">
          And {more} more on the timeline.
        </p>
      ) : null}
      {truncated && lastDay ? (
        // How low the balance goes after a cut list is not known.
        <p className="text-sm text-muted-foreground">
          There’s a lot coming up, so only the days up to{' '}
          {formatCalendarDate(lastDay.date)} are counted.
        </p>
      ) : null}
    </>
  );
}

function Amount({ children }: { children: ReactNode }) {
  return (
    <span className="ml-auto font-medium text-expense tabular-nums">
      {/* U+2212, as on the timeline. */}−{children}
      <span className="sr-only">, money out</span>
    </span>
  );
}

/**
 * Cheerful only when the whole forecast is known and nothing is wrong. An
 * account left out of Safe to Spend may have bills of its own, so the line
 * says which accounts it means.
 */
function Nothing({ truncated, short }: { truncated: boolean; short: boolean }) {
  return (
    <p className="text-muted-foreground">
      {truncated
        ? 'There’s too much coming up to check all of it.'
        : short
          ? `No payments are due from your spendable accounts in the next ${String(DEFAULT_HORIZON)} days.`
          : `Nothing to pay from your spendable accounts in the next ${String(DEFAULT_HORIZON)} days. Enjoy the quiet.`}
    </p>
  );
}
