// The verdict above the timeline (M8-F03): when the balance goes below zero,
// by how much, and what to look at; or one quiet line when it does not. Bad
// news is said once, without alarm, and always with a next step
// (docs/architecture/frontend-architecture.md#the-rule-that-matters-most).
//
// Always about the whole forecast: a filter would invent shortfalls by hiding
// the income, or hide a real one.

import Link from 'next/link';

import {
  paymentToReconsider,
  type TimelineEvent,
  type TimelineResult,
} from '@/lib/core/timeline';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import { timelineEventAnchor, transactionHref } from '@/lib/utils/source-links';

const LINK = 'font-medium break-words underline underline-offset-4';

export function TimelineOutlook({
  forecast,
  filtered,
  unfilteredHref,
}: {
  /** Unfiltered. */
  forecast: TimelineResult;
  /** Whether the list beside it is filtered. */
  filtered: boolean;
  /** This horizon without a filter: where every event has a row. */
  unfilteredHref: string;
}) {
  const scope = filtered ? (
    <p className="text-sm text-muted-foreground">
      This counts everything coming up, not only what the filter shows.
    </p>
  ) : null;
  if (forecast.shortfallDate === null) {
    return forecast.days.length === 0 ? null : (
      <div className="flex flex-col gap-1">
        <p>
          <Covered forecast={forecast} />
        </p>
        {scope}
      </div>
    );
  }
  return (
    <section
      aria-labelledby="timeline-shortfall"
      className="flex flex-col gap-2 rounded-xl p-4 ring-1 ring-foreground/25"
    >
      <Shortfall
        forecast={forecast}
        date={forecast.shortfallDate}
        unfilteredHref={unfilteredHref}
      />
      {scope}
    </section>
  );
}

function Shortfall({
  forecast,
  date,
  unfilteredHref,
}: {
  forecast: TimelineResult;
  date: string;
  unfilteredHref: string;
}) {
  const { currency, horizon, minProjectedBalanceMinor } = forecast;
  const already = forecast.openingBalanceMinor < 0;
  const lowestOn = forecast.minProjectedBalanceDate;
  const payment = paymentToReconsider(forecast);
  const last = forecast.days.at(-1);
  // The sentence says "short", so the figure carries no minus sign.
  const short = (minor: number) => formatMoney(Math.abs(minor), currency);
  return (
    <>
      <h2 id="timeline-shortfall" className="text-lg font-semibold">
        {already
          ? 'Your balance is below zero today'
          : `Your balance is set to go below zero ${
              date === horizon.from ? 'today' : `on ${formatCalendarDate(date)}`
            }`}
      </h2>
      <p>
        {already
          ? `It’s ${short(forecast.openingBalanceMinor)} short now. `
          : null}
        {minProjectedBalanceMinor === forecast.openingBalanceMinor
          ? null
          : !already && lowestOn === date
            ? `It would be ${short(minProjectedBalanceMinor)} short that day.`
            : `At the lowest point, ${formatCalendarDate(lowestOn)}, it would be ${short(minProjectedBalanceMinor)} short.`}
        {forecast.truncated && last
          ? ` Only the days up to ${formatCalendarDate(last.date)} are counted.`
          : null}
      </p>
      {payment ? (
        <p>
          The biggest payment {already ? 'coming up' : 'by then'} is{' '}
          <Link href={paymentHref(payment, unfilteredHref)} className={LINK}>
            {payment.label}
          </Link>
          , {formatMoney(payment.amountMinor, currency)} on{' '}
          {formatCalendarDate(payment.date)}. Take a look, in case it can wait.
        </p>
      ) : (
        <p>
          No payments are coming up, so a balance may need updating.{' '}
          <Link href="/accounts" className={LINK}>
            Check your accounts
          </Link>
        </p>
      )}
    </>
  );
}

/** Its own row, or for a recurring one its row here: M8-F04 adds a page. */
function paymentHref(payment: TimelineEvent, unfilteredHref: string): string {
  return payment.sourceKind === 'scheduled'
    ? transactionHref(payment.sourceId, payment.date)
    : `${unfilteredHref}#${timelineEventAnchor(payment.sourceId)}`;
}

function Covered({ forecast }: { forecast: TimelineResult }) {
  const { minProjectedBalanceMinor: lowest, currency, horizon } = forecast;
  const on =
    forecast.minProjectedBalanceDate === horizon.from
      ? 'today'
      : `on ${formatCalendarDate(forecast.minProjectedBalanceDate)}`;
  // A cut list vouches only for the days it has.
  const last = forecast.truncated ? forecast.days.at(-1) : undefined;
  const until = last ? formatCalendarDate(last.date) : null;
  if (lowest === 0) {
    return `Everything ${until ? `up to ${until}` : 'coming up'} is covered, with nothing to spare ${on}.`;
  }
  return `${until ? `Up to ${until}, good` : 'Good'} news: future-you still has money. The lowest your balance gets is ${formatMoney(lowest, currency)}, ${on}.`;
}
