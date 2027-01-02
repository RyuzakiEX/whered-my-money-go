'use client';

// The recurring form (M8-F04). One component for create and edit. Validation
// is the action's own schema (lib/validation/recurring), so the form and the
// server cannot disagree, and the next dates are previewed as the schedule is
// typed.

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
import { FREQUENCIES } from '@/lib/core/recurrence';
import { currencySymbol } from '@/lib/utils/format-money';
import { EARLIEST_DATE, LATEST_DATE } from '@/lib/validation/calendar-date';
import {
  RECURRING_MESSAGES,
  createRecurringSchema,
  updateRecurringSchema,
} from '@/lib/validation/recurring';

import { OccurrencePreview } from './occurrence-preview';
import { RECURRING_TEMPLATES, templateValues } from './recurring-templates';
import {
  FREQUENCY_LABEL,
  RECURRING_UNCONFIRMED,
  recurringPayload,
  type RecurringFormValues,
  type RecurringSaveResult,
} from './recurring-values';

export interface RecurringFormAccount {
  readonly id: string;
  readonly name: string;
  readonly currency: string;
}

export interface RecurringFormCategory {
  readonly id: string;
  readonly name: string;
  readonly type: 'income' | 'expense';
}

type FieldName = Exclude<keyof RecurringFormValues, 'type' | 'currency'>;
type Errors = Partial<Record<FieldName | '_', string>>;

/** In on-screen order: focus goes to the first error. */
const FIELD_ORDER: readonly FieldName[] = [
  'description',
  'amount',
  'accountId',
  'categoryId',
  'frequency',
  'startOn',
  'endOn',
];

const fieldId = (field: FieldName) => `recurring-${field}`;

/** One message per field; `type` and `currency` are the whole form's. */
function errorsFrom(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): Errors {
  const errors: Errors = {};
  for (const issue of issues) {
    const key = FIELD_ORDER.find((name) => name === issue.path[0]) ?? '_';
    errors[key] ??= issue.message;
  }
  return errors;
}

export function RecurringForm({
  ruleId,
  initial,
  today,
  accounts,
  categories,
  scheduleLocked,
  saveAction,
  onSaved,
  onPendingChange,
}: {
  /** Set when editing: validated with the update schema, which requires it. */
  ruleId?: string;
  initial: RecurringFormValues;
  /** The user's calendar date, for the preview. */
  today: string;
  accounts: readonly RecurringFormAccount[];
  categories: readonly RecurringFormCategory[];
  /** A payment is recorded: the server refuses a new type or schedule. */
  scheduleLocked: boolean;
  saveAction: (values: RecurringFormValues) => Promise<RecurringSaveResult>;
  onSaved: (values: RecurringFormValues) => void;
  /** Told when a save starts and ends, so the dialog can refuse to close. */
  onPendingChange: (pending: boolean) => void;
}) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Errors>({});
  const [message, setMessage] = useState<string | undefined>();
  /** The template last chosen, to say what it did. */
  const [filledIn, setFilledIn] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const router = useRouter();
  const editing = ruleId !== undefined;
  const pristine = (Object.keys(initial) as (keyof typeof initial)[]).every(
    (key) => values[key] === initial[key],
  );

  function change(next: Partial<RecurringFormValues>) {
    setValues((previous) => ({ ...previous, ...next }));
  }

  /** Shows what is wrong, and moves to the first field that is. */
  function show(found: Errors, fallback?: string) {
    setErrors(found);
    setMessage(found._ ?? fallback);
    const first = FIELD_ORDER.find((key) => found[key]);
    if (first) document.getElementById(fieldId(first))?.focus();
  }

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const payload = recurringPayload(values);
    const checked = editing
      ? updateRecurringSchema.safeParse({ id: ruleId, ...payload })
      : createRecurringSchema.safeParse(payload);
    const found: Errors = checked.success
      ? {}
      : errorsFrom(checked.error.issues);
    // A date the browser cannot read arrives as '', which would otherwise
    // save as "no end date". An empty start date is refused as it is.
    const end = document.getElementById(fieldId('endOn'));
    if (end instanceof HTMLInputElement && end.validity.badInput) {
      found.endOn = RECURRING_MESSAGES.endInvalid;
    }
    if (Object.keys(found).length > 0) {
      show(found);
      return;
    }
    show({});
    startTransition(async () => {
      onPendingChange(true);
      let result: RecurringSaveResult;
      try {
        result = await saveAction(values);
      } catch {
        result = { ok: false, message: RECURRING_UNCONFIRMED };
        router.refresh();
      } finally {
        onPendingChange(false);
      }
      if (result.ok) {
        onSaved(values);
        return;
      }
      show(
        errorsFrom(
          Object.entries(result.fields ?? {}).flatMap(([field, messages]) =>
            messages.map((text) => ({ path: [field], message: text })),
          ),
        ),
        result.message,
      );
    });
  }

  const invalid = (field: FieldName) => (errors[field] ? true : undefined);
  /** The attributes every control shares. */
  const control = (field: FieldName, ...describedBy: string[]) => ({
    id: fieldId(field),
    'aria-invalid': invalid(field),
    'aria-describedby':
      [...describedBy, errors[field] ? `${fieldId(field)}-error` : '']
        .filter(Boolean)
        .join(' ') || undefined,
    value: values[field],
  });
  const error = (field: FieldName) =>
    errors[field] ? (
      <FieldError id={`${fieldId(field)}-error`}>{errors[field]}</FieldError>
    ) : null;
  const lockedBy = scheduleLocked ? ['recurring-locked'] : [];
  const optional = (
    <span className="font-normal text-muted-foreground">(optional)</span>
  );

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <ErrorSummary message={message} />

      {editing ? null : (
        <div
          role="group"
          aria-labelledby="recurring-templates"
          className="flex flex-col gap-2"
        >
          <p id="recurring-templates" className="text-sm font-medium">
            Start from a common one
          </p>
          <div className="flex flex-wrap gap-2">
            {RECURRING_TEMPLATES.map((template) => (
              <Button
                key={template.name}
                type="button"
                variant="outline"
                className="min-h-11"
                disabled={pending}
                onClick={() => {
                  change(templateValues(template, categories));
                  // What was wrong may not be any more.
                  setErrors({});
                  setMessage(undefined);
                  setFilledIn(template.name);
                }}
              >
                {template.name}
              </Button>
            ))}
          </div>
          <p role="status" className="text-sm text-muted-foreground">
            {filledIn
              ? `${filledIn} filled in. Add the amount, and check the dates.`
              : 'It fills in everything but the amount, account and dates.'}
          </p>
        </div>
      )}

      {scheduleLocked ? (
        <p
          id="recurring-locked"
          className="rounded-lg bg-muted px-3 py-2 text-sm"
        >
          You’ve recorded a payment for this, so its type, start date and how
          often it repeats can’t change. To change them, give this one an end
          date and add a new one.
        </p>
      ) : null}

      <fieldset
        disabled={scheduleLocked}
        aria-describedby={lockedBy[0]}
        className="flex flex-col gap-2"
      >
        <legend className="mb-2 text-sm font-medium">Type</legend>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
          {(['expense', 'income'] as const).map((type) => (
            <label
              key={type}
              className={cn(
                'flex min-h-11 cursor-pointer items-center justify-center rounded-md text-sm font-medium text-muted-foreground has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50 has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
                values.type === type &&
                  'bg-background text-foreground shadow-sm',
              )}
            >
              <input
                type="radio"
                name="recurring-type"
                value={type}
                className="sr-only"
                checked={values.type === type}
                onChange={() => {
                  // A category of the other type cannot stay chosen.
                  change({ type, categoryId: '' });
                }}
              />
              {type === 'expense' ? 'Expense' : 'Income'}
            </label>
          ))}
        </div>
      </fieldset>

      <Field data-invalid={invalid('description')}>
        <FieldLabel htmlFor={fieldId('description')}>
          Name {optional}
        </FieldLabel>
        <Input
          {...control('description')}
          autoComplete="off"
          className="h-11"
          placeholder={values.type === 'income' ? 'Salary' : 'Rent'}
          onChange={(e) => {
            change({ description: e.target.value });
          }}
        />
        {error('description')}
      </Field>

      <Field data-invalid={invalid('amount')}>
        <FieldLabel htmlFor={fieldId('amount')}>Amount</FieldLabel>
        <div className="relative">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground"
          >
            {currencySymbol(values.currency)}
          </span>
          <Input
            {...control('amount')}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            className="h-11 pl-8"
            onChange={(e) => {
              change({ amount: e.target.value });
            }}
          />
        </div>
        {error('amount')}
      </Field>

      <Field data-invalid={invalid('accountId')}>
        <FieldLabel htmlFor={fieldId('accountId')}>Account</FieldLabel>
        <select
          {...control('accountId')}
          className={SELECT_CLASSES}
          onChange={(e) => {
            const account = accounts.find((a) => a.id === e.target.value);
            if (account) {
              change({ accountId: account.id, currency: account.currency });
            }
          }}
        >
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name} ({account.currency})
            </option>
          ))}
        </select>
        {error('accountId')}
      </Field>

      <Field data-invalid={invalid('categoryId')}>
        <FieldLabel htmlFor={fieldId('categoryId')}>Category</FieldLabel>
        <select
          {...control('categoryId')}
          className={SELECT_CLASSES}
          onChange={(e) => {
            change({ categoryId: e.target.value });
          }}
        >
          <option value="">Uncategorised</option>
          {categories
            .filter((category) => category.type === values.type)
            .map((category) => (
              <option key={category.id} value={category.id}>
                {category.name}
              </option>
            ))}
        </select>
        {error('categoryId')}
      </Field>

      <Field data-invalid={invalid('frequency')}>
        <FieldLabel htmlFor={fieldId('frequency')}>Repeats</FieldLabel>
        <select
          {...control('frequency', ...lockedBy)}
          className={cn(
            SELECT_CLASSES,
            'disabled:cursor-not-allowed disabled:opacity-50',
          )}
          disabled={scheduleLocked}
          onChange={(e) => {
            const frequency = FREQUENCIES.find((f) => f === e.target.value);
            if (frequency) change({ frequency });
          }}
        >
          {FREQUENCIES.map((frequency) => (
            <option key={frequency} value={frequency}>
              {FREQUENCY_LABEL[frequency]}
            </option>
          ))}
        </select>
        {error('frequency')}
      </Field>

      <Field data-invalid={invalid('startOn')}>
        <FieldLabel htmlFor={fieldId('startOn')}>Starts on</FieldLabel>
        <Input
          {...control('startOn', `${fieldId('startOn')}-hint`, ...lockedBy)}
          type="date"
          className="h-11"
          min={EARLIEST_DATE}
          max={LATEST_DATE}
          disabled={scheduleLocked}
          onChange={(e) => {
            change({ startOn: e.target.value });
          }}
        />
        <FieldDescription id={`${fieldId('startOn')}-hint`}>
          Every date is counted from this one. It can be in the past.
        </FieldDescription>
        {error('startOn')}
      </Field>

      <Field data-invalid={invalid('endOn')}>
        <FieldLabel htmlFor={fieldId('endOn')}>Ends on {optional}</FieldLabel>
        <Input
          {...control('endOn', `${fieldId('endOn')}-hint`)}
          type="date"
          className="h-11"
          min={EARLIEST_DATE}
          max={LATEST_DATE}
          onChange={(e) => {
            change({ endOn: e.target.value });
          }}
        />
        <FieldDescription id={`${fieldId('endOn')}-hint`}>
          Leave it empty if it keeps going.
        </FieldDescription>
        {error('endOn')}
      </Field>

      <OccurrencePreview
        frequency={values.frequency}
        startOn={values.startOn}
        endOn={values.endOn}
        today={today}
      />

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
          className="h-11"
          disabled={pending || (editing && pristine)}
        >
          {pending ? 'Saving…' : editing ? 'Save changes' : 'Add recurring'}
        </Button>
      </DialogFooter>
    </form>
  );
}
