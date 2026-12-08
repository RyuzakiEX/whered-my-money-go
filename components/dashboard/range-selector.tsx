// The cash-flow range selector (M4-F02): spec §16's presets as links. The
// range lives in the URL (`?range=`), so it survives a reload and can be
// shared, and choosing one needs no client JavaScript
// (docs/architecture/state-and-caching.md#url-as-view-state).

import Link from 'next/link';

import { cn } from '@/components/ui/cn';
import {
  DATE_RANGE_PRESETS,
  type DateRangePreset,
} from '@/lib/core/dates/date-range';

export const RANGE_LABELS: Readonly<Record<DateRangePreset, string>> = {
  'this-month': 'This month',
  'last-month': 'Last month',
  'last-3-months': 'Last 3 months',
  'last-6-months': 'Last 6 months',
  'this-year': 'This year',
};

/** `?range=` read leniently: anything unknown is the default, this month. */
export function parseRange(
  value: string | string[] | undefined,
): DateRangePreset {
  return DATE_RANGE_PRESETS.find((preset) => preset === value) ?? 'this-month';
}

export function RangeSelector({ current }: { current: DateRangePreset }) {
  return (
    <nav aria-label="Cash flow range">
      <ul className="flex flex-wrap gap-2">
        {DATE_RANGE_PRESETS.map((preset) => (
          <li key={preset}>
            <Link
              href={
                preset === 'this-month'
                  ? '/dashboard'
                  : `/dashboard?range=${preset}`
              }
              scroll={false}
              aria-current={preset === current ? 'true' : undefined}
              className={cn(
                'inline-flex min-h-11 items-center rounded-full border px-3 text-sm',
                preset === current
                  ? 'border-foreground bg-foreground text-background'
                  : 'text-foreground hover:bg-muted',
              )}
            >
              {RANGE_LABELS[preset]}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
