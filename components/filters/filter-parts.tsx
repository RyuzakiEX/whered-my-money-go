'use client';

// What the transactions and timeline filters share: the popover, its selects,
// and the list of what is applied. Each page owns its URL and navigation.

import { SlidersHorizontalIcon, XIcon } from 'lucide-react';
import type { ReactNode } from 'react';

import { SELECT_CLASSES } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

export interface FilterOption {
  readonly id: string;
  readonly name: string;
}
export interface FilterCategory extends FilterOption {
  readonly type: 'income' | 'expense';
}
export interface FilterChip {
  readonly key: string;
  readonly label: string;
  readonly onRemove: () => void;
}

/** The "Filters" button, with how many are applied, and what it opens. */
export function FiltersPopover({
  count,
  children,
}: {
  count: number;
  children: ReactNode;
}) {
  return (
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
        {children}
      </PopoverContent>
    </Popover>
  );
}

export function FilterSelect({
  id,
  label,
  value,
  onChange,
  all,
  children,
}: {
  id: string;
  label: string;
  /** `''` when nothing is chosen. */
  value: string;
  onChange: (value: string) => void;
  /** The option for no choice: "All accounts". */
  all: string;
  children: ReactNode;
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
        {children}
      </select>
    </div>
  );
}

export function FilterOptions({
  options,
}: {
  options: readonly FilterOption[];
}) {
  return options.map((o) => (
    <option key={o.id} value={o.id}>
      {o.name}
    </option>
  ));
}

export function CategoryOptions({
  categories,
}: {
  categories: readonly FilterCategory[];
}) {
  return (['expense', 'income'] as const).map((type) => (
    <optgroup key={type} label={type === 'expense' ? 'Expense' : 'Income'}>
      <FilterOptions options={categories.filter((c) => c.type === type)} />
    </optgroup>
  ));
}

/** What is applied, each removable, with one button for all of them. */
export function AppliedFilters({
  chips,
  onClear,
}: {
  chips: readonly FilterChip[];
  onClear: () => void;
}) {
  return (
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
              onClick={chip.onRemove}
            >
              <span className="truncate">{chip.label}</span>
              <XIcon aria-hidden />
            </Button>
          </li>
        ))}
      </ul>
      <Button
        type="button"
        variant="link"
        size="sm"
        className="min-h-11 sm:min-h-8"
        onClick={onClear}
      >
        Clear all
      </Button>
    </div>
  );
}
