'use client';

// The transactions view's search and filters (M3-F03). The URL is the only
// state: every change is a navigation, so a filtered view is a link, Back
// undoes a filter, and the Server Component re-queries against RLS-scoped
// data (docs/architecture/state-and-caching.md#url-as-view-state). Nothing
// is filtered in the browser.
//
// Search is debounced, so typing "groceries" is one navigation, not nine.

import { SearchIcon } from 'lucide-react';
import { usePathname, useRouter } from 'next/navigation';
import {
  useEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from 'react';

import {
  AppliedFilters,
  CategoryOptions,
  FilterOptions,
  FiltersPopover,
  FilterSelect,
  type FilterCategory,
  type FilterChip,
  type FilterOption,
} from '@/components/filters/filter-parts';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import type { DateRangePreset } from '@/lib/core/dates/date-range';
import type { TransactionType } from '@/lib/core/types';
import { formatCalendarDate } from '@/lib/utils/format-date';
import {
  EARLIEST_DATE,
  LATEST_DATE,
  isCalendarDateInRange,
} from '@/lib/validation/calendar-date';
import {
  FILTER_SEARCH_MAX,
  filtersToSearch,
  hasActiveFilters,
  type TransactionFilters,
} from '@/lib/validation/transaction-filters';

export const SEARCH_DEBOUNCE_MS = 300;

const TYPE_LABELS: Record<TransactionType, string> = {
  income: 'Income',
  expense: 'Expense',
  transfer: 'Transfer',
};

const RANGE_LABELS: Record<DateRangePreset | 'custom', string> = {
  'this-month': 'This month',
  'last-month': 'Last month',
  'last-3-months': 'Last 3 months',
  'last-6-months': 'Last 6 months',
  'this-year': 'This year',
  custom: 'Custom range',
};

const toOptions = (labels: Record<string, string>): FilterOption[] =>
  Object.entries(labels).map(([id, name]) => ({ id, name }));

/** `filters` without `keys`: how a filter is cleared. */
function omit(
  filters: TransactionFilters,
  ...keys: (keyof TransactionFilters)[]
): TransactionFilters {
  return Object.fromEntries(
    Object.entries(filters).filter(
      ([key]) => !keys.includes(key as keyof TransactionFilters),
    ),
  );
}

export function TransactionFilterBar({
  filters: applied,
  accounts,
  categories,
}: {
  filters: TransactionFilters;
  accounts: readonly FilterOption[];
  categories: readonly FilterCategory[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const [pending, startTransition] = useTransition();
  // What has been asked for: ahead of the URL while a navigation is on its
  // way, so a second filter picked meanwhile adds to the first instead of
  // replacing it. Settles back to the URL's own filters when it lands.
  const [filters, setAsked] = useOptimistic(applied);
  // "Custom range" picked but no date entered yet: a URL of ?range=custom
  // alone names no range, so this stays local until a date makes it one.
  const [customPicked, setCustomPicked] = useState(false);

  function navigate(next: TransactionFilters) {
    startTransition(() => {
      setAsked(next);
      // push, not replace: Back undoes a filter change.
      router.push(`${pathname}${filtersToSearch(next)}`, { scroll: false });
    });
  }

  function change<K extends keyof TransactionFilters>(
    key: K,
    value: TransactionFilters[K] | '',
  ) {
    // A preset decides the dates, so picking one drops any custom from/to.
    const base =
      key === 'range'
        ? omit(filters, 'range', 'from', 'to')
        : omit(filters, key);
    navigate(
      value === '' || value === undefined ? base : { ...base, [key]: value },
    );
  }

  // The search box: typed text, pushed to the URL after a pause. When the
  // URL changes from elsewhere (Back, a chip, Clear all), the box follows
  // it. A URL carrying one of our own pushes is not "elsewhere": it can
  // arrive after the user has typed further, and must not overwrite that.
  const [q, setQ] = useState(applied.q ?? '');
  const [ours, setOurs] = useState<readonly (string | undefined)[]>([]);
  const [seenQ, setSeenQ] = useState(applied.q);
  if (applied.q !== seenQ) {
    setSeenQ(applied.q);
    if (!ours.includes(applied.q)) setQ(applied.q ?? '');
    setOurs([]);
  }
  // The filters when the pause ends, not when the key was pressed: a
  // filter changed in between must survive the search's push.
  const latestFilters = useRef(filters);
  useEffect(() => {
    latestFilters.current = filters;
  }, [filters]);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
    },
    [],
  );
  function onSearch(text: string) {
    setQ(text);
    clearTimeout(timer.current);
    const trimmed = text.trim();
    const wanted =
      trimmed && trimmed.length <= FILTER_SEARCH_MAX ? trimmed : undefined;
    timer.current = setTimeout(() => {
      const current = latestFilters.current;
      if (wanted === current.q) return;
      setOurs((list) => [...list, wanted]);
      const base = omit(current, 'q');
      navigate(wanted === undefined ? base : { ...base, q: wanted });
    }, SEARCH_DEBOUNCE_MS);
  }

  const accountName = accounts.find((a) => a.id === filters.account)?.name;
  const categoryName = categories.find((c) => c.id === filters.category)?.name;
  const chips: FilterChip[] = [];
  const without =
    (...keys: (keyof TransactionFilters)[]) =>
    () => {
      navigate(omit(filters, ...keys));
    };
  if (filters.q) {
    chips.push({ key: 'q', label: `“${filters.q}”`, onRemove: without('q') });
  }
  if (filters.type) {
    chips.push({
      key: 'type',
      label: TYPE_LABELS[filters.type],
      onRemove: without('type'),
    });
  }
  if (filters.account) {
    chips.push({
      key: 'account',
      label: accountName ?? 'Account',
      onRemove: without('account'),
    });
  }
  if (filters.category) {
    chips.push({
      key: 'category',
      label: categoryName ?? 'Category',
      onRemove: without('category'),
    });
  }
  if (filters.range) {
    chips.push({
      key: 'range',
      label:
        filters.range === 'custom'
          ? customLabel(filters.from, filters.to)
          : RANGE_LABELS[filters.range],
      onRemove: without('range', 'from', 'to'),
    });
  }
  const active = hasActiveFilters(filters);
  const count = chips.filter((c) => c.key !== 'q').length;

  return (
    <div className="flex flex-col gap-3" aria-busy={pending || undefined}>
      <div className="flex gap-2" role="search">
        <div className="relative flex-1">
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            aria-label="Search descriptions"
            placeholder="Search descriptions"
            className="h-11 pl-9"
            maxLength={FILTER_SEARCH_MAX}
            value={q}
            onChange={(e) => {
              onSearch(e.target.value);
            }}
          />
        </div>
        <FiltersPopover count={count}>
          <FilterSelect
            id="filter-type"
            label="Type"
            value={filters.type ?? ''}
            onChange={(v) => {
              change('type', v as TransactionType | '');
            }}
            all="All types"
          >
            <FilterOptions options={toOptions(TYPE_LABELS)} />
          </FilterSelect>
          <FilterSelect
            id="filter-account"
            label="Account"
            value={filters.account ?? ''}
            onChange={(v) => {
              change('account', v);
            }}
            all="All accounts"
          >
            <FilterOptions options={accounts} />
          </FilterSelect>
          <FilterSelect
            id="filter-category"
            label="Category"
            value={filters.category ?? ''}
            onChange={(v) => {
              change('category', v);
            }}
            all="All categories"
          >
            <CategoryOptions categories={categories} />
          </FilterSelect>
          <FilterSelect
            id="filter-range"
            label="Date"
            value={filters.range ?? (customPicked ? 'custom' : '')}
            onChange={(v) => {
              setCustomPicked(v === 'custom');
              if (v === 'custom') return;
              change('range', v as DateRangePreset | '');
            }}
            all="Any date"
          >
            <FilterOptions options={toOptions(RANGE_LABELS)} />
          </FilterSelect>
          {filters.range === 'custom' || customPicked ? (
            <CustomRange
              applied={{ from: applied.from ?? '', to: applied.to ?? '' }}
              filters={filters}
              onChange={navigate}
            />
          ) : null}
        </FiltersPopover>
      </div>

      {active ? (
        <AppliedFilters
          chips={chips}
          onClear={() => {
            navigate({});
          }}
        />
      ) : null}
    </div>
  );
}

function customLabel(from: string | undefined, to: string | undefined) {
  if (from && to)
    return `${formatCalendarDate(from)} – ${formatCalendarDate(to)}`;
  if (from) return `From ${formatCalendarDate(from)}`;
  if (to) return `Until ${formatCalendarDate(to)}`;
  return 'Custom range';
}

/** Empty, or a real date the URL will accept. */
const isWhole = (value: string) => value === '' || isCalendarDateInRange(value);

/**
 * Two date inputs that can be typed into. The URL refuses an unfinished date
 * (typing 2026 passes through the year 0002) and a reversed range, so binding
 * the inputs straight to it would erase keystrokes. Drafts live here, and
 * reach the URL together once both are usable; until then a message says the
 * dates shown are not the ones filtering the list.
 */
function CustomRange({
  applied,
  filters,
  onChange,
}: {
  /** The dates in the URL, which the drafts follow. */
  applied: { from: string; to: string };
  /** The filters already asked for, which a new range adds to. */
  filters: TransactionFilters;
  onChange: (next: TransactionFilters) => void;
}) {
  const [draft, setDraft] = useState(applied);
  const [left, setLeft] = useState(false);
  // As for the search: a URL carrying one of our own pushes can arrive after
  // the user has typed further, and must not overwrite that. Not a `key`,
  // which would remount the input and drop focus mid-typing.
  const keyOf = (range: typeof applied) => `${range.from}|${range.to}`;
  const [ours, setOurs] = useState<readonly string[]>([]);
  const [seen, setSeen] = useState(keyOf(applied));
  if (keyOf(applied) !== seen) {
    setSeen(keyOf(applied));
    const mine = ours.indexOf(keyOf(applied));
    if (mine === -1) setDraft(applied);
    setOurs(mine === -1 ? [] : ours.slice(mine + 1));
  }

  const isReversed = (range: typeof applied) =>
    range.from !== '' && range.to !== '' && range.from > range.to;

  function type(key: 'from' | 'to', value: string) {
    const next = { ...draft, [key]: value };
    setDraft(next);
    setLeft(false);
    if (!isWhole(next.from) || !isWhole(next.to) || isReversed(next)) return;
    setOurs([...ours, keyOf(next)]);
    onChange({
      ...omit(omit(filters, 'from'), 'to'),
      range: 'custom',
      ...(next.from ? { from: next.from } : {}),
      ...(next.to ? { to: next.to } : {}),
    });
  }

  const whole = isWhole(draft.from) && isWhole(draft.to);
  const problem = !whole
    ? left
      ? "That date isn't valid, so it isn't applied."
      : undefined
    : isReversed(draft)
      ? "From is after To, so these dates aren't applied."
      : undefined;

  return (
    <div className="flex flex-col gap-2">
      <div className="grid grid-cols-2 gap-2">
        {(['from', 'to'] as const).map((key) => (
          <div key={key} className="flex flex-col gap-2">
            <Label htmlFor={`filter-${key}`}>
              {key === 'from' ? 'From' : 'To'}
            </Label>
            <Input
              id={`filter-${key}`}
              type="date"
              className="h-11"
              min={EARLIEST_DATE}
              max={LATEST_DATE}
              value={draft[key]}
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? 'filter-dates-problem' : undefined}
              onChange={(e) => {
                type(key, e.target.value);
              }}
              onBlur={() => {
                setLeft(true);
              }}
            />
          </div>
        ))}
      </div>
      {problem ? (
        <p
          id="filter-dates-problem"
          role="alert"
          className="text-sm text-destructive"
        >
          {problem}
        </p>
      ) : null}
    </div>
  );
}
