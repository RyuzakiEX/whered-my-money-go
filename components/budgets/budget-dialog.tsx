'use client';

// The budget create / edit dialog (M5-F02): BudgetForm inside a Radix dialog,
// which traps focus, closes on Escape, and returns focus to the trigger. The
// form mounts only while open, so every opening starts from the initial
// values. Under 640px the same dialog is a bottom sheet, as the account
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

import {
  BudgetForm,
  suggestedAmount,
  type BudgetCategoryOption,
  type BudgetFormValues,
  type BudgetSaveResult,
} from './budget-form';

const BOTTOM_SHEET =
  'max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:max-h-[90dvh] max-sm:overflow-y-auto sm:max-w-md';

type DialogProps = {
  currency: SupportedCurrency;
  periodStart: string;
  /** `December 2026`, for the title. */
  monthLabel: string;
  /** `December`, for the spend line. */
  monthName: string;
  options: readonly BudgetCategoryOption[];
  saveAction: (values: BudgetFormValues) => Promise<BudgetSaveResult>;
  triggerClassName?: string;
} & (
  | {
      mode: 'create';
      /** Start on this category, as "Set a budget" on unbudgeted spend does. */
      presetCategory?: { id: string; name: string };
    }
  | {
      mode: 'edit';
      budgetId: string;
      categoryName: string;
      initial: BudgetFormValues;
    }
);

export function BudgetDialog(props: DialogProps) {
  const [open, setOpen] = useState(false);
  const { mode, currency, options, saveAction, triggerClassName } = props;
  const editing = mode === 'edit';
  const triggerRef = useRef<HTMLButtonElement>(null);
  // A save in flight cannot be abandoned: closing would hide its outcome.
  const pendingRef = useRef(false);
  // A create from "Set a budget" removes its own trigger (the row becomes a
  // budget), so focus goes to the page's live "Add budget" instead.
  const savedRef = useRef(false);
  const onPendingChange = useCallback((pending: boolean) => {
    pendingRef.current = pending;
  }, []);

  const preset = !editing ? props.presetCategory : undefined;
  const initial: BudgetFormValues = editing
    ? props.initial
    : {
        categoryId: preset?.id ?? '',
        amount: suggestedAmount(
          options.find((option) => option.id === preset?.id),
          currency,
        ),
      };
  const nameOf = (id: string) =>
    options.find((option) => option.id === id)?.name ?? 'That category';

  function onSaved(values: BudgetFormValues) {
    savedRef.current = true;
    setOpen(false);
    const name = nameOf(values.categoryId);
    toast.success(
      editing
        ? `Saved. ${name}'s budget is up to date.`
        : `${name} has a budget now. We'll keep count.`,
    );
  }

  const triggerLabel = editing
    ? `Edit the ${props.categoryName} budget`
    : preset
      ? `Set a budget for ${preset.name}`
      : undefined;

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
          data-budget-trigger={editing ? 'edit' : preset ? 'preset' : 'create'}
          variant={editing || preset ? 'outline' : 'default'}
          size={editing || preset ? 'sm' : 'lg'}
          aria-label={triggerLabel}
          className={cn('min-h-11', triggerClassName)}
        >
          {editing ? <PencilIcon aria-hidden /> : <PlusIcon aria-hidden />}
          {editing ? 'Edit' : preset ? 'Set a budget' : 'Add budget'}
        </Button>
      </DialogTrigger>
      <DialogContent
        className={BOTTOM_SHEET}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const trigger = triggerRef.current;
          const presetSaved = savedRef.current && preset !== undefined;
          savedRef.current = false;
          requestAnimationFrame(() => {
            const create = document.querySelector<HTMLElement>(
              '[data-budget-trigger="create"]',
            );
            if (!presetSaved && trigger?.isConnected) trigger.focus();
            else if (create) create.focus();
            else document.querySelector<HTMLElement>('main h1')?.focus();
          });
        }}
      >
        <DialogHeader>
          <DialogTitle>
            {editing
              ? `Edit the ${props.categoryName} budget`
              : `Add a budget for ${props.monthLabel}`}
          </DialogTitle>
          <DialogDescription>
            {editing
              ? 'Change the limit or move it to another category.'
              : `Pick a spending category and how much it gets in ${props.monthName}.`}
          </DialogDescription>
        </DialogHeader>
        <BudgetForm
          mode={mode}
          periodStart={props.periodStart}
          monthName={props.monthName}
          currency={currency}
          options={options}
          initial={initial}
          saveAction={saveAction}
          onSaved={onSaved}
          onPendingChange={onPendingChange}
          {...(editing ? { budgetId: props.budgetId } : {})}
        />
      </DialogContent>
    </Dialog>
  );
}
