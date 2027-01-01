'use client';

// The timeline's horizon and filters (M8-F02). The URL is the only state, as
// on the transactions page: every choice is a navigation, so a view is a link,
// Back undoes a choice, and the server works the forecast out again.

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useOptimistic, useTransition } from 'react';

import {
  AppliedFilters,
  CategoryOptions,
  FilterOptions,
  FiltersPopover,
  FilterSelect,
  type FilterCategory,
  type FilterOption,
} from '@/components/filters/filter-parts';
import { cn } from '@/components/ui/cn';
import { TIMELINE_HORIZONS } from '@/lib/core/timeline';
import {
  timelineParamsToSearch,
  type TimelineParams,
} from '@/lib/validation/timeline-params';

type FilterKey = 'account' | 'category' | 'direction';

const DIRECTIONS = [
  { id: 'in', name: 'Money in' },
  { id: 'out', name: 'Money out' },
] as const;

/** `params` without `key`: how a filter is cleared. */
function omit(params: TimelineParams, key: FilterKey): TimelineParams {
  return {
    ...Object.fromEntries(Object.entries(params).filter(([k]) => k !== key)),
    horizon: params.horizon,
  };
}

export function TimelineControls({
  params: applied,
  accounts,
  categories,
}: {
  params: TimelineParams;
  /** The accounts the forecast counts. */
  accounts: readonly FilterOption[];
  categories: readonly FilterCategory[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  // What has been asked for: ahead of the URL while a navigation is on its
  // way, so a second choice made meanwhile adds to the first.
  const [params, setAsked] = useOptimistic(applied);

  const href = (next: TimelineParams) =>
    `${pathname}${timelineParamsToSearch(next)}`;

  function navigate(next: TimelineParams) {
    startTransition(() => {
      setAsked(next);
      // push, not replace: Back undoes the choice.
      router.push(href(next), { scroll: false });
    });
  }

  function change(key: FilterKey, value: string) {
    const base = omit(params, key);
    navigate(value === '' ? base : { ...base, [key]: value });
  }

  const names: Record<FilterKey, readonly FilterOption[]> = {
    direction: DIRECTIONS,
    account: accounts,
    category: categories,
  };
  const fallback = {
    direction: 'Direction',
    account: 'Account',
    category: 'Category',
  };
  const chips = (['direction', 'account', 'category'] as const)
    .filter((key) => params[key] !== undefined)
    .map((key) => ({
      key,
      label:
        names[key].find((o) => o.id === params[key])?.name ?? fallback[key],
      onRemove: () => {
        change(key, '');
      },
    }));

  return (
    <div className="flex flex-col gap-3" aria-busy={pending || undefined}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <nav aria-label="How far ahead">
          <ul className="flex gap-1 rounded-lg bg-muted p-1">
            {TIMELINE_HORIZONS.map((horizon) => {
              const next = { ...params, horizon };
              const current = horizon === params.horizon;
              return (
                <li key={horizon}>
                  <Link
                    href={href(next)}
                    scroll={false}
                    aria-current={current ? 'true' : undefined}
                    onNavigate={(event) => {
                      event.preventDefault();
                      if (!current) navigate(next);
                    }}
                    className={cn(
                      'inline-flex min-h-11 items-center rounded-md px-2.5 text-sm font-medium outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
                      current
                        ? 'bg-background text-foreground shadow-sm'
                        : 'text-foreground/80 hover:text-foreground',
                    )}
                  >
                    {horizon} days
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <FiltersPopover count={chips.length}>
          <FilterSelect
            id="timeline-direction"
            label="Direction"
            value={params.direction ?? ''}
            onChange={(value) => {
              change('direction', value);
            }}
            all="Money in and out"
          >
            <FilterOptions options={DIRECTIONS} />
          </FilterSelect>
          <FilterSelect
            id="timeline-account"
            label="Account"
            value={params.account ?? ''}
            onChange={(value) => {
              change('account', value);
            }}
            all="All accounts"
          >
            <FilterOptions options={accounts} />
          </FilterSelect>
          <FilterSelect
            id="timeline-category"
            label="Category"
            value={params.category ?? ''}
            onChange={(value) => {
              change('category', value);
            }}
            all="All categories"
          >
            <CategoryOptions categories={categories} />
          </FilterSelect>
        </FiltersPopover>
      </div>
      {chips.length > 0 ? (
        <AppliedFilters
          chips={chips}
          onClear={() => {
            navigate({ horizon: params.horizon });
          }}
        />
      ) : null}
    </div>
  );
}
