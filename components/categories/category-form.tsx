'use client';

// The category create / edit form (M3-F05). It mounts with each opening of
// its dialog, so it owns its values; a failed save keeps them, with each
// server error on its own field.
//
// Colour and icon are native radio groups: arrow keys move through each, a
// screen reader announces the colour's name and the icon's, and the picker
// can only offer what the list can draw (CATEGORY_ICONS) in colours that
// pass contrast (CATEGORY_COLORS).

import { useState, type SubmitEvent } from 'react';

import { ErrorSummary } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { CategoryType } from '@/lib/core/types';
import { CATEGORY_MESSAGES } from '@/lib/validation/categories';

import { CATEGORY_ICONS, CategoryIcon } from './category-icon';
import { CATEGORY_COLORS } from './category-palette';
import type {
  CategoryField,
  CategoryFormValues,
  CategoryResult,
} from './category-save-result';

const TYPES: readonly { value: CategoryType; label: string }[] = [
  { value: 'expense', label: 'Expense' },
  { value: 'income', label: 'Income' },
];

const FIELD_ORDER: readonly CategoryField[] = ['name', 'type', 'color', 'icon'];
const SAVE_UNCONFIRMED =
  "We couldn't confirm that saved. Refresh to check before trying again.";

const id = (field: CategoryField) => `category-${field}`;

/** `heart-pulse` → `Heart pulse`, for the icon's spoken name. */
export function iconLabel(name: string): string {
  const words = name.replace(/-\d+$/, '').split('-').join(' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export function CategoryForm({
  initial,
  typeLockedReason,
  submitLabel,
  onSave,
  onSaved,
  onCancel,
}: {
  initial: CategoryFormValues;
  /** Set when the type may not change: shown, and the choice disabled. */
  typeLockedReason?: string | undefined;
  submitLabel: string;
  onSave: (values: CategoryFormValues) => Promise<CategoryResult>;
  onSaved: () => void;
  onCancel: () => void;
}) {
  const [values, setValues] = useState(initial);
  const [errors, setErrors] = useState<Partial<Record<CategoryField, string>>>(
    {},
  );
  const [message, setMessage] = useState<string | undefined>();
  const [pending, setPending] = useState(false);

  function set<K extends CategoryField>(key: K, value: CategoryFormValues[K]) {
    setValues((current) => ({ ...current, [key]: value }));
  }

  function focusFirst(found: Partial<Record<CategoryField, string>>) {
    const first = FIELD_ORDER.find((f) => found[f]);
    if (!first) return;
    requestAnimationFrame(() => {
      // A radio group takes focus on its checked option, as Tab would.
      const target =
        first === 'name'
          ? document.getElementById(id('name'))
          : (document.querySelector<HTMLInputElement>(
              `input[name="${id(first)}"]:checked`,
            ) ??
            document.querySelector<HTMLInputElement>(
              `input[name="${id(first)}"]`,
            ));
      target?.focus();
    });
  }

  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    // The one check worth making before the round trip; the action's
    // schema checks everything else.
    if (values.name.trim() === '') {
      const found = { name: CATEGORY_MESSAGES.nameRequired };
      setErrors(found);
      setMessage(undefined);
      focusFirst(found);
      return;
    }
    setPending(true);
    let result: CategoryResult;
    try {
      result = await onSave({ ...values, name: values.name.trim() });
    } catch {
      result = { ok: false, message: SAVE_UNCONFIRMED };
    }
    setPending(false);
    if (result.ok) {
      onSaved();
      return;
    }
    const found = result.fields ?? {};
    setErrors(found);
    setMessage(result.message);
    focusFirst(found);
  }

  const invalid = (field: CategoryField) => (errors[field] ? true : undefined);
  const errorId = (field: CategoryField) =>
    errors[field] ? `${id(field)}-error` : undefined;
  const error = (field: CategoryField) =>
    errors[field] ? (
      <FieldError id={`${id(field)}-error`}>{errors[field]}</FieldError>
    ) : null;

  return (
    <form
      onSubmit={(event) => {
        void submit(event);
      }}
      noValidate
      className="flex flex-col gap-5"
    >
      <ErrorSummary message={message} />

      <div
        aria-hidden
        className="flex items-center gap-2 self-start rounded-full border px-3 py-1 text-sm"
      >
        <span style={{ color: values.color }}>
          <CategoryIcon name={values.icon} />
        </span>
        {values.name.trim() || 'Preview'}
      </div>

      <Field data-invalid={invalid('name')}>
        <FieldLabel htmlFor={id('name')}>Name</FieldLabel>
        <Input
          id={id('name')}
          className="h-11"
          maxLength={40}
          autoComplete="off"
          value={values.name}
          aria-invalid={invalid('name')}
          aria-describedby={errorId('name')}
          onChange={(e) => {
            set('name', e.target.value);
          }}
        />
        {error('name')}
      </Field>

      <fieldset
        className="flex flex-col gap-2"
        aria-describedby={
          [typeLockedReason ? `${id('type')}-locked` : '', errorId('type')]
            .filter(Boolean)
            .join(' ') || undefined
        }
      >
        <legend className="mb-2 text-sm font-medium">Type</legend>
        <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
          {TYPES.map(({ value, label }) => (
            <label
              key={value}
              className={cn(
                'flex min-h-11 items-center justify-center rounded-md text-sm font-medium text-muted-foreground has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50',
                values.type === value &&
                  'bg-background text-foreground shadow-sm',
                typeLockedReason
                  ? 'cursor-not-allowed opacity-70'
                  : 'cursor-pointer',
              )}
            >
              <input
                type="radio"
                name={id('type')}
                value={value}
                className="sr-only"
                checked={values.type === value}
                disabled={Boolean(typeLockedReason)}
                onChange={() => {
                  set('type', value);
                }}
              />
              {label}
            </label>
          ))}
        </div>
        {typeLockedReason ? (
          <FieldDescription id={`${id('type')}-locked`}>
            {typeLockedReason}
          </FieldDescription>
        ) : null}
        {error('type')}
      </fieldset>

      <fieldset
        className="flex flex-col gap-2"
        aria-describedby={errorId('color')}
      >
        <legend className="mb-2 text-sm font-medium">Colour</legend>
        <div className="flex flex-wrap gap-2">
          {CATEGORY_COLORS.map((color) => (
            <label
              key={color.value}
              className="relative flex size-11 cursor-pointer items-center justify-center rounded-full has-[:checked]:ring-2 has-[:checked]:ring-foreground has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring"
            >
              <input
                type="radio"
                name={id('color')}
                value={color.value}
                aria-label={color.name}
                className="sr-only"
                checked={values.color.toUpperCase() === color.value}
                onChange={() => {
                  set('color', color.value);
                }}
              />
              <span
                aria-hidden
                className="size-8 rounded-full"
                style={{ backgroundColor: color.value }}
              />
            </label>
          ))}
        </div>
        {error('color')}
      </fieldset>

      <fieldset
        className="flex flex-col gap-2"
        aria-describedby={errorId('icon')}
      >
        <legend className="mb-2 text-sm font-medium">Icon</legend>
        <div className="grid grid-cols-6 gap-1 sm:grid-cols-8">
          {Object.keys(CATEGORY_ICONS).map((name) => (
            <label
              key={name}
              className="flex size-11 cursor-pointer items-center justify-center rounded-md hover:bg-accent has-[:checked]:bg-accent has-[:checked]:ring-2 has-[:checked]:ring-foreground has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring"
            >
              <input
                type="radio"
                name={id('icon')}
                value={name}
                aria-label={iconLabel(name)}
                className="sr-only"
                checked={values.icon === name}
                onChange={() => {
                  set('icon', name);
                }}
              />
              <CategoryIcon name={name} />
            </label>
          ))}
        </div>
        {error('icon')}
      </fieldset>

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
