'use client';

// The recurring create / edit dialog (M8-F04): RecurringForm inside a Radix
// dialog, as components/goals/goal-dialog.tsx. The form mounts only while
// open, so every opening starts from the initial values.

import { PencilIcon, PlusIcon } from 'lucide-react';
import { useCallback, useRef, useState, type ComponentProps } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';

import { RecurringForm } from './recurring-form';

const BOTTOM_SHEET =
  'max-h-[90dvh] overflow-y-auto max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none sm:max-w-md';

export function RecurringDialog({
  label,
  ...form
}: Omit<ComponentProps<typeof RecurringForm>, 'onSaved' | 'onPendingChange'> & {
  /** What the list calls it. Set when editing. */
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A save in flight cannot be abandoned: closing would hide its outcome.
  const pendingRef = useRef(false);
  const onPendingChange = useCallback((pending: boolean) => {
    pendingRef.current = pending;
  }, []);
  const editing = label !== undefined;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && pendingRef.current) return;
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button
          ref={triggerRef}
          variant={editing ? 'outline' : 'default'}
          size={editing ? 'sm' : 'lg'}
          aria-label={editing ? `Edit ${label}` : undefined}
          className="min-h-11"
        >
          {editing ? <PencilIcon aria-hidden /> : <PlusIcon aria-hidden />}
          {editing ? 'Edit' : 'Add recurring'}
        </Button>
      </DialogTrigger>
      <DialogContent
        className={BOTTOM_SHEET}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const trigger = triggerRef.current;
          requestAnimationFrame(() => {
            if (trigger?.isConnected) trigger.focus();
            else document.querySelector<HTMLElement>('main h1')?.focus();
          });
        }}
      >
        <DialogHeader>
          <DialogTitle className="break-words">
            {editing ? `Edit ${label}` : 'Add something that repeats'}
          </DialogTitle>
          <DialogDescription>
            {editing
              ? 'Changes apply to what’s still to come. Transactions you already recorded stay as they are.'
              : 'It shows up in your timeline and counts in Safe to Spend. No transaction is recorded until you add one.'}
          </DialogDescription>
        </DialogHeader>
        <RecurringForm
          {...form}
          onPendingChange={onPendingChange}
          onSaved={() => {
            setOpen(false);
            toast.success(editing ? 'Saved.' : 'Added. We’ll look out for it.');
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
