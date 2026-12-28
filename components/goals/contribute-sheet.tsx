'use client';

// The quick-contribute sheet (M6-F03), opened from a goal card. An amount, a
// date starting at today, an optional note, and — optionally — the accounts
// the money moved between. Picking a source records a real transfer beside
// the contribution (add_goal_contribution_with_transfer); leaving it empty
// logs the contribution only. The copy says which one the user is doing.
//
// The save is optimistic (contribution-scope.tsx): the sheet closes, the
// card lists the amount as saving and dims its figures, and a failure brings
// the sheet back with everything typed. A goal this completes is celebrated:
// spec §32's one place for unreserved warmth.

import { PiggyBankIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState, type SubmitEvent } from 'react';
import { toast } from 'sonner';

import { ErrorSummary, SELECT_CLASSES } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import { currencySymbol } from '@/lib/utils/format-money';
import { todayIn } from '@/lib/utils/today';
import {
  GOAL_MESSAGES,
  contributionCreateSchema,
} from '@/lib/validation/goals';

import { useContributionScope } from './contribution-scope';
import {
  CONTRIBUTION_UNCONFIRMED,
  contributionPayload,
  type ContributionFormValues,
  type ContributionSaveResult,
} from './goal-values';

const BOTTOM_SHEET =
  'max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:max-h-[90dvh] max-sm:overflow-y-auto sm:max-w-md';

type FieldName = 'amount' | 'occurredOn' | 'note' | 'accountId' | 'toAccountId';
type ErrorKey = FieldName | '_';
const FIELD_ORDER: readonly FieldName[] = [
  'amount',
  'occurredOn',
  'accountId',
  'toAccountId',
  'note',
];
/** The schema's field names, and the input each error belongs to. */
const INPUT_ID: Record<FieldName, string> = {
  amount: 'contribution-amount',
  occurredOn: 'contribution-date',
  note: 'contribution-note',
  accountId: 'contribution-from',
  toAccountId: 'contribution-to',
};

const FORM_PROBLEM =
  "Something in this form isn't right. Check it and try again.";
export interface ContributionAccount {
  readonly id: string;
  readonly name: string;
}

/** The celebration (spec §32): the one place warmth is unreserved. */
export function celebrate(goalName: string): void {
  toast.success(`🎉 You did it! ${goalName} is fully funded.`, {
    description: 'Every peso of it. That took real discipline, so enjoy it.',
  });
}

export function ContributeSheet({
  goalId,
  goalName,
  currency,
  timeZone,
  accounts,
  goalAccountId,
  contributeAction,
}: {
  goalId: string;
  goalName: string;
  currency: SupportedCurrency;
  /** The profile's: decides which day the sheet starts at. */
  timeZone: string;
  /** The user's active accounts in the goal's currency. */
  accounts: readonly ContributionAccount[];
  /** The goal's own account, the default destination. */
  goalAccountId: string | null;
  contributeAction: (
    values: ContributionFormValues,
  ) => Promise<ContributionSaveResult>;
}) {
  const fresh = (today: string): ContributionFormValues => ({
    amount: '',
    occurredOn: today,
    note: '',
    fromAccountId: '',
    toAccountId: goalAccountId ?? '',
  });
  const [open, setOpen] = useState(false);
  const [startDate, setStartDate] = useState(() => todayIn(timeZone));
  const [values, setValues] = useState(() => fresh(startDate));
  const [errors, setErrors] = useState<Partial<Record<ErrorKey, string>>>({});
  const [message, setMessage] = useState<string | undefined>();
  const { track } = useContributionScope();
  const router = useRouter();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const moving = values.fromAccountId !== '';
  // Whether a newer contribution is being typed, read after an await: state
  // in the closure would be the value from when the save began.
  const openRef = useRef(false);

  function show(next: boolean) {
    setOpen(next);
    openRef.current = next;
  }

  function validate(next: ContributionFormValues) {
    const found: Partial<Record<ErrorKey, string>> = {};
    const result = contributionCreateSchema(currency).safeParse(
      contributionPayload(goalId, next),
    );
    if (!result.success) {
      for (const issue of result.error.issues) {
        const head = issue.path[0];
        const key = FIELD_ORDER.find((name) => name === head) ?? '_';
        found[key] ??= issue.message;
      }
    }
    // With a source, the money went somewhere: the goal's own account, or
    // one picked here.
    if (next.fromAccountId !== '' && next.toAccountId === '') {
      found.toAccountId ??= GOAL_MESSAGES.toAccountRequired;
    }
    return found;
  }

  function focusFirst(found: Partial<Record<ErrorKey, string>>) {
    const first = FIELD_ORDER.find((key) => found[key]);
    if (first) document.getElementById(INPUT_ID[first])?.focus();
  }

  function set(key: keyof ContributionFormValues, value: string) {
    setValues((previous) => ({ ...previous, [key]: value }));
  }

  function onSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setMessage(undefined);
    const found = validate(values);
    setErrors(found);
    if (FIELD_ORDER.some((key) => found[key])) {
      focusFirst(found);
      return;
    }
    if (found._) {
      setMessage(FORM_PROBLEM);
      return;
    }
    const parsed = contributionCreateSchema(currency).parse(
      contributionPayload(goalId, values),
    );
    const saving = values;
    // The input leaves the sheet with the save: opening it again while this
    // is in flight starts a new contribution, not a second copy of this one.
    show(false);
    setValues(fresh(startDate));
    setErrors({});
    setMessage(undefined);
    track(
      { key: crypto.randomUUID(), amountMinor: parsed.amountMinor },
      async () => {
        let result: ContributionSaveResult;
        try {
          result = await contributeAction(saving);
        } catch {
          result = { ok: false, message: CONTRIBUTION_UNCONFIRMED };
        }
        if (result.ok) {
          // Inside the transition: the pending line stays until the refreshed
          // card carries the real figures.
          router.refresh();
          if (result.goalStatus === 'achieved') celebrate(goalName);
          else toast.success(`Added to ${goalName}.`);
          return;
        }
        // Back to the filled-in sheet: never an empty one.
        const serverErrors: Partial<Record<ErrorKey, string>> = {};
        for (const key of FIELD_ORDER) {
          const first = result.fields?.[key]?.[0];
          if (first) serverErrors[key] = first;
        }
        const first = FIELD_ORDER.find((key) => serverErrors[key]);
        const why =
          result.message ??
          (first ? undefined : "We couldn't save that. Try again.");
        if (openRef.current) {
          // A newer contribution is open: never overwrite what is typed.
          toast.error(
            why === CONTRIBUTION_UNCONFIRMED
              ? `We couldn't confirm that your earlier contribution to ${goalName} saved. Check the goal before adding it again, so it isn't counted twice.`
              : `Your earlier contribution to ${goalName} didn't go through. ${why ?? (first && serverErrors[first]) ?? ''}`.trim(),
          );
          return;
        }
        setValues(saving);
        setErrors(serverErrors);
        setMessage(why);
        show(true);
        requestAnimationFrame(() => {
          focusFirst(serverErrors);
        });
      },
    );
  }

  const describedBy = (...ids: (string | false | undefined)[]) =>
    ids.filter(Boolean).join(' ') || undefined;
  const others = accounts.filter((a) => a.id !== values.fromAccountId);

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        show(next);
        if (next) {
          // Read when opened, not when the page loaded: a tab left open past
          // midnight must not start at yesterday. A date typed here stays.
          const now = todayIn(timeZone);
          setStartDate(now);
          setValues((typed) =>
            typed.occurredOn === startDate
              ? { ...typed, occurredOn: now }
              : typed,
          );
        } else {
          setErrors({});
          setMessage(undefined);
        }
      }}
    >
      <DialogTrigger asChild>
        <Button
          ref={triggerRef}
          size="sm"
          className="min-h-11"
          aria-label={`Add money to ${goalName}`}
        >
          <PiggyBankIcon aria-hidden />
          Add money
        </Button>
      </DialogTrigger>
      <DialogContent className={BOTTOM_SHEET}>
        <DialogHeader>
          <DialogTitle>Add to {goalName}</DialogTitle>
          <DialogDescription>
            How much did you set aside, and when?
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
          <ErrorSummary message={message} />

          <Field data-invalid={errors.amount ? true : undefined}>
            <FieldLabel htmlFor={INPUT_ID.amount}>Amount</FieldLabel>
            <div className="relative">
              <span
                aria-hidden
                className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground"
              >
                {currencySymbol(currency)}
              </span>
              <Input
                id={INPUT_ID.amount}
                inputMode="decimal"
                autoComplete="off"
                className="h-11 pl-8"
                value={values.amount}
                aria-invalid={errors.amount ? true : undefined}
                aria-describedby={describedBy(
                  errors.amount && 'contribution-amount-error',
                )}
                onChange={(e) => {
                  set('amount', e.target.value);
                }}
              />
            </div>
            {errors.amount ? (
              <FieldError id="contribution-amount-error">
                {errors.amount}
              </FieldError>
            ) : null}
          </Field>

          <Field data-invalid={errors.occurredOn ? true : undefined}>
            <FieldLabel htmlFor={INPUT_ID.occurredOn}>Date</FieldLabel>
            <Input
              id={INPUT_ID.occurredOn}
              type="date"
              className="h-11"
              value={values.occurredOn}
              aria-invalid={errors.occurredOn ? true : undefined}
              aria-describedby={describedBy(
                errors.occurredOn && 'contribution-date-error',
              )}
              onChange={(e) => {
                set('occurredOn', e.target.value);
              }}
            />
            {errors.occurredOn ? (
              <FieldError id="contribution-date-error">
                {errors.occurredOn}
              </FieldError>
            ) : null}
          </Field>

          <Field data-invalid={errors.accountId ? true : undefined}>
            <FieldLabel htmlFor={INPUT_ID.accountId}>
              Moved from an account?
            </FieldLabel>
            <select
              id={INPUT_ID.accountId}
              className={SELECT_CLASSES}
              value={values.fromAccountId}
              aria-invalid={errors.accountId ? true : undefined}
              aria-describedby={describedBy(
                'contribution-from-hint',
                errors.accountId && 'contribution-from-error',
              )}
              onChange={(e) => {
                const from = e.target.value;
                setValues((previous) => ({
                  ...previous,
                  fromAccountId: from,
                  // The destination cannot be the source.
                  toAccountId:
                    previous.toAccountId === from ? '' : previous.toAccountId,
                }));
              }}
            >
              <option value="">No, just log it</option>
              {accounts.map((account) => (
                <option key={account.id} value={account.id}>
                  {account.name}
                </option>
              ))}
            </select>
            <FieldDescription id="contribution-from-hint">
              {moving
                ? 'We’ll record the transfer too, so your account balances match.'
                : 'Logging only: no account balance changes. Pick an account if the money actually moved.'}
            </FieldDescription>
            {errors.accountId ? (
              <FieldError id="contribution-from-error">
                {errors.accountId}
              </FieldError>
            ) : null}
          </Field>

          {moving ? (
            <Field data-invalid={errors.toAccountId ? true : undefined}>
              <FieldLabel htmlFor={INPUT_ID.toAccountId}>Into</FieldLabel>
              <select
                id={INPUT_ID.toAccountId}
                className={SELECT_CLASSES}
                value={values.toAccountId}
                aria-invalid={errors.toAccountId ? true : undefined}
                aria-describedby={describedBy(
                  errors.toAccountId && 'contribution-to-error',
                )}
                onChange={(e) => {
                  set('toAccountId', e.target.value);
                }}
              >
                <option value="" disabled>
                  Pick where it went
                </option>
                {others.map((account) => (
                  <option key={account.id} value={account.id}>
                    {account.name}
                  </option>
                ))}
              </select>
              {errors.toAccountId ? (
                <FieldError id="contribution-to-error">
                  {errors.toAccountId}
                </FieldError>
              ) : null}
            </Field>
          ) : null}

          <Field data-invalid={errors.note ? true : undefined}>
            <FieldLabel htmlFor={INPUT_ID.note}>
              Note <span className="text-muted-foreground">(optional)</span>
            </FieldLabel>
            <Input
              id={INPUT_ID.note}
              autoComplete="off"
              maxLength={200}
              className="h-11"
              value={values.note}
              aria-invalid={errors.note ? true : undefined}
              aria-describedby={describedBy(
                errors.note && 'contribution-note-error',
              )}
              onChange={(e) => {
                set('note', e.target.value);
              }}
            />
            {errors.note ? (
              <FieldError id="contribution-note-error">
                {errors.note}
              </FieldError>
            ) : null}
          </Field>

          <DialogFooter className="max-sm:rounded-b-none">
            <DialogClose asChild>
              <Button type="button" variant="outline" className="h-11">
                Cancel
              </Button>
            </DialogClose>
            <Button type="submit" className="h-11">
              Add money
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
