'use client';

// The transaction form's fields (M3-F01). Controlled: the draft lives with
// the sheet, so it survives the sheet closing for an optimistic save and
// coming back on failure with everything the user typed. One field list for
// every kind; M3-F04's edit mode reuses it.
//
// The kind switch is a radio group drawn as a segmented control, not Radix
// Tabs: tabs point aria-controls at a panel per tab, and this form has one
// shared panel, so tabs would ship broken ARIA.

import type { SubmitEvent } from 'react';

import { ErrorSummary, SELECT_CLASSES } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { EARLIEST_DATE, LATEST_DATE } from '@/lib/validation/calendar-date';
import { currencySymbol } from '@/lib/utils/format-money';

import {
  draftCurrency,
  type DraftErrors,
  type DraftField,
  type FormAccount,
  type FormCategory,
  type TransactionDraft,
  type TransactionKind,
} from './transaction-draft';

const KINDS: readonly { value: TransactionKind; label: string }[] = [
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
  { value: 'transfer', label: 'Transfer' },
];

/** The id of a field's input: prefixed, so no other form on the page collides. */
export const fieldId = (field: DraftField) => `tx-${field}`;

/** The submit button, for focus to land on. */
export const SUBMIT_ID = 'tx-submit';

function describedBy(...ids: (string | false | undefined)[]) {
  return ids.filter(Boolean).join(' ') || undefined;
}

export function TransactionForm({
  draft,
  onChange,
  errors,
  message,
  accounts,
  categories,
  today,
  pending,
  submitLabel,
  onSubmit,
  onCancel,
  allowTransfer = true,
  fixedType = false,
}: {
  draft: TransactionDraft;
  onChange: (next: TransactionDraft) => void;
  errors: DraftErrors;
  message: string | undefined;
  accounts: readonly FormAccount[];
  categories: readonly FormCategory[];
  /** The user's calendar date: a later date is scheduled. */
  today: string;
  pending: boolean;
  submitLabel: string;
  onSubmit: () => void;
  onCancel: () => void;
  /** False when editing: a transfer leg is not edited (M3-B07). */
  allowTransfer?: boolean;
  /** True when recording a recurring bill: its type and category are set. */
  fixedType?: boolean;
}) {
  const currency = draftCurrency(draft, accounts);
  const isTransfer = draft.kind === 'transfer';
  const scheduled = draft.occurredOn > today;
  const pickable = categories.filter((c) => c.type === draft.kind);

  function set<K extends keyof TransactionDraft>(
    key: K,
    value: TransactionDraft[K],
  ) {
    const next = { ...draft, [key]: value };
    // A category of the other type cannot stay chosen.
    if (
      key === 'kind' &&
      !categories.some((c) => c.id === next.categoryId && c.type === next.kind)
    ) {
      next.categoryId = '';
    }
    onChange(next);
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    onSubmit();
  }

  const error = (field: DraftField) =>
    errors[field] ? (
      <FieldError id={`${fieldId(field)}-error`}>{errors[field]}</FieldError>
    ) : null;
  const invalid = (field: DraftField) => (errors[field] ? true : undefined);
  const errorId = (field: DraftField) =>
    errors[field] ? `${fieldId(field)}-error` : undefined;

  function accountSelect(
    field: 'accountId' | 'fromAccountId' | 'toAccountId',
    label: string,
  ) {
    return (
      <Field data-invalid={invalid(field)}>
        <FieldLabel htmlFor={fieldId(field)}>{label}</FieldLabel>
        <select
          id={fieldId(field)}
          className={SELECT_CLASSES}
          value={draft[field]}
          aria-invalid={invalid(field)}
          aria-describedby={errorId(field)}
          onChange={(e) => {
            set(field, e.target.value);
          }}
        >
          {draft[field] === '' ? (
            <option value="">Pick an account</option>
          ) : null}
          {accounts.map((account) => (
            <option key={account.id} value={account.id}>
              {account.name} ({account.currency})
            </option>
          ))}
        </select>
        {error(field)}
      </Field>
    );
  }

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-5">
      <ErrorSummary message={message} />

      {fixedType ? null : (
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">Type</legend>
          <div
            className={cn(
              'grid gap-1 rounded-lg bg-muted p-1',
              allowTransfer ? 'grid-cols-3' : 'grid-cols-2',
            )}
          >
            {KINDS.filter((k) => allowTransfer || k.value !== 'transfer').map(
              ({ value, label }) => (
                <label
                  key={value}
                  className={cn(
                    'flex min-h-11 cursor-pointer items-center justify-center rounded-md text-sm font-medium text-muted-foreground has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
                    draft.kind === value &&
                      'bg-background text-foreground shadow-sm',
                  )}
                >
                  <input
                    type="radio"
                    name="tx-kind"
                    value={value}
                    className="sr-only"
                    checked={draft.kind === value}
                    onChange={() => {
                      set('kind', value);
                    }}
                  />
                  {label}
                </label>
              ),
            )}
          </div>
        </fieldset>
      )}

      <Field data-invalid={invalid('amount')}>
        <FieldLabel htmlFor={fieldId('amount')}>Amount</FieldLabel>
        <div className="relative">
          <span
            aria-hidden
            className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground"
          >
            {currency ? currencySymbol(currency) : ''}
          </span>
          <Input
            id={fieldId('amount')}
            inputMode="decimal"
            autoComplete="off"
            placeholder="0.00"
            className="h-11 pl-8"
            value={draft.amount}
            aria-invalid={invalid('amount')}
            aria-describedby={describedBy(
              `${fieldId('amount')}-description`,
              errorId('amount'),
            )}
            onChange={(e) => {
              set('amount', e.target.value);
            }}
          />
        </div>
        <FieldDescription id={`${fieldId('amount')}-description`}>
          {currency
            ? `In ${currency}, the ${isTransfer ? 'source ' : ''}account's currency.`
            : 'Pick an account first.'}
        </FieldDescription>
        {error('amount')}
      </Field>

      {isTransfer ? (
        <>
          {accountSelect('fromAccountId', 'From')}
          {accountSelect('toAccountId', 'To')}
        </>
      ) : (
        <>
          {accountSelect('accountId', 'Account')}
          {fixedType ? null : (
            <Field data-invalid={invalid('categoryId')}>
              <FieldLabel htmlFor={fieldId('categoryId')}>Category</FieldLabel>
              <select
                id={fieldId('categoryId')}
                className={SELECT_CLASSES}
                value={draft.categoryId}
                aria-invalid={invalid('categoryId')}
                aria-describedby={errorId('categoryId')}
                onChange={(e) => {
                  set('categoryId', e.target.value);
                }}
              >
                <option value="">Uncategorised</option>
                {pickable.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
              {error('categoryId')}
            </Field>
          )}
        </>
      )}

      <Field data-invalid={invalid('occurredOn')}>
        <FieldLabel htmlFor={fieldId('occurredOn')}>Date</FieldLabel>
        <Input
          id={fieldId('occurredOn')}
          type="date"
          className="h-11"
          min={EARLIEST_DATE}
          max={LATEST_DATE}
          value={draft.occurredOn}
          aria-invalid={invalid('occurredOn')}
          aria-describedby={describedBy(
            scheduled && `${fieldId('occurredOn')}-scheduled`,
            errorId('occurredOn'),
          )}
          onChange={(e) => {
            set('occurredOn', e.target.value);
          }}
        />
        {scheduled ? (
          <FieldDescription id={`${fieldId('occurredOn')}-scheduled`}>
            Scheduled: a future date. It shows in your list now, and counts
            toward your balance from that day.
          </FieldDescription>
        ) : null}
        {error('occurredOn')}
      </Field>

      <Field data-invalid={invalid('description')}>
        <FieldLabel htmlFor={fieldId('description')}>
          Note{' '}
          <span className="font-normal text-muted-foreground">(optional)</span>
        </FieldLabel>
        <Input
          id={fieldId('description')}
          autoComplete="off"
          className="h-11"
          placeholder={isTransfer ? 'Savings top-up' : 'Lunch with Ana'}
          value={draft.description}
          aria-invalid={invalid('description')}
          aria-describedby={errorId('description')}
          onChange={(e) => {
            set('description', e.target.value);
          }}
        />
        {error('description')}
      </Field>

      <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant="outline"
          className="h-11"
          onClick={onCancel}
          disabled={pending}
        >
          Cancel
        </Button>
        <Button
          id={SUBMIT_ID}
          type="submit"
          className="h-11"
          disabled={pending}
          aria-disabled={pending}
        >
          {pending ? 'Saving…' : submitLabel}
        </Button>
      </div>
    </form>
  );
}
