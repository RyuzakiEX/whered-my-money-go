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
  horizonDays,
  unfilteredHref,
}: {
  /** Unfiltered. */
  forecast: TimelineResult;
  /** Whether the list beside it is filtered. */
  filtered: boolean;
  horizonDays: number;
  /** This horizon without a filter: where every event has a row. */
  unfilteredHref: string;
}) {
  // What the forecast can vouch for: a longer horizon may say otherwise, and a
  // cut list has only the days it shows.
  const last = forecast.days.at(-1);
  const span = !forecast.truncated
    ? `in the next ${String(horizonDays)} days`
    : last
      ? `up to ${formatCalendarDate(last.date)}`
      : null;
  const scope = filtered ? (
    <p className="text-sm text-muted-foreground">
      This is about your full forecast, not only what the filter shows.
    </p>
  ) : null;
  if (forecast.shortfallDate === null) {
    return forecast.days.length === 0 || span === null ? null : (
      <div className="flex flex-col gap-1">
        <p>
          <Covered forecast={forecast} span={span} />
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
        span={span}
        unfilteredHref={unfilteredHref}
      />
      {scope}
    </section>
  );
}

function Shortfall({
  forecast,
  date,
  span,
  unfilteredHref,
}: {
  forecast: TimelineResult;
  date: string;
  /** Null for a cut list with no day left: nothing ahead is known. */
  span: string | null;
  unfilteredHref: string;
}) {
  const { currency, horizon, minProjectedBalanceMinor } = forecast;
  const already = forecast.openingBalanceMinor < 0;
  const lowestOn = forecast.minProjectedBalanceDate;
  const payment = paymentToReconsider(forecast);
  // "By then" follows the day just named; when that is a later low point, the
  // sentence has to name the day it means.
  const by = already
    ? span
    : lowestOn === date
      ? 'by then'
      : `up to ${formatCalendarDate(date)}`;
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
        {forecast.truncated && span
          ? ` Only the days ${span} are counted.`
          : null}
      </p>
      {payment ? (
        <p>
          The biggest payment {by} is{' '}
          <Link href={paymentHref(payment, unfilteredHref)} className={LINK}>
            {payment.label}
          </Link>
          , {formatMoney(payment.amountMinor, currency)} on{' '}
          {formatCalendarDate(payment.date)}. Take a look, in case it can wait.
        </p>
      ) : (
        <p>
          {span
            ? `No payments are due ${span}.`
            : 'There’s too much coming up to check all of it.'}{' '}
          <Link href="/accounts" className={LINK}>
            Check your accounts
          </Link>
          , in case a balance needs updating.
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

function Covered({
  forecast,
  span,
}: {
  forecast: TimelineResult;
  span: string;
}) {
  const { minProjectedBalanceMinor: lowest, currency, horizon } = forecast;
  const on =
    forecast.minProjectedBalanceDate === horizon.from
      ? 'today'
      : `on ${formatCalendarDate(forecast.minProjectedBalanceDate)}`;
  if (lowest === 0) {
    return `Everything ${span} is covered, with nothing to spare ${on}.`;
  }
  return `Good news: future-you still has money. ${span.replace(/^./, (c) => c.toUpperCase())}, the lowest your balance gets is ${formatMoney(lowest, currency)}, ${on}.`;
}
