'use client';

// Client boundary justification: the dismiss button.
//
// What Safe to Spend means, shown until the user dismisses it (M7-F03). The
// choice is a cookie the server reads, so a returning user never sees the
// note flash in and out. A new device simply explains once more.

import { startTransition, useState } from 'react';

import { Button } from '@/components/ui/button';

export function SafeToSpendExplainer({
  onDismiss,
}: {
  onDismiss: () => Promise<void>;
}) {
  const [dismissed, setDismissed] = useState(false);
  if (dismissed) return null;
  return (
    <div
      role="note"
      aria-label="What Safe to Spend means"
      className="mt-2 flex flex-col gap-2 rounded-lg bg-muted p-4 text-sm"
    >
      <p>
        <strong className="font-medium">This isn’t your balance.</strong> We
        start with the accounts you count, add income you’ve scheduled, and set
        aside your bills, card payments and savings goals for the rest of the
        month. Any account can be counted or left out when you edit it. Above
        zero, what remains is yours to spend.
      </p>
      <Button
        variant="outline"
        className="min-h-11 self-start"
        onClick={() => {
          setDismissed(true);
          // The button that had focus is gone; the figure is what it explained.
          document.getElementById('safe-to-spend-title')?.focus();
          startTransition(async () => {
            try {
              await onDismiss();
            } catch {
              // Not remembered: the note explains itself again next time.
            }
          });
        }}
      >
        Got it
      </Button>
    </div>
  );
}
