'use client';

// The app's primary action, reachable from every page
// (docs/architecture/frontend-architecture.md#route-groups). It opens the one
// Add Transaction sheet owned by AddTransactionProvider in the (app) layout
// (M3-F01). Outside that provider it renders but does nothing, so a stray
// render can never throw.

import { PlusIcon } from 'lucide-react';

import { useAddTransaction } from '@/components/transactions/add-transaction-provider';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';

export function AddTransactionButton({
  className,
  label = 'Add Transaction',
}: {
  className?: string;
  /** A different name where the shell's own button is also on screen. */
  label?: string;
}) {
  const sheet = useAddTransaction();
  return (
    <Button
      type="button"
      size="lg"
      aria-haspopup="dialog"
      className={cn('min-h-11 w-full', className)}
      onClick={() => {
        sheet?.open();
      }}
    >
      <PlusIcon aria-hidden />
      {label}
    </Button>
  );
}
