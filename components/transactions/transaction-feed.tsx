'use client';

// The transaction list's rows and its "Load more" (M3-F02).
//
// The first page arrives from the Server Component; later pages come from a
// Server Action handed in by the page, keyed by the keyset cursor (M3-B06),
// and are appended here. Rows are grouped by day across every page loaded.
// An explicit button, not infinite scroll: the user controls when the list
// grows, a keyboard user can reach the end of it, and nothing loads that is
// never looked at.

import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
  type ReactNode,
} from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { Skeleton } from '@/components/ui/skeleton';
import type { TransactionListItem } from '@/lib/core/types';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { transactionAnchor } from '@/lib/utils/source-links';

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
  // Pages loaded here, kept apart from the server's first page.
  const [more, setMore] = useState<(FeedPage & { pages: number }) | null>(null);
  const sheet = useAddTransaction();
  const loaded = dedupe([...initial.items, ...(more?.items ?? [])]);
  const cursor = more ? more.nextCursor : initial.nextCursor;
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [pending, startTransition] = useTransition();

  // A save, edit or delete refreshes the route, and `initial` arrives fresh.
  // The pages after it are then stale: they still hold a deleted row or an
  // old amount, and start where the OLD first page ended, so a row pushed
  // off the new one would vanish. Read the same number of pages again.
  const version = useRef(0);
  const shown = useRef(initial);
  const latest = useRef({ more, loadMore });
  useEffect(() => {
    latest.current = { more, loadMore };
  });
  useEffect(() => {
    if (shown.current === initial) return;
    shown.current = initial;
    version.current += 1;
    const mine = version.current;
    const { more: stale, loadMore: load } = latest.current;
    if (stale === null) return;
    startTransition(async () => {
      let items: TransactionListItem[] = [];
      let next = initial.nextCursor;
      let pages = 0;
      try {
        // Actions run one at a time, so a superseded re-read must stop at
        // once: a save or an undo would wait behind every page of it.
        while (
          version.current === mine &&
          next !== null &&
          pages < stale.pages
        ) {
          const page = await load(next);
          items = [...items, ...page.items];
          next = page.nextCursor;
          pages += 1;
        }
      } catch {
        // Fewer rows with a working "Load more" beat rows that are wrong.
        if (version.current === mine) setMore(null);
        return;
      }
      if (version.current !== mine) return;
      setMore(pages === 0 ? null : { items, nextCursor: next, pages });
    });
  }, [initial]);

  function onLoadMore() {
    if (cursor === null) return;
    setError(null);
    const mine = version.current;
    startTransition(async () => {
      try {
        const page = await loadMore(cursor);
        // The list refreshed meanwhile: this page follows a cursor that is
        // no longer on screen.
        if (version.current !== mine) return;
        // A keyset page never repeats a row, but a retried request could
        // return one already shown; ids make that harmless.
        const seen = new Set(loaded.map((row) => row.id));
        const added = page.items.filter((row) => !seen.has(row.id));
        setMore({
          items: [...(more?.items ?? []), ...added],
          nextCursor: page.nextCursor,
          pages: (more?.pages ?? 0) + 1,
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

  const linked = useLinkedAnchor();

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
                marked={linked === transactionAnchor(item.id)}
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

/**
 * The row the URL's #fragment names, to mark it. Not CSS :target: client-side
 * navigation does not update that.
 */
function useLinkedAnchor(): string {
  return useSyncExternalStore(
    (onChange) => {
      window.addEventListener('hashchange', onChange);
      return () => {
        window.removeEventListener('hashchange', onChange);
      };
    },
    () => window.location.hash.slice(1),
    () => '',
  );
}
