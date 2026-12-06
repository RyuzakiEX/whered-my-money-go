'use client';

// The transaction list's rows and its "Load more" (M3-F02).
//
// The first page arrives from the Server Component; later pages come from a
// Server Action handed in by the page, keyed by the keyset cursor (M3-B06),
// and are appended here. Rows are grouped by day across every page loaded.
// An explicit button, not infinite scroll: the user controls when the list
// grows, a keyboard user can reach the end of it, and nothing loads that is
// never looked at.

import { useState, useTransition, type ReactNode } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Skeleton } from '@/components/ui/skeleton';
import type { TransactionListItem } from '@/lib/core/types';
import { formatCalendarDate } from '@/lib/utils/format-date';

import { useAddTransaction } from './add-transaction-provider';
import { groupByDate, mergeByDate } from './transaction-display';
import { isOptimistic } from './transaction-draft';
import { TransactionRow } from './transaction-row';
import { TransactionRowActions } from './transaction-row-actions';

export interface FeedPage {
  readonly items: readonly TransactionListItem[];
  readonly nextCursor: string | null;
}

const LOAD_FAILED = "We couldn't load more just now. Try again.";

export function TransactionFeed({
  initial,
  today,
  loadMore,
  empty,
  filtered = false,
}: {
  initial: FeedPage;
  /** Shown when there is nothing to list, not even a row being saved. */
  empty: ReactNode;
  /**
   * A filtered view: rows being saved are left out, since whether they match
   * is the server's call; the refresh brings any that do.
   */
  filtered?: boolean;
  /** The user's calendar date: days after it are scheduled. */
  today: string;
  loadMore: (cursor: string) => Promise<FeedPage>;
}) {
  // Pages loaded here, kept apart from the server's first page: when a save
  // revalidates the route, `initial` arrives fresh with the new row in it,
  // and the extra pages stay appended after it.
  const [more, setMore] = useState<FeedPage | null>(null);
  const sheet = useAddTransaction();
  const loaded = dedupe([...initial.items, ...(more?.items ?? [])]);
  const cursor = more ? more.nextCursor : initial.nextCursor;
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [pending, startTransition] = useTransition();

  function onLoadMore() {
    if (cursor === null) return;
    setError(null);
    startTransition(async () => {
      try {
        const page = await loadMore(cursor);
        // A keyset page never repeats a row, but a retried request could
        // return one already shown; ids make that harmless.
        const seen = new Set(loaded.map((row) => row.id));
        const added = page.items.filter((row) => !seen.has(row.id));
        setMore({
          items: [...(more?.items ?? []), ...added],
          nextCursor: page.nextCursor,
        });
        setAnnouncement(
          added.length === 1
            ? 'Loaded 1 more transaction.'
            : `Loaded ${String(added.length)} more transactions.`,
        );
      } catch {
        setError(LOAD_FAILED);
      }
    });
  }

  const items = filtered
    ? loaded
    : mergeByDate(loaded, sheet?.optimistic ?? []);
  if (items.length === 0) return <>{empty}</>;
  const groups = groupByDate(items, today);

  return (
    <div className="flex flex-col gap-6">
      {groups.map((group) => (
        <section
          key={group.date}
          aria-labelledby={`day-${group.date}`}
          className={cn(
            'flex flex-col gap-1',
            group.scheduled && 'border-l-2 border-dashed pl-3',
          )}
        >
          <h2
            id={`day-${group.date}`}
            className="flex items-center gap-2 text-sm font-semibold text-muted-foreground"
          >
            {formatCalendarDate(group.date)}
            {group.scheduled ? (
              <Badge variant="outline">Scheduled</Badge>
            ) : null}
          </h2>
          <ul className="flex flex-col divide-y">
            {group.items.map((item) => (
              <TransactionRow
                key={item.id}
                item={item}
                saving={isOptimistic(item)}
                actions={
                  isOptimistic(item) ? null : (
                    <TransactionRowActions item={item} />
                  )
                }
              />
            ))}
          </ul>
        </section>
      ))}

      {pending ? (
        <div aria-hidden className="flex flex-col gap-2">
          {[0, 1, 2].map((key) => (
            <Skeleton key={key} className="h-14 w-full" />
          ))}
        </div>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}

      {cursor !== null ? (
        <Button
          type="button"
          variant="outline"
          className="min-h-11 self-center"
          onClick={onLoadMore}
          disabled={pending}
          aria-busy={pending || undefined}
        >
          {pending ? 'Loading…' : 'Load more'}
        </Button>
      ) : null}

      <p role="status" className="sr-only">
        {announcement}
      </p>
    </div>
  );
}

function dedupe(rows: readonly TransactionListItem[]) {
  const seen = new Set<string>();
  return rows.filter((row) => {
    if (seen.has(row.id)) return false;
    seen.add(row.id);
    return true;
  });
}
