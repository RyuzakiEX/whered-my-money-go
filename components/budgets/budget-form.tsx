'use client';

// The budget form (M5-F02). ONE component for create and edit: the modes
// differ only in initial values, the schema, the submit label, and the action
// the page hands in.
//
// Validation is the action's own schema (lib/validation/budgets, M5-B03),
// built for the profile currency: checked per field on blur and in full on
// submit, so the form and the server cannot disagree. The amount stays
// decimal text here; the shared parser turns it into minor units, on submit
// here and again in the action.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, useTransition, type SubmitEvent } from 'react';

import { ErrorSummary, SELECT_CLASSES } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import { DialogClose, DialogFooter } from '@/components/ui/dialog';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Minor } from '@/lib/core/money/parse';
import {
  currencySymbol,
  formatMinorForInput,
  formatMoney,
} from '@/lib/utils/format-money';
import {
  budgetCreateSchema,
  budgetUpdateSchema,
} from '@/lib/validation/budgets';

/** A category the picker offers, with the context the user chooses a limit by. */
export interface BudgetCategoryOption {
  readonly id: string;
  readonly name: string;
  /** Actual spend in this category so far this period. */
  readonly spentMinor: Minor;
  /** Last month's limit for this category, the suggestion; null for none. */
  readonly lastMonthMinor: Minor | null;
}

/** What the form edits and sends. The id and the month are bound by the page. */
export interface BudgetFormValues {
  categoryId: string;
  /** Decimal text as typed, e.g. `10,000`. */
  amount: string;
}

export type BudgetSaveResult =
  | { ok: true }
  | { ok: false; fields?: Record<string, string[]>; message?: string };

type FieldName = keyof BudgetFormValues;
type ErrorKey = FieldName | '_';
const FIELD_ORDER: readonly FieldName[] = ['categoryId', 'amount'];

const FORM_PROBLEM =
  "Something in this form isn't right. Check it and try again.";
// The save may have gone through before the response was lost: check, don't
// just retry into a "you already have a budget" error.
const NETWORK_FAILURE =
  "We couldn't confirm that it saved. Your details are still here; check your budgets before trying again.";

/** The amount to start from for a category: last month's limit, as text. */
export function suggestedAmount(
  option: BudgetCategoryOption | undefined,
  currency: SupportedCurrency,
): string {
  return option?.lastMonthMinor == null
    ? ''
    : formatMinorForInput(option.lastMonthMinor, currency);
}

export function BudgetForm({
  mode,
  budgetId,
  periodStart,
  monthName,
  initial,
  options,
  currency,
  saveAction,
  onSaved,
  onPendingChange,
}: {
  mode: 'create' | 'edit';
  /** Edit mode only: validated with the update schema, which requires it. */
  budgetId?: string;
  /** The month the budget is for: the page's period. */
  periodStart: string;
  /** `December`, for the spend line. */
  monthName: string;
  initial: BudgetFormValues;
  /**
   * The categories to offer: active expense categories without a budget this
   * month, plus — when editing — this budget's own.
   */
  options: readonly BudgetCategoryOption[];
  currency: SupportedCurrency;
  saveAction: (values: BudgetFormValues) => Promise<BudgetSaveResult>;
  onSaved: (values: BudgetFormValues) => void;
  /** Told when a save starts and ends, so the dialog can refuse to close. */
  onPendingChange?: (pending: boolean) => void;
}) {
  const [values, setValues] = useState(initial);
  // Until the user types an amount, picking a category fills in last month's.
  // A preset's suggestion is not the user's typing: switching category from
  // "Set a budget" must swap it too.
  const [amountTouched, setAmountTouched] = useState(mode === 'edit');
  const [errors, setErrors] = useState<Partial<Record<ErrorKey, string>>>({});
  const [message, setMessage] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const selected = options.find((option) => option.id === values.categoryId);
  const pristine =
    values.categoryId === initial.categoryId &&
    values.amount === initial.amount;

  function validate(next: BudgetFormValues): Partial<Record<ErrorKey, string>> {
    const result =
      mode === 'create'
        ? budgetCreateSchema(currency).safeParse({ ...next, periodStart })
        : budgetUpdateSchema(currency).safeParse({ ...next, id: budgetId });
    const found: Partial<Record<ErrorKey, string>> = {};
    if (!result.success) {
      for (const issue of result.error.issues) {
        const head = issue.path[0];
        const key = FIELD_ORDER.find((name) => name === head) ?? '_';
        found[key] ??= issue.message;
      }
    }
    return found;
  }

  function onBlur(key: FieldName) {
    if (values[key] === '' && !(key in errors)) return;
    const found = validate(values);
    setErrors((previous) => {
      const next = { ...previous };
      if (found[key]) next[key] = found[key];
      else Reflect.deleteProperty(next, key);
      return next;
    });
  }

  function pickCategory(categoryId: string) {
    // A suggestion replaces the amount, and any error about the old one.
    if (!amountTouched) {
      setErrors((previous) => {
        const next = { ...previous };
        Reflect.deleteProperty(next, 'amount');
        return next;
      });
    }
    setValues((previous) => ({
      categoryId,
      amount: amountTouched
        ? previous.amount
        : suggestedAmount(
            options.find((option) => option.id === categoryId),
            currency,
          ),
    }));
  }

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(undefined);
    const found = validate(values);
    const firstInvalid = FIELD_ORDER.find((key) => found[key]);
    setErrors(found);
    if (firstInvalid) {
      document.getElementById(firstInvalid)?.focus();
      return;
    }
    if (found._) {
      setMessage(FORM_PROBLEM);
      return;
    }

    startTransition(async () => {
      onPendingChange?.(true);
      let result: BudgetSaveResult;
      try {
        result = await saveAction(values);
      } catch {
        result = { ok: false, message: NETWORK_FAILURE };
        // It may have saved: refresh, so the picker stops offering a
        // category that may now have a budget.
        router.refresh();
      } finally {
        onPendingChange?.(false);
      }
      if (result.ok) {
        onSaved(values);
        return;
      }
      // Server field errors (the duplicate, an income category) sit on their
      // fields; anything else is one message at the top.
      const serverErrors: Partial<Record<FieldName, string>> = {};
      for (const key of FIELD_ORDER) {
        const first = result.fields?.[key]?.[0];
        if (first) serverErrors[key] = first;
      }
      setErrors(serverErrors);
      const firstServerError = FIELD_ORDER.find((key) => serverErrors[key]);
      if (firstServerError) document.getElementById(firstServerError)?.focus();
      const otherField = Object.entries(result.fields ?? {}).find(
        ([key]) => !FIELD_ORDER.includes(key as FieldName),
      )?.[1]?.[0];
      setMessage(
        result.message ??
          otherField ??
          (firstServerError
            ? undefined
            : "We couldn't save that. Nothing changed; try again."),
      );
    });
  }

  const noOptions = mode === 'create' && options.length === 0;
  const amountDescribedBy =
    [
      selected?.lastMonthMinor != null ? 'amount-suggestion' : null,
      errors.amount ? 'amount-error' : null,
    ]
      .filter(Boolean)
      .join(' ') || undefined;
  const categoryDescribedBy =
    [
      selected ? 'categoryId-spent' : null,
      errors.categoryId ? 'categoryId-error' : null,
    ]
      .filter(Boolean)
      .join(' ') || undefined;

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <ErrorSummary message={message} />

      {noOptions ? (
        <p className="text-sm text-muted-foreground">
          No spending category is free for {monthName}: each one already has a
          budget, or there are none yet.{' '}
          <Link
            href="/settings/categories"
            className="underline underline-offset-4"
          >
            Manage categories
          </Link>
        </p>
      ) : (
        <>
          <Field data-invalid={errors.categoryId ? true : undefined}>
            <FieldLabel htmlFor="categoryId">Category</FieldLabel>
            <select
              id="categoryId"
              name="categoryId"
              className={SELECT_CLASSES}
              value={values.categoryId}
              aria-invalid={errors.categoryId ? true : undefined}
              aria-describedby={categoryDescribedBy}
              onChange={(e) => {
                pickCategory(e.target.value);
              }}
              onBlur={() => {
                onBlur('categoryId');
              }}
            >
              {mode === 'create' ? (
                <option value="" disabled>
                  Pick a spending category
                </option>
              ) : null}
              {options.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.name}
                </option>
              ))}
            </select>
            {selected ? (
              <FieldDescription id="categoryId-spent">
                Spent so far in {monthName}:{' '}
                <span className="tabular-nums">
                  {formatMoney(selected.spentMinor, currency)}
                </span>
              </FieldDescription>
            ) : null}
            {errors.categoryId ? (
              <FieldError id="categoryId-error">{errors.categoryId}</FieldError>
            ) : null}
          </Field>

          <Field data-invalid={errors.amount ? true : undefined}>
            <FieldLabel htmlFor="amount">Monthly limit</FieldLabel>
            <div className="relative">
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground"
              >
                {currencySymbol(currency)}
              </span>
              <Input
                id="amount"
                name="amount"
                inputMode="decimal"
                autoComplete="off"
                className="h-11 pl-8"
                value={values.amount}
                aria-invalid={errors.amount ? true : undefined}
                aria-describedby={amountDescribedBy}
                onChange={(e) => {
                  setAmountTouched(true);
                  setValues((previous) => ({
                    ...previous,
                    amount: e.target.value,
                  }));
                }}
                onBlur={() => {
                  onBlur('amount');
                }}
              />
            </div>
            {selected?.lastMonthMinor != null ? (
              <FieldDescription id="amount-suggestion">
                Last month’s limit was{' '}
                <span className="tabular-nums">
                  {formatMoney(selected.lastMonthMinor, currency)}
                </span>
                .
              </FieldDescription>
            ) : null}
            {errors.amount ? (
              <FieldError id="amount-error">{errors.amount}</FieldError>
            ) : null}
          </Field>
        </>
      )}

      <DialogFooter className="max-sm:rounded-b-none">
        <DialogClose asChild>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={pending}
          >
            Cancel
          </Button>
        </DialogClose>
        {noOptions ? null : (
          <Button
            type="submit"
            className={cn('h-11', pending && 'cursor-progress')}
            // A create prefilled from last month is ready to save as it is.
            disabled={(mode === 'edit' && pristine) || pending}
          >
            {pending
              ? 'Saving…'
              : mode === 'create'
                ? 'Add budget'
                : 'Save changes'}
          </Button>
        )}
      </DialogFooter>
    </form>
  );
}
