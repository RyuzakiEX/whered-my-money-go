'use client';

// Client boundary justification: reads the URL's #fragment, to mark, and
// scroll to, the row a link from Safe to Spend or the timeline named.
//
// One recurring transaction in Settings > Recurring (M8-F04): what it is,
// when it is next due, and, when the forecast leaves it out, why.

import { PauseIcon } from 'lucide-react';
import { useEffect, useRef, type ReactNode } from 'react';

import { useLinkedAnchor } from '@/components/links/use-linked-anchor';
import { cn } from '@/components/ui/cn';
import type { RecurringListItem } from '@/lib/core/types';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import { recurringAnchor } from '@/lib/utils/source-links';

import { FREQUENCY_LABEL } from './recurring-values';

export function RecurringRow({
  item,
  actions,
}: {
  item: RecurringListItem;
  actions: ReactNode;
}) {
  const { rule, label, account, category, nextUnpaidOn } = item;
  const income = rule.type === 'income';
  const anchor = recurringAnchor(rule.id);
  const marked = useLinkedAnchor() === anchor;
  const rowRef = useRef<HTMLLIElement>(null);
  // The router looks for the #fragment while the loading skeleton is up, when
  // this row is not there to scroll to.
  useEffect(() => {
    if (marked) rowRef.current?.scrollIntoView({ block: 'center' });
  }, [marked]);
  const titleId = `${anchor}-name`;
  const leftOut = account.archived
    ? `${account.name} is archived, so this isn’t in your forecast.`
    : account.excludeFromSafeToSpend
      ? `${account.name} is left out of Safe to Spend, so this isn’t in your forecast.`
      : null;
  return (
    <li
      ref={rowRef}
      id={anchor}
      aria-labelledby={titleId}
      aria-current={marked || undefined}
      className={cn(
        'flex flex-col gap-3 rounded-xl p-4',
        marked ? 'bg-muted ring-2 ring-ring' : 'ring-1 ring-foreground/10',
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <h2 id={titleId} className="max-w-full min-w-0 font-medium break-words">
          {label}
        </h2>
        <p
          data-testid="recurring-amount"
          className={cn(
            'ml-auto font-medium tabular-nums',
            income ? 'text-income' : 'text-expense',
          )}
        >
          {income ? '+' : '−'}
          {formatMoney(rule.amountMinor, rule.currency)}
          <span className="sr-only">
            {income ? ', money in' : ', money out'}
          </span>
        </p>
      </div>
      <div className="flex flex-col gap-1 text-sm text-muted-foreground">
        <p data-testid="recurring-next">
          {FREQUENCY_LABEL[rule.frequency]}
          {' · '}
          {!rule.isActive ? (
            <span className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-medium text-foreground">
              <PauseIcon aria-hidden className="size-3.5" />
              Paused
            </span>
          ) : nextUnpaidOn ? (
            `Next ${formatCalendarDate(nextUnpaidOn)}`
          ) : (
            'Finished: no dates left'
          )}
        </p>
        <p className="break-words">
          {account.name}
          {' · '}
          {category?.name ?? 'Uncategorised'}
        </p>
        {leftOut ? <p className="break-words">{leftOut}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </li>
  );
}
