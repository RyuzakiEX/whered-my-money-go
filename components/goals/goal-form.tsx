'use client';

// The goal form (M6-F02). ONE component for create and edit: the modes differ
// in initial values, the schema, the submit label, and the action the page
// hands in.
//
// Validation is the action's own schema (lib/validation/goals, M6-B03), built
// for the goal's currency: per field on blur, in full on submit, so the form
// and the server cannot disagree. As the user types the amount or picks a
// date, the monthly contribution the goal needs is shown live — goalPlan runs
// lib/core's projectGoal on the typed values, so it is the card's own figure.

import { useState, useTransition, type SubmitEvent } from 'react';
import { useRouter } from 'next/navigation';

import { ErrorSummary } from '@/components/auth/form-parts';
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
import { goalPlan } from '@/lib/utils/goal-copy';
import { currencySymbol } from '@/lib/utils/format-money';
import { goalCreateSchema, goalUpdateSchema } from '@/lib/validation/goals';
import { parsePositiveAmount } from '@/lib/validation/money';

import {
  goalPayload,
  type GoalFormValues,
  type GoalSaveResult,
} from './goal-values';

export type { GoalFormValues, GoalSaveResult };

type FieldName = keyof GoalFormValues;
type ErrorKey = FieldName | '_';
const FIELD_ORDER: readonly FieldName[] = [
  'name',
  'targetAmount',
  'targetDate',
  'displayOrder',
];

const FORM_PROBLEM =
  "Something in this form isn't right. Check it and try again.";
// The save may have gone through before the response was lost: check, don't
// just retry into a "you already have a goal with this name" error.
const NETWORK_FAILURE =
  "We couldn't confirm that it saved. Your details are still here; check your goals before trying again.";

export function GoalForm({
  mode,
  goalId,
  initial,
  today,
  currency,
  savedMinor,
  saveAction,
  onSaved,
  onPendingChange,
}: {
  mode: 'create' | 'edit';
  /** Edit mode only: validated with the update schema, which requires it. */
  goalId?: string;
  initial: GoalFormValues;
  /** The user's local today, from the page: the projection's `today`. */
  today: string;
  /** The profile's on create; the goal's own on edit. */
  currency: SupportedCurrency;
  /** What the goal already holds (0 on create), for the live figure. */
  savedMinor: Minor;
  saveAction: (values: GoalFormValues) => Promise<GoalSaveResult>;
  onSaved: (values: GoalFormValues) => void;
  /** Told when a save starts and ends, so the dialog can refuse to close. */
  onPendingChange?: (pending: boolean) => void;
}) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Partial<Record<ErrorKey, string>>>({});
  const [message, setMessage] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const pristine = FIELD_ORDER.every((key) => values[key] === initial[key]);

  function validate(next: GoalFormValues): Partial<Record<ErrorKey, string>> {
    const payload = goalPayload(next);
    const result =
      mode === 'create'
        ? goalCreateSchema(currency).safeParse(payload)
        : goalUpdateSchema(currency).safeParse({
            ...payload,
            // An edit must say where the goal sits; blank keeps the top.
            displayOrder: payload.displayOrder ?? 0,
            id: goalId,
          });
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

  function set(key: FieldName, value: string) {
    setValues((previous) => ({ ...previous, [key]: value }));
  }

  // The live commitment: only once the amount parses and the date is real.
  const amount = parsePositiveAmount(values.targetAmount, currency);
  const date = values.targetDate.trim();
  const plan =
    amount.ok && (date === '' || /^\d{4}-\d{2}-\d{2}$/.test(date))
      ? safePlan({
          today,
          currency,
          targetAmountMinor: amount.minor,
          savedMinor,
          targetDate: date === '' ? null : date,
        })
      : null;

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
      let result: GoalSaveResult;
      try {
        result = await saveAction(values);
      } catch {
        result = { ok: false, message: NETWORK_FAILURE };
        router.refresh();
      } finally {
        onPendingChange?.(false);
      }
      if (result.ok) {
        onSaved(values);
        return;
      }
      // Server field errors (the duplicate name) sit on their fields;
      // anything else is one message at the top.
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

  const describedBy = (...ids: (string | false | undefined)[]) =>
    ids.filter(Boolean).join(' ') || undefined;

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <ErrorSummary message={message} />

      <Field data-invalid={errors.name ? true : undefined}>
        <FieldLabel htmlFor="name">Name</FieldLabel>
        <Input
          id="name"
          name="name"
          autoComplete="off"
          maxLength={80}
          className="h-11"
          placeholder="Japan Trip"
          value={values.name}
          aria-invalid={errors.name ? true : undefined}
          aria-describedby={describedBy(errors.name && 'name-error')}
          onChange={(e) => {
            set('name', e.target.value);
          }}
          onBlur={() => {
            onBlur('name');
          }}
        />
        {errors.name ? (
          <FieldError id="name-error">{errors.name}</FieldError>
        ) : null}
      </Field>

      <Field data-invalid={errors.targetAmount ? true : undefined}>
        <FieldLabel htmlFor="targetAmount">Target amount</FieldLabel>
        <div className="relative">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground"
          >
            {currencySymbol(currency)}
          </span>
          <Input
            id="targetAmount"
            name="targetAmount"
            inputMode="decimal"
            autoComplete="off"
            className="h-11 pl-8"
            value={values.targetAmount}
            aria-invalid={errors.targetAmount ? true : undefined}
            aria-describedby={describedBy(
              errors.targetAmount && 'targetAmount-error',
            )}
            onChange={(e) => {
              set('targetAmount', e.target.value);
            }}
            onBlur={() => {
              onBlur('targetAmount');
            }}
          />
        </div>
        {errors.targetAmount ? (
          <FieldError id="targetAmount-error">{errors.targetAmount}</FieldError>
        ) : null}
      </Field>

      <Field data-invalid={errors.targetDate ? true : undefined}>
        <FieldLabel htmlFor="targetDate">
          Target date <span className="text-muted-foreground">(optional)</span>
        </FieldLabel>
        <Input
          id="targetDate"
          name="targetDate"
          type="date"
          className="h-11"
          value={values.targetDate}
          aria-invalid={errors.targetDate ? true : undefined}
          aria-describedby={describedBy(
            'targetDate-hint',
            plan?.pastDue && 'targetDate-past',
            errors.targetDate && 'targetDate-error',
          )}
          onChange={(e) => {
            set('targetDate', e.target.value);
          }}
          onBlur={() => {
            onBlur('targetDate');
          }}
        />
        <FieldDescription id="targetDate-hint">
          Leave it empty to save at your own pace.
        </FieldDescription>
        {plan?.pastDue ? (
          <FieldDescription id="targetDate-past">
            That date has passed. That&apos;s fine: the goal will show as
            behind, and you can keep adding to it.
          </FieldDescription>
        ) : null}
        {errors.targetDate ? (
          <FieldError id="targetDate-error">{errors.targetDate}</FieldError>
        ) : null}
      </Field>

      <p
        data-testid="goal-plan"
        aria-live="polite"
        className={cn(
          'rounded-md border px-3 py-2 text-sm tabular-nums',
          plan?.required ? 'border-border' : 'border-transparent',
        )}
      >
        {plan?.required ??
          (amount.ok && date === ''
            ? 'No deadline: put in what you can, when you can.'
            : '')}
      </p>

      <Field data-invalid={errors.displayOrder ? true : undefined}>
        <FieldLabel htmlFor="displayOrder">Priority</FieldLabel>
        <Input
          id="displayOrder"
          name="displayOrder"
          inputMode="numeric"
          autoComplete="off"
          className="h-11 w-28"
          placeholder="0"
          value={values.displayOrder}
          aria-invalid={errors.displayOrder ? true : undefined}
          aria-describedby={describedBy(
            'displayOrder-hint',
            errors.displayOrder && 'displayOrder-error',
          )}
          onChange={(e) => {
            set('displayOrder', e.target.value);
          }}
          onBlur={() => {
            onBlur('displayOrder');
          }}
        />
        <FieldDescription id="displayOrder-hint">
          Lower numbers show first on the goals page.
        </FieldDescription>
        {errors.displayOrder ? (
          <FieldError id="displayOrder-error">{errors.displayOrder}</FieldError>
        ) : null}
      </Field>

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
        <Button
          type="submit"
          className={cn('h-11', pending && 'cursor-progress')}
          disabled={(mode === 'edit' && pristine) || pending}
        >
          {pending
            ? 'Saving…'
            : mode === 'create'
              ? 'Add goal'
              : 'Save changes'}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A date the browser accepts but the calendar does not (or out of range) shows no figure. */
function safePlan(input: Parameters<typeof goalPlan>[0]) {
  try {
    return goalPlan(input);
  } catch {
    return null;
  }
}
