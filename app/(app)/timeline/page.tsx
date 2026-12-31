// The Money Timeline page (M8-F01): answers spec §31 Q6, "What bills are
// coming up?" A Server Component. Every figure comes from getTimeline (lib/core
// on the server) and arrives computed; components only format and lay out.
//
// Always 30 days ahead: M8-F02 adds the horizon selector and the filters, and
// M8-F03 the shortfall warning.

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';

import { ConvertedNote } from '@/components/money/converted-note';
import { TimelineList } from '@/components/timeline/timeline-list';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import type { TimelineHorizonDays } from '@/lib/core/timeline';
import { getProfile } from '@/lib/server/queries/profile';
import { getTimeline, type TimelineView } from '@/lib/server/queries/timeline';

export const metadata: Metadata = { title: 'Timeline' };

const HORIZON_DAYS: TimelineHorizonDays = 30;
const LINK =
  'inline-flex min-h-11 items-center self-start underline underline-offset-4';

export default async function TimelinePage() {
  const profile = await getProfile();
  if (!profile) redirect('/auth/signout');
  const view = await viewOrUnavailable();
  if (view === null) redirect('/auth/signout');

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
          Timeline
        </h1>
        <p className="text-muted-foreground">
          What’s coming in and going out over the next {HORIZON_DAYS} days, and
          what each one leaves you with.
        </p>
      </div>
      {view === 'unavailable' ? (
        <Message title="Figures unavailable">
          <p className="text-muted-foreground">
            Some of your money is in a different currency from your profile’s (
            {profile.currency}), and there are no exchange rates yet to convert
            it, so these balances can’t be worked out correctly.
          </p>
          <Link href="/settings/profile" className={LINK}>
            Check your currency
          </Link>
        </Message>
      ) : (
        <Forecast view={view} />
      )}
    </div>
  );
}

function Forecast({ view }: { view: TimelineView }) {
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
  return (
    <>
      {convertedAt ? (
        <ConvertedNote rateDate={convertedAt} currency={result.currency} />
      ) : null}
      <TimelineList result={result} />
      {result.days.length === 0 ? (
        <Message title="Nothing coming up">
          <p className="text-muted-foreground">
            Your next {HORIZON_DAYS} days are wide open. Add a transaction with
            a future date, like a bill or your next payday, and it’ll show up
            here.
          </p>
        </Message>
      ) : null}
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
async function viewOrUnavailable(): Promise<
  TimelineView | 'unavailable' | null
> {
  try {
    return await getTimeline(HORIZON_DAYS);
  } catch (error) {
    if (!(error instanceof MixedCurrencyError)) throw error;
    return 'unavailable';
  }
}
