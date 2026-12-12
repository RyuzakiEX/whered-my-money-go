'use client';

// "Copy last month's budgets" (M5-F01, the UI for M5-B06's action). The
// action skips categories already budgeted here, so pressing it twice is
// harmless; the toast reports what was copied and skipped.

import { CopyIcon } from 'lucide-react';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';

import {
  COPY_UNCONFIRMED_MESSAGE,
  copiedMessage,
  type CopyBudgetsResult,
} from './copy-result';

export function CopyBudgetsButton({
  fromPeriodStart,
  toPeriodStart,
  fromMonth,
  copy,
}: {
  fromPeriodStart: string;
  toPeriodStart: string;
  /** `November`, for the result message. */
  fromMonth: string;
  copy: (from: string, to: string) => Promise<CopyBudgetsResult>;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function run() {
    if (pending) return;
    setError(null);
    startTransition(async () => {
      let result: CopyBudgetsResult;
      try {
        result = await copy(fromPeriodStart, toPeriodStart);
      } catch {
        result = { ok: false, message: COPY_UNCONFIRMED_MESSAGE };
      }
      if (result.ok) toast.success(copiedMessage(result, fromMonth));
      else setError(result.message);
    });
  }

  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        onClick={run}
        // aria-disabled, not disabled: a disabled button drops the focus it
        // holds, and the user pressed it from the keyboard.
        aria-disabled={pending || undefined}
        aria-describedby={error ? 'copy-budgets-error' : undefined}
      >
        <CopyIcon aria-hidden="true" />
        {pending ? 'Copying…' : "Copy last month's budgets"}
      </Button>
      {error ? (
        <p id="copy-budgets-error" role="alert" className="text-sm">
          {error}
        </p>
      ) : null}
    </div>
  );
}
