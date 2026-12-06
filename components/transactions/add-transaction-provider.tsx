'use client';

// The Add Transaction sheet, reachable from every (app) route (M3-F01).
//
// One provider in the (app) layout owns the sheet, its draft, and the rows
// shown optimistically while a save is in flight. Every "Add Transaction"
// button opens the same sheet through context, so the shell's two CTAs and
// the account page's empty state never drift apart.
//
// The save, per docs/architecture/state-and-caching.md#optimistic-ui:
//   1. the draft is checked by the action's own schema; a problem stays in
//      the sheet, on its field;
//   2. the sheet closes and the row appears in the list at once
//      (useOptimistic); no balance is adjusted, since only the server can
//      compute one;
//   3. on success the action's revalidation brings the real row, which
//      replaces the optimistic one when the transition ends;
//   4. on failure the optimistic row disappears and the sheet reopens with
//      everything the user typed and the server's errors, never empty.

import {
  createContext,
  useContext,
  useOptimistic,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { TransactionListItem } from '@/lib/core/types';
import { todayIn } from '@/lib/utils/today';

import {
  checkDraft,
  emptyDraft,
  errorsFromFields,
  FIELDS_BY_KIND,
  optimisticRows,
  type DraftErrors,
  type FormAccount,
  type FormCategory,
  type TransactionDraft,
} from './transaction-draft';
import { fieldId, TransactionForm } from './transaction-form';
import {
  SAVE_UNCONFIRMED,
  type TransactionSaveResult,
} from './transaction-save-result';

type SaveAction = (
  input: Record<string, unknown>,
) => Promise<TransactionSaveResult>;

interface AddTransactionContext {
  /** Opens the sheet, remembering what opened it for focus to return to. */
  open: () => void;
  /** Rows saving right now, for the list to show ahead of the server. */
  optimistic: readonly TransactionListItem[];
}

const Context = createContext<AddTransactionContext | null>(null);

/** The sheet's controls, or null outside the (app) layout. */
export function useAddTransaction(): AddTransactionContext | null {
  return useContext(Context);
}

const FORM_PROBLEM =
  "Something in this form isn't right. Check it and try again.";

const BOTTOM_SHEET =
  'max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:max-h-[90dvh] max-sm:overflow-y-auto sm:max-w-md';

export function AddTransactionProvider({
  children,
  accounts,
  categories,
  defaultAccountId,
  timeZone,
  addTransaction,
  addTransfer,
}: {
  children: ReactNode;
  accounts: readonly FormAccount[];
  categories: readonly FormCategory[];
  /** The account of the most recently recorded transaction, if any. */
  defaultAccountId: string | null;
  /** The profile's timezone: "today" is the user's date, not the server's. */
  timeZone: string;
  addTransaction: SaveAction;
  addTransfer: SaveAction;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const [draft, setDraft] = useState<TransactionDraft | null>(null);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [message, setMessage] = useState<string | undefined>();
  const [today, setToday] = useState(() => todayIn(timeZone));
  const [optimistic, addOptimistic] = useOptimistic<
    readonly TransactionListItem[],
    readonly TransactionListItem[]
  >([], (current, rows) => [...rows, ...current]);
  const [, startTransition] = useTransition();
  const router = useRouter();
  const triggerRef = useRef<HTMLElement | null>(null);
  const lastAccountRef = useRef(defaultAccountId);
  // Whether a newer draft is open, read after an await: state in the
  // closure would be the value from when the save began.
  const openRef = useRef(false);

  function open() {
    triggerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    // Read when opened, not when the page loaded: a tab left open past
    // midnight must not default to yesterday.
    const now = todayIn(timeZone);
    setToday(now);
    setDraft(
      (current) =>
        current ?? emptyDraft('expense', accounts, lastAccountRef.current, now),
    );
    setIsOpen(true);
    openRef.current = true;
  }

  /** Closing by choice discards the draft; the next opening starts fresh. */
  function dismiss() {
    setIsOpen(false);
    openRef.current = false;
    setDraft(null);
    setErrors({});
    setMessage(undefined);
  }

  function focusFirstError(found: DraftErrors, kind: TransactionDraft['kind']) {
    const first = FIELDS_BY_KIND[kind].find((field) => found[field]);
    if (first) {
      requestAnimationFrame(() => {
        document.getElementById(fieldId(first))?.focus();
      });
    }
  }

  function submit() {
    if (!draft) return;
    const checked = checkDraft(draft, accounts);
    if (!checked.ok) {
      setErrors(checked.errors);
      setMessage(
        checked.errors._ &&
          !FIELDS_BY_KIND[draft.kind].some((f) => checked.errors[f])
          ? FORM_PROBLEM
          : undefined,
      );
      focusFirstError(checked.errors, draft.kind);
      return;
    }
    const saving = draft;
    const rows = optimisticRows(
      saving,
      checked,
      accounts,
      categories,
      crypto.randomUUID(),
      new Date().toISOString(),
    );
    // The draft leaves the sheet with the save: opening the sheet again
    // while it is in flight starts a new one, not a second copy of this.
    dismiss();

    startTransition(async () => {
      addOptimistic(rows);
      let result: TransactionSaveResult;
      try {
        result = await (checked.kind === 'transfer'
          ? addTransfer(checked.payload)
          : addTransaction(checked.payload));
      } catch {
        result = { ok: false, message: SAVE_UNCONFIRMED };
      }
      if (result.ok) {
        lastAccountRef.current =
          saving.kind === 'transfer' ? saving.fromAccountId : saving.accountId;
        // Inside the transition, so the optimistic row stays until the
        // refreshed list carries the real one: no flicker in between.
        router.refresh();
        toast.success(
          saving.kind === 'transfer'
            ? 'Transfer recorded.'
            : 'Transaction added.',
        );
        return;
      }
      const found = errorsFromFields(saving.kind, result.fields ?? {});
      const onAField = FIELDS_BY_KIND[saving.kind].some((f) => found[f]);
      const why =
        result.message ?? (onAField ? undefined : (found._ ?? FORM_PROBLEM));
      if (openRef.current) {
        // A newer draft is open: never overwrite what the user is typing.
        toast.error(
          `Your earlier ${saving.kind} didn't save. ${why ?? 'Check it and add it again.'}`,
        );
        return;
      }
      // Back to the filled-in form: never an empty one.
      setDraft(saving);
      setErrors(found);
      setMessage(why);
      setIsOpen(true);
      openRef.current = true;
      focusFirstError(found, saving.kind);
    });
  }

  return (
    <Context.Provider value={{ open, optimistic }}>
      {children}
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (next) open();
          else dismiss();
        }}
      >
        <DialogContent
          className={BOTTOM_SHEET}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            const trigger = triggerRef.current;
            requestAnimationFrame(() => {
              if (trigger?.isConnected) trigger.focus();
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>Add a transaction</DialogTitle>
            <DialogDescription>
              Money in, money out, or moved between your accounts.
            </DialogDescription>
          </DialogHeader>
          {accounts.length === 0 ? (
            <p className="text-sm">
              Every transaction lives in an account, and you have none yet.{' '}
              <Link
                href="/accounts"
                className="font-medium underline underline-offset-4"
                onClick={dismiss}
              >
                Add your first account
              </Link>{' '}
              and come back.
            </p>
          ) : draft ? (
            <TransactionForm
              draft={draft}
              onChange={setDraft}
              errors={errors}
              message={message}
              accounts={accounts}
              categories={categories}
              today={today}
              // The sheet closes while a save runs, so its button never needs
              // to wait; a draft opened meanwhile must stay usable.
              pending={false}
              submitLabel={
                draft.kind === 'transfer'
                  ? 'Record transfer'
                  : 'Add transaction'
              }
              onSubmit={submit}
              onCancel={dismiss}
            />
          ) : null}
        </DialogContent>
      </Dialog>
    </Context.Provider>
  );
}
