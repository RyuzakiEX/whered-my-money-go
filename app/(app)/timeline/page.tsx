// The Money Timeline page (M8-F01): answers spec §31 Q6, "What bills are
// coming up?" A Server Component. Every figure comes from getTimeline (lib/core
// on the server) and arrives computed; components only format and lay out.
//
// The horizon and filters live in the URL (M8-F02): this page reads them,
// validates them, and asks the server for that view. The verdict at the top
// (M8-F03) is always about the whole forecast, filtered or not.

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { ProjectedBalanceChart } from '@/components/charts/projected-balance-chart';
import { ConvertedNote } from '@/components/money/converted-note';
import { TimelineControls } from '@/components/timeline/timeline-controls';
import { TimelineList } from '@/components/timeline/timeline-list';
import { UnrecordedList } from '@/components/timeline/unrecorded-list';
import { TimelineOutlook } from '@/components/timeline/timeline-outlook';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import type { RecordableOccurrence } from '@/lib/core/recurrence';
import { balanceSeries, type TimelineResult } from '@/lib/core/timeline';
import { listAccounts } from '@/lib/server/queries/accounts';
import { listCategories } from '@/lib/server/queries/categories';
import { getProfile } from '@/lib/server/queries/profile';
import { countedAccounts } from '@/lib/server/queries/safe-to-spend';
import {
  getTimeline,
  getUnrecorded,
  type TimelineView,
} from '@/lib/server/queries/timeline';
import type { SearchParams } from '@/lib/validation/search-params';
import {
  keepOffered,
  parseTimelineParams,
  timelineParamsToSearch,
  toTimelineFilters,
  type TimelineParams,
} from '@/lib/validation/timeline-params';

export const metadata: Metadata = { title: 'Timeline' };

const LINK =
  'inline-flex min-h-11 items-center self-start underline underline-offset-4';

export default async function TimelinePage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const profile = await getProfile();
  if (!profile) redirect('/auth/signout');
  const [asked, accounts, categories] = await Promise.all([
    searchParams.then(parseTimelineParams),
    listAccounts(),
    listCategories(),
  ]);
  // Only these can have anything on the timeline.
  const { counted } = countedAccounts(accounts);
  const params = keepOffered(asked, counted, categories);
  const [view, unrecorded] = await Promise.all([
    viewOrUnavailable(params),
    getUnrecorded(),
  ]);
  // The same read, unfiltered: getTimelineInput is cached for the request.
  const whole =
    view === null || view === 'unavailable' || !view.result.isFiltered
      ? view
      : await viewOrUnavailable({ horizon: params.horizon });
  if (view === null || whole === null) redirect('/auth/signout');

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
          Timeline
        </h1>
        <p className="text-muted-foreground">
          What’s coming in and going out over the next {params.horizon} days,
          and what each one leaves you with.
        </p>
        <Link href="/settings/recurring" className={LINK}>
          Manage recurring
        </Link>
      </div>
      {view === 'unavailable' || whole === 'unavailable' ? (
        <>
          <Message title="Figures unavailable">
            <p className="text-muted-foreground">
              Some of your money is in a different currency from your profile’s
              ({profile.currency}), and there are no exchange rates yet to
              convert it, so these balances can’t be worked out correctly.
            </p>
            <Link href="/settings/profile" className={LINK}>
              Check your currency
            </Link>
          </Message>
          {/* In their own currencies, so these need no rate. */}
          <UnrecordedList items={unrecorded} />
        </>
      ) : (
        <Forecast
          view={view}
          whole={whole.result}
          unrecorded={unrecorded}
          params={params}
          controls={
            <TimelineControls
              params={params}
              accounts={counted.map(({ id, name }) => ({ id, name }))}
              categories={categories.map(({ id, name, type }) => ({
                id,
                name,
                type,
              }))}
            />
          }
        />
      )}
    </div>
  );
}

function Forecast({
  view,
  whole,
  unrecorded,
  params,
  controls,
}: {
  view: TimelineView;
  /** The forecast without the filters. */
  whole: TimelineResult;
  unrecorded: readonly RecordableOccurrence[] | null;
  params: TimelineParams;
  controls: ReactNode;
}) {
  const { result, accounts, convertedAt } = view;
  if (accounts !== 'counted') {
    return (
      <Message
        title={accounts === 'none' ? 'No accounts yet' : 'Nothing to count'}
      >
        <p className="text-muted-foreground">
          {accounts === 'none'
            ? 'Add an account and we’ll show what’s ahead for your money.'
            : 'All your accounts are left out of Safe to Spend, so there’s no balance to look ahead from. Edit an account to include it.'}
        </p>
        <Link href="/accounts" className={LINK}>
          Go to accounts
        </Link>
      </Message>
    );
  }
  const unfilteredHref = `/timeline${timelineParamsToSearch({ horizon: params.horizon })}`;
  return (
    <>
      <TimelineOutlook
        forecast={whole}
        filtered={result.isFiltered}
        horizonDays={params.horizon}
      />
      <UnrecordedList items={unrecorded} />
      {controls}
      {result.isFiltered ? (
        <p role="note" className="rounded-lg bg-muted px-3 py-2 text-sm">
          <strong className="font-medium">Filtered view.</strong> Only some of
          what’s coming is counted, so this isn’t your full forecast. It still
          starts from the total of all the accounts you count.
        </p>
      ) : null}
      {convertedAt ? (
        <ConvertedNote rateDate={convertedAt} currency={result.currency} />
      ) : null}
      {result.days.length > 0 ? (
        <ProjectedBalanceChart
          points={balanceSeries(result)}
          currency={result.currency}
          filtered={result.isFiltered}
        />
      ) : null}
      <TimelineList result={result} recordable={view.recordable} />
      {result.days.length > 0 ? null : result.isFiltered ? (
        <Message title="No matches">
          <p className="text-muted-foreground">
            {result.truncated
              ? 'There’s too much coming up to check all of it, and nothing in the part we could check fits these filters.'
              : `Nothing in your next ${String(params.horizon)} days fits these filters.`}{' '}
            Loosen one, or{' '}
            <Link
              href={unfilteredHref}
              className="font-medium text-foreground underline underline-offset-4"
            >
              clear them all
            </Link>
            .
          </p>
        </Message>
      ) : (
        <Message title="Nothing coming up">
          <p className="text-muted-foreground">
            Your next {params.horizon} days are wide open. Add a transaction
            with a future date, like a bill or your next payday, and it’ll show
            up here.
          </p>
        </Message>
      )}
    </>
  );
}

function Message({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section
      aria-labelledby="timeline-message"
      className="flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10"
    >
      <h2 id="timeline-message" className="text-lg font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

/**
 * The view; null without a session or profile; 'unavailable' when an amount
 * needs an exchange rate and none is stored: no forecast rather than a wrong
 * one. Anything else still throws.
 */
async function viewOrUnavailable(
  params: TimelineParams,
): Promise<TimelineView | 'unavailable' | null> {
  try {
    return await getTimeline(params.horizon, toTimelineFilters(params));
  } catch (error) {
    if (!(error instanceof MixedCurrencyError)) throw error;
    return 'unavailable';
  }
}
