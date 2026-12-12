// The budget page's month switcher (M5-F01): links, so the month lives in the
// URL and switching needs no client JavaScript. The page decides which
// months to offer; this only lays them out.

import { ChevronLeftIcon, ChevronRightIcon } from 'lucide-react';
import Link from 'next/link';

const LINK =
  'inline-flex size-11 items-center justify-center rounded-full border text-foreground hover:bg-muted';

export function PeriodNav({
  label,
  previousHref,
  nextHref,
  currentHref,
}: {
  /** `December 2026`. */
  label: string;
  previousHref: string;
  /** Null when the next month takes no budgets yet. */
  nextHref: string | null;
  /** A way back to this month, when viewing another one. */
  currentHref: string | null;
}) {
  return (
    <nav
      aria-label="Budget month"
      className="flex flex-wrap items-center gap-3"
    >
      <Link href={previousHref} aria-label="Previous month" className={LINK}>
        <ChevronLeftIcon aria-hidden="true" className="size-5" />
      </Link>
      <span
        // Only this month is "the current date"; November is not.
        aria-current={currentHref === null ? 'date' : undefined}
        className="min-w-36 text-center font-medium"
      >
        {label}
      </span>
      {nextHref ? (
        <Link href={nextHref} aria-label="Next month" className={LINK}>
          <ChevronRightIcon aria-hidden="true" className="size-5" />
        </Link>
      ) : (
        <span aria-hidden="true" className="size-11" />
      )}
      {currentHref ? (
        <Link
          href={currentHref}
          className="inline-flex min-h-11 items-center rounded-full px-3 text-sm underline underline-offset-4 hover:bg-muted"
        >
          Back to this month
        </Link>
      ) : null}
    </nav>
  );
}
