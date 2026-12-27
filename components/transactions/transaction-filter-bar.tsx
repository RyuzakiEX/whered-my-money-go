'use client';

// The transactions view's search and filters (M3-F03). The URL is the only
// state: every change is a navigation, so a filtered view is a link, Back
// undoes a filter, and the Server Component re-queries against RLS-scoped
// data (docs/architecture/state-and-caching.md#url-as-view-state). Nothing
// is filtered in the browser.
//
// Search is debounced, so typing "groceries" is one navigation, not nine.

import { SearchIcon, SlidersHorizontalIcon, XIcon } from 'lucide-react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  useEffect,
  useOptimistic,
  useRef,
  useState,
  useTransition,
} from 'react';

import { SELECT_CLASSES } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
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

export interface FilterOption {
  readonly id: string;
  readonly name: string;
}
export interface FilterCategory extends FilterOption {
  readonly type: 'income' | 'expense';
}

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
  const chips: { key: string; label: string; remove: TransactionFilters }[] =
    [];
  const without = (...keys: (keyof TransactionFilters)[]) =>
    omit(filters, ...keys);
  if (filters.q) {
    chips.push({ key: 'q', label: `“${filters.q}”`, remove: without('q') });
  }
  if (filters.type) {
    chips.push({
      key: 'type',
      label: TYPE_LABELS[filters.type],
      remove: without('type'),
    });
  }
  if (filters.account) {
    chips.push({
      key: 'account',
      label: accountName ?? 'Account',
      remove: without('account'),
    });
  }
  if (filters.category) {
    chips.push({
      key: 'category',
      label: categoryName ?? 'Category',
      remove: without('category'),
    });
  }
  if (filters.range) {
    chips.push({
      key: 'range',
      label:
        filters.range === 'custom'
          ? customLabel(filters.from, filters.to)
          : RANGE_LABELS[filters.range],
      remove: without('range', 'from', 'to'),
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
        <Popover>
          <PopoverTrigger asChild>
            <Button type="button" variant="outline" className="h-11">
              <SlidersHorizontalIcon aria-hidden />
              Filters
              {count > 0 ? (
                <span className="rounded-full bg-primary px-1.5 text-xs text-primary-foreground">
                  <span className="sr-only">, </span>
                  {count}
                  <span className="sr-only"> applied</span>
                </span>
              ) : null}
            </Button>
          </PopoverTrigger>
          <PopoverContent
            align="end"
            aria-label="Filters"
            className="flex w-80 flex-col gap-4"
          >
            <FilterSelect
              id="filter-type"
              label="Type"
              value={filters.type ?? ''}
              onChange={(v) => {
                change('type', v as TransactionType | '');
              }}
              options={Object.entries(TYPE_LABELS).map(([id, name]) => ({
                id,
                name,
              }))}
              all="All types"
            />
            <FilterSelect
              id="filter-account"
              label="Account"
              value={filters.account ?? ''}
              onChange={(v) => {
                change('account', v);
              }}
              options={accounts}
              all="All accounts"
            />
            <div className="flex flex-col gap-2">
              <Label htmlFor="filter-category">Category</Label>
              <select
                id="filter-category"
                className={SELECT_CLASSES}
                value={filters.category ?? ''}
                onChange={(e) => {
                  change('category', e.target.value);
                }}
              >
                <option value="">All categories</option>
                {(['expense', 'income'] as const).map((type) => (
                  <optgroup key={type} label={TYPE_LABELS[type]}>
                    {categories
                      .filter((c) => c.type === type)
                      .map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                  </optgroup>
                ))}
              </select>
            </div>
            <FilterSelect
              id="filter-range"
              label="Date"
              value={filters.range ?? (customPicked ? 'custom' : '')}
              onChange={(v) => {
                setCustomPicked(v === 'custom');
                if (v === 'custom') return;
                change('range', v as DateRangePreset | '');
              }}
              options={Object.entries(RANGE_LABELS).map(([id, name]) => ({
                id,
                name,
              }))}
              all="Any date"
            />
            {filters.range === 'custom' || customPicked ? (
              <CustomRange
                applied={{ from: applied.from ?? '', to: applied.to ?? '' }}
                filters={filters}
                onChange={navigate}
              />
            ) : null}
          </PopoverContent>
        </Popover>
      </div>

      {active ? (
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="sr-only">Applied filters</h2>
          <ul className="flex max-w-full flex-wrap gap-2">
            {chips.map((chip) => (
              <li key={chip.key} className="max-w-full">
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  className="min-h-11 max-w-full sm:min-h-8"
                  aria-label={`Remove filter: ${chip.label}`}
                  onClick={() => {
                    navigate(chip.remove);
                  }}
                >
                  <span className="truncate">{chip.label}</span>
                  <XIcon aria-hidden />
                </Button>
              </li>
            ))}
          </ul>
          <Button
            asChild
            variant="link"
            size="sm"
            className="min-h-11 sm:min-h-8"
          >
            <Link href={pathname} scroll={false}>
              Clear all
            </Link>
          </Button>
        </div>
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

function FilterSelect({
  id,
  label,
  value,
  onChange,
  options,
  all,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly FilterOption[];
  all: string;
}) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        className={SELECT_CLASSES}
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
        }}
      >
        <option value="">{all}</option>
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </div>
  );
}
