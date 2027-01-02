'use client';

// "Record payment" beside a recurring bill, or "Record income" (M8-F06):
// opens the app's one transaction sheet, filled in from the rule.

import {
  recordLabel,
  useAddTransaction,
} from '@/components/transactions/add-transaction-provider';
import { Button } from '@/components/ui/button';
import type { RecordableOccurrence } from '@/lib/core/recurrence';
import { formatCalendarDate } from '@/lib/utils/format-date';

export function RecordPaymentButton({
  occurrence,
}: {
  occurrence: RecordableOccurrence;
}) {
  const sheet = useAddTransaction();
  if (!sheet) return null;
  const label = recordLabel(occurrence.type);
  return (
    <Button
      type="button"
      variant="outline"
      className="h-11"
      // A list has many of these: each name says which one, and when.
      aria-label={`${label}: ${occurrence.label}, ${formatCalendarDate(occurrence.occurrenceOn)}`}
      onClick={() => {
        sheet.record(occurrence);
      }}
    >
      {label}
    </Button>
  );
}
