'use client';

// The goal create / edit dialog (M6-F02): GoalForm inside a Radix dialog,
// which traps focus, closes on Escape, and returns focus to the trigger. The
// form mounts only while open, so every opening starts from the initial
// values. Under 640px the same dialog is a bottom sheet, as the budget
// dialog is.

import { PencilIcon, PlusIcon } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Minor } from '@/lib/core/money/parse';

import {
  GoalForm,
  type GoalFormValues,
  type GoalSaveResult,
} from './goal-form';

const BOTTOM_SHEET =
  'max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:max-h-[90dvh] max-sm:overflow-y-auto sm:max-w-md';

const EMPTY: GoalFormValues = {
  name: '',
  targetAmount: '',
  targetDate: '',
  displayOrder: '',
};

type DialogProps = {
  today: string;
  currency: SupportedCurrency;
  saveAction: (values: GoalFormValues) => Promise<GoalSaveResult>;
  triggerClassName?: string;
} & (
  | { mode: 'create' }
  | {
      mode: 'edit';
      goalId: string;
      goalName: string;
      savedMinor: Minor;
      initial: GoalFormValues;
    }
);

export function GoalDialog(props: DialogProps) {
  const [open, setOpen] = useState(false);
  const { mode, today, currency, saveAction, triggerClassName } = props;
  const editing = mode === 'edit';
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A save in flight cannot be abandoned: closing would hide its outcome.
  const pendingRef = useRef(false);
  const onPendingChange = useCallback((pending: boolean) => {
    pendingRef.current = pending;
  }, []);

  function onSaved(values: GoalFormValues) {
    setOpen(false);
    const name = values.name.trim();
    toast.success(
      editing ? `Saved. ${name} is up to date.` : `${name} is on the board.`,
    );
  }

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
          data-goal-trigger={editing ? 'edit' : 'create'}
          variant={editing ? 'outline' : 'default'}
          size={editing ? 'sm' : 'lg'}
          aria-label={editing ? `Edit ${props.goalName}` : undefined}
          className={cn('min-h-11', triggerClassName)}
        >
          {editing ? <PencilIcon aria-hidden /> : <PlusIcon aria-hidden />}
          {editing ? 'Edit' : 'Add goal'}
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
          <DialogTitle>
            {editing ? `Edit ${props.goalName}` : 'Add a goal'}
          </DialogTitle>
          <DialogDescription>
            {editing
              ? 'Change the name, the target, or the date.'
              : 'Name it, give it a number, and a date if it has one.'}
          </DialogDescription>
        </DialogHeader>
        <GoalForm
          mode={mode}
          today={today}
          currency={currency}
          savedMinor={editing ? props.savedMinor : 0}
          initial={editing ? props.initial : EMPTY}
          saveAction={saveAction}
          onSaved={onSaved}
          onPendingChange={onPendingChange}
          {...(editing ? { goalId: props.goalId } : {})}
        />
      </DialogContent>
    </Dialog>
  );
}
