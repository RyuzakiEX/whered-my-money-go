'use client';

// The shared wrapper every chart renders through (frontend-architecture.md
// #charts-need-a-text-equivalent): the chart is one image with a summarising
// label, and its numbers are a real table — visually hidden until "View as
// table" is pressed, but always in the page for a screen reader.

import { useId, useState, type ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';

export function ChartContainer({
  label,
  table,
  children,
  className,
}: {
  /** What the chart says, in one sentence: its accessible name. */
  label: string;
  /** The same numbers as a <table>. */
  table: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  const [showTable, setShowTable] = useState(false);
  const tableId = useId();
  return (
    <div className="flex flex-col gap-3">
      <div role="img" aria-label={label} className={cn('w-full', className)}>
        {children}
      </div>
      <div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="min-h-11"
          aria-expanded={showTable}
          aria-controls={tableId}
          onClick={() => {
            setShowTable((shown) => !shown);
          }}
        >
          {showTable ? 'Hide table' : 'View as table'}
        </Button>
      </div>
      {/* Scrollable only while shown, and then a focusable region, so a
          keyboard user can scroll a table wider than a phone. */}
      <div
        id={tableId}
        {...(showTable
          ? {
              role: 'region',
              'aria-label': `${label} (table)`,
              tabIndex: 0,
              className: 'overflow-x-auto',
            }
          : { className: 'sr-only' })}
      >
        {table}
      </div>
    </div>
  );
}
