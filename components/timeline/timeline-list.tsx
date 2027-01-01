// The Money Timeline's list (M8-F01): spec §10's tree, plus the column it
// leaves out, the projected balance after each event. That column is what
// makes this a forecast rather than a calendar.
//
// Presentational: buildMoneyTimeline already ordered the events, grouped the
// days and worked out every balance. Nothing here adds up or sorts.

import { RepeatIcon } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { cn } from '@/components/ui/cn';
import type {
  TimelineDay,
  TimelineEvent,
  TimelineResult,
} from '@/lib/core/timeline';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import { timelineEventAnchor, transactionHref } from '@/lib/utils/source-links';

type Currency = TimelineResult['currency'];

export function TimelineList({ result }: { result: TimelineResult }) {
  const { currency, days, horizon, openingBalanceMinor, truncated } = result;
  const filtered = result.isFiltered;
  const last = days.at(-1);
  return (
    <div className="flex flex-col gap-4">
      {/* The spine. The nodes sit on it, so it is drawn by the list. */}
      <ol className="ml-1.5 flex flex-col gap-6 border-l pl-5">
        <Node testId="timeline-today" filled>
          <NodeHeader
            title="Today"
            detail={formatCalendarDate(horizon.from)}
            balance={
              <>
                Balance now{' '}
                <Money minor={openingBalanceMinor} currency={currency} />
              </>
            }
          />
        </Node>
        {days.map((day) => (
          <Day
            key={day.date}
            day={day}
            currency={currency}
            filtered={filtered}
          />
        ))}
      </ol>
      {truncated && last ? (
        <p role="note" className="text-sm text-muted-foreground">
          There’s a lot coming up, so this list stops at{' '}
          {formatCalendarDate(last.date)}. Anything after that isn’t shown.
        </p>
      ) : null}
    </div>
  );
}

function Day({
  day,
  currency,
  filtered,
}: {
  day: TimelineDay;
  currency: Currency;
  /** Each balance leaves something out, and has to say so. */
  filtered: boolean;
}) {
  return (
    <Node testId="timeline-day">
      <NodeHeader
        title={formatCalendarDate(day.date)}
        balance={
          <span data-testid="day-balance">
            {filtered ? 'Filtered end of day' : 'End of day'}{' '}
            <Money minor={day.endOfDayBalanceMinor} currency={currency} />
          </span>
        }
      />
      <ul className="flex flex-col divide-y">
        {day.events.map((event) => (
          <Event
            key={event.sourceId}
            event={event}
            currency={currency}
            filtered={filtered}
          />
        ))}
      </ul>
    </Node>
  );
}

function Event({
  event,
  currency,
  filtered,
}: {
  event: TimelineEvent;
  currency: Currency;
  filtered: boolean;
}) {
  const income = event.direction === 'in';
  return (
    <li
      id={timelineEventAnchor(event.sourceId)}
      data-testid="timeline-event"
      className="flex scroll-mt-20 flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2"
    >
      <div className="flex max-w-full min-w-0 flex-col">
        <span data-testid="event-label" className="font-medium break-words">
          {event.sourceKind === 'scheduled' ? (
            <Link
              href={transactionHref(event.sourceId, event.date)}
              className="inline-flex min-h-11 max-w-full items-center underline underline-offset-4"
            >
              <span className="min-w-0 break-words">{event.label}</span>
            </Link>
          ) : (
            // M8-F04 gives rules a page, and this a link to it.
            <span className="inline-flex min-h-11 max-w-full items-center">
              <span className="min-w-0 break-words">{event.label}</span>
            </span>
          )}
        </span>
        {event.sourceKind === 'recurring' ? (
          <span className="inline-flex items-center gap-1 self-start rounded-full border px-2 py-0.5 text-sm text-muted-foreground">
            <RepeatIcon aria-hidden="true" className="size-3.5" />
            Repeats
          </span>
        ) : null}
      </div>
      <div className="ml-auto flex flex-col text-right">
        <span
          data-testid="event-amount"
          className={cn(
            'font-medium tabular-nums',
            income ? 'text-income' : 'text-expense',
          )}
        >
          {/* U+2212, as in the transaction list, so it lines up with the +. */}
          {income ? '+' : '−'}
          {formatMoney(event.amountMinor, currency)}
          <span className="sr-only">
            {income ? ', money in' : ', money out'}
          </span>
        </span>
        <span
          data-testid="event-balance"
          className="text-sm text-muted-foreground"
        >
          {filtered ? 'Filtered balance' : 'Balance'}{' '}
          <Money minor={event.projectedBalanceAfterMinor} currency={currency} />
        </span>
      </div>
    </li>
  );
}

function Node({
  testId,
  filled = false,
  children,
}: {
  testId: string;
  filled?: boolean;
  children: ReactNode;
}) {
  return (
    <li data-testid={testId} className="relative flex flex-col gap-1">
      <span
        aria-hidden="true"
        className={cn(
          'absolute top-1.5 -left-[1.625rem] size-3 rounded-full border-2 border-foreground',
          filled ? 'bg-foreground' : 'bg-background',
        )}
      />
      {children}
    </li>
  );
}

function NodeHeader({
  title,
  detail,
  balance,
}: {
  title: string;
  detail?: string;
  balance: ReactNode;
}) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 className="font-semibold">{title}</h2>
        {detail ? (
          <span className="text-sm text-muted-foreground">{detail}</span>
        ) : null}
      </div>
      <span className="ml-auto text-sm text-muted-foreground">{balance}</span>
    </div>
  );
}

/** A balance: signed only when below zero, and never coloured for it. */
function Money({ minor, currency }: { minor: number; currency: Currency }) {
  return (
    <span className="font-medium text-foreground tabular-nums">
      {formatMoney(minor, currency)}
    </span>
  );
}
