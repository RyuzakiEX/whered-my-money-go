'use client';

// Client boundary justification: the sheet, and each term's open state.
//
// The Safe to Spend breakdown (M7-F02): spec §9's arithmetic, line by line,
// with every item linked to the record it came from. The terms are the ones
// computeSafeToSpend returned. Nothing is added up here, so the drawer cannot
// disagree with the headline.

import { ChevronDownIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { ConvertedNote } from '@/components/money/converted-note';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import type {
  SafeToSpendContribution,
  SafeToSpendResult,
  SafeToSpendTerm,
  SafeToSpendTermKey,
} from '@/lib/core/safe-to-spend';
import { formatMonthDay } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import { goalHref, transactionHref } from '@/lib/utils/source-links';

const TERM_LABEL: Readonly<Record<SafeToSpendTermKey, string>> = {
  currentBalance: 'Current balance',
  expectedIncome: 'Expected income',
  upcomingExpenses: 'Upcoming expenses',
  plannedSavings: 'Planned savings',
  debtPayments: 'Debt payments',
};

function hrefOf(item: SafeToSpendContribution): string {
  switch (item.sourceKind) {
    case 'account':
      return `/accounts/${item.sourceId}`;
    case 'goal':
      return goalHref(item.sourceId);
    case 'transaction':
      return item.date
        ? transactionHref(item.sourceId, item.date)
        : '/transactions';
    // The timeline until M8-F04 gives rules a page of their own.
    case 'recurring':
      return '/timeline';
  }
}

export function SafeToSpendBreakdown({
  result,
  convertedAt,
}: {
  result: SafeToSpendResult;
  /** The rate date when any line was converted, so it can say so. */
  convertedAt: string | null;
}) {
  return (
    <Sheet>
      <SheetTrigger asChild>
        <Button variant="outline" className="min-h-11 self-start">
          See how it’s worked out
        </Button>
      </SheetTrigger>
      <SheetContent className="w-full overflow-y-auto sm:max-w-md">
        <SheetHeader className="pr-12">
          <SheetTitle>How Safe to Spend is worked out</SheetTitle>
          <SheetDescription>
            What you have, less what’s already spoken for through{' '}
            {formatMonthDay(result.horizon.to)}. Open a line to see what’s in
            it.
          </SheetDescription>
        </SheetHeader>
        <div className="px-4 pb-6">
          <table className="w-full table-fixed text-sm">
            <caption className="sr-only">Safe to Spend, line by line</caption>
            <colgroup>
              <col />
              <col className="w-36" />
            </colgroup>
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th scope="col" className="py-2 font-medium">
                  Line
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Amount
                </th>
              </tr>
            </thead>
            {result.terms.map((term, index) => (
              <TermRows
                key={term.key}
                term={term}
                first={index === 0}
                currency={result.currency}
              />
            ))}
            <tfoot>
              <tr className="border-t-2 border-foreground text-base font-semibold">
                <th scope="row" className="py-3 text-left">
                  Safe to Spend
                </th>
                <td
                  data-testid="breakdown-total"
                  className="py-3 text-right break-words tabular-nums"
                >
                  {formatMoney(result.totalMinor, result.currency)}
                </td>
              </tr>
            </tfoot>
          </table>
          {convertedAt ? (
            <ConvertedNote
              rateDate={convertedAt}
              currency={result.currency}
              className="mt-3"
            />
          ) : null}
        </div>
      </SheetContent>
    </Sheet>
  );
}

function TermRows({
  term,
  first,
  currency,
}: {
  term: SafeToSpendTerm;
  first: boolean;
  currency: SafeToSpendResult['currency'];
}) {
  const [open, setOpen] = useState(false);
  const label = TERM_LABEL[term.key];
  const rowsId = `sts-${term.key}`;
  const hasItems = term.contributions.length > 0;
  // The first line has no operator, as in the sum itself. Words for a screen
  // reader, which may skip a bare sign.
  const operator = first ? null : (
    <>
      <span aria-hidden="true" className="mr-1 inline-block w-3">
        {term.sign === 1 ? '+' : '−'}
      </span>
      <span className="sr-only">{term.sign === 1 ? 'plus ' : 'minus '}</span>
    </>
  );
  return (
    <>
      <tbody>
        <tr data-testid={`term-${term.key}`} className="border-t">
          <th scope="row" className="text-left font-medium">
            {hasItems ? (
              <button
                type="button"
                className="flex min-h-11 w-full items-center gap-1 text-left"
                aria-expanded={open}
                aria-controls={rowsId}
                onClick={() => {
                  setOpen(!open);
                }}
              >
                <span className="min-w-0">
                  {operator}
                  {label}
                </span>
                <ChevronDownIcon
                  aria-hidden="true"
                  className={cn(
                    'size-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none',
                    open && 'rotate-180',
                  )}
                />
              </button>
            ) : (
              <span className="flex min-h-11 items-center">
                <span>
                  {operator}
                  {label}
                </span>
              </span>
            )}
          </th>
          <td className="text-right break-words tabular-nums">
            {formatMoney(term.totalMinor, currency)}
          </td>
        </tr>
      </tbody>
      {hasItems ? (
        <tbody id={rowsId} hidden={!open}>
          {term.contributions.map((item) => (
            // The date too: a weekly rule has several lines under one id.
            <tr key={`${item.sourceKind}-${item.sourceId}-${item.date ?? ''}`}>
              <th scope="row" className="pl-4 text-left font-normal">
                <Link
                  href={hrefOf(item)}
                  className="flex min-h-11 flex-col justify-center underline-offset-4 hover:underline"
                >
                  <span className="break-words underline">{item.label}</span>
                  {item.date ? (
                    <span className="text-muted-foreground">
                      {formatMonthDay(item.date)}
                    </span>
                  ) : null}
                </Link>
              </th>
              <td className="text-right break-words text-muted-foreground tabular-nums">
                {formatMoney(item.amountMinor, currency)}
              </td>
            </tr>
          ))}
        </tbody>
      ) : null}
    </>
  );
}
