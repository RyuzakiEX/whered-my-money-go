// The line under a figure that includes amounts converted from another
// currency (ADR-0008, M9-B12). A converted total is an estimate at a rate on
// a date; saying which keeps it from reading as a fact.

import { cn } from '@/components/ui/cn';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import { formatCalendarDate } from '@/lib/utils/format-date';

export function ConvertedNote({
  rateDate,
  currency,
  className,
}: {
  /** The ECB publication date of the rates used, `YYYY-MM-DD`. */
  readonly rateDate: string;
  readonly currency: SupportedCurrency;
  readonly className?: string;
}) {
  return (
    <p
      data-testid="converted-note"
      className={cn('text-sm text-muted-foreground', className)}
    >
      Includes other currencies, converted to {currency} at ECB rates of{' '}
      {formatCalendarDate(rateDate)}.
    </p>
  );
}
