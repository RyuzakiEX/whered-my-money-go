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
//
// M3-F04 adds the same sheet in edit mode, and delete. An edit is not
// optimistic: the sheet stays open while it saves and keeps the input on
// failure. A delete is confirmed, never optimistic, and then offers Undo,
// which recreates the transaction from a snapshot the server took just
// before deleting it (state-and-caching.md: "deletes confirm, not
// optimise").
//
// M8-F06 adds recording a recurring bill: the same sheet, filled in from the
// rule, its type and category fixed. It stays open while it saves, as an edit
// does, because the server may answer that the bill already has a payment.

import {
  createContext,
  useContext,
  useEffect,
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
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { ErrorSummary } from '@/components/auth/form-parts';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { RecordableOccurrence } from '@/lib/core/recurrence';
import type {
  TransactionListItem,
  TransactionRecreate,
} from '@/lib/core/types';
import { formatCalendarDate } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';
import { todayIn } from '@/lib/utils/today';

import {
  checkDraft,
  checkPayment,
  draftFromItem,
  draftFromOccurrence,
  emptyDraft,
  errorsFromFields,
  FIELDS_BY_KIND,
  optimisticRows,
  type DraftErrors,
  type FormAccount,
  type FormCategory,
  type TransactionDraft,
} from './transaction-draft';
import { fieldId, SUBMIT_ID, TransactionForm } from './transaction-form';
import { titleOf } from './transaction-row';
import {
  DELETE_UNCONFIRMED,
  RESTORE_UNCONFIRMED,
  SAVE_UNCONFIRMED,
  type TransactionRemoveResult,
  type TransactionRestoreResult,
  type TransactionSaveResult,
} from './transaction-save-result';

type SaveAction = (
  input: Record<string, unknown>,
) => Promise<TransactionSaveResult>;
type RemoveAction = (id: string) => Promise<TransactionRemoveResult>;
type RestoreAction = (
  snapshot: TransactionRecreate,
) => Promise<TransactionRestoreResult>;

interface AddTransactionContext {
  /** Opens the sheet, remembering what opened it for focus to return to. */
  open: () => void;
  /** Opens the sheet in edit mode on a listed income or expense (M3-F04). */
  edit: (item: TransactionListItem) => void;
  /** Opens the sheet on a recurring bill or income to record (M8-F06). */
  record: (occurrence: RecordableOccurrence) => void;
  /** Asks to delete a listed transaction, both legs for a transfer. */
  remove: (item: TransactionListItem) => void;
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
  editTransaction,
  recordPayment,
  removeTransaction,
  restoreTransaction,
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
  editTransaction: SaveAction;
  recordPayment: SaveAction;
  removeTransaction: RemoveAction;
  restoreTransaction: RestoreAction;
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
  const [saving, startSaving] = useTransition();
  /** The row being edited; null when the sheet is adding. */
  const [editing, setEditing] = useState<TransactionListItem | null>(null);
  /** The occurrence being recorded, when the sheet is doing that. */
  const [recording, setRecording] = useState<RecordableOccurrence | null>(null);
  /** The server's question when that bill already has a payment. */
  const [duplicate, setDuplicate] = useState<string | null>(null);
  // Read at once, unlike `saving`: the server saves every confirmed payment,
  // so a second tap before the next render must not send another.
  const recordInFlight = useRef(false);
  const [removing, setRemoving] = useState<TransactionListItem | null>(null);
  const [removeError, setRemoveError] = useState<string | undefined>();
  const [deleting, startDeleting] = useTransition();
  const router = useRouter();
  const triggerRef = useRef<HTMLElement | null>(null);
  const lastAccountRef = useRef(defaultAccountId);
  // Whether a newer draft is open, read after an await: state in the
  // closure would be the value from when the save began.
  const openRef = useRef(false);

  function rememberTrigger() {
    triggerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  }

  // A focus restore still waiting on its frame when the provider unmounts
  // must not run: it would focus into whatever renders next.
  const focusFrame = useRef(0);
  useEffect(
    () => () => {
      cancelAnimationFrame(focusFrame.current);
    },
    [],
  );

  /** Back to what opened the dialog, or the page heading if it is gone. */
  function restoreFocus(event: Event) {
    event.preventDefault();
    const trigger = triggerRef.current;
    cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus();
      else document.querySelector<HTMLElement>('main h1')?.focus();
    });
  }

  /** From the "already recorded" question to the sheet, if it is still open. */
  function backToSheet(event: Event) {
    event.preventDefault();
    if (!openRef.current) return;
    cancelAnimationFrame(focusFrame.current);
    focusFrame.current = requestAnimationFrame(() => {
      // A field the server refused has focus already.
      if (document.activeElement?.closest('form')) return;
      document.getElementById(SUBMIT_ID)?.focus();
    });
  }

  function open() {
    if (editing || recording) return;
    rememberTrigger();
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
    if (saving) return;
    setIsOpen(false);
    openRef.current = false;
    setEditing(null);
    setRecording(null);
    setDuplicate(null);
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

  function edit(item: TransactionListItem) {
    if (item.type === 'transfer') return;
    rememberTrigger();
    setToday(todayIn(timeZone));
    setEditing(item);
    setDraft(draftFromItem(item));
    setErrors({});
    setMessage(undefined);
    setIsOpen(true);
    openRef.current = true;
  }

  function submitEdit(item: TransactionListItem, current: TransactionDraft) {
    const checked = checkDraft(current, accounts, item.id);
    if (!checked.ok) {
      setErrors(checked.errors);
      setMessage(
        FIELDS_BY_KIND[current.kind].some((f) => checked.errors[f])
          ? undefined
          : FORM_PROBLEM,
      );
      focusFirstError(checked.errors, current.kind);
      return;
    }
    startSaving(async () => {
      let result: TransactionSaveResult;
      try {
        result = await editTransaction(checked.payload);
      } catch {
        result = { ok: false, message: SAVE_UNCONFIRMED };
      }
      if (result.ok) {
        setIsOpen(false);
        openRef.current = false;
        setEditing(null);
        setDraft(null);
        router.refresh();
        toast.success('Transaction updated.');
        return;
      }
      // The sheet never closed: the input is all still there.
      const found = errorsFromFields(current.kind, result.fields ?? {});
      const onAField = FIELDS_BY_KIND[current.kind].some((f) => found[f]);
      setErrors(found);
      setMessage(
        result.message ?? (onAField ? undefined : (found._ ?? FORM_PROBLEM)),
      );
      focusFirstError(found, current.kind);
    });
  }

  function record(occurrence: RecordableOccurrence) {
    rememberTrigger();
    const now = todayIn(timeZone);
    setToday(now);
    setRecording(occurrence);
    setDraft(
      draftFromOccurrence(occurrence, payableFrom(accounts, occurrence), now),
    );
    setErrors({});
    setMessage(undefined);
    setDuplicate(null);
    setIsOpen(true);
    openRef.current = true;
  }

  function submitRecord(
    occurrence: RecordableOccurrence,
    current: TransactionDraft,
    confirmDuplicate: boolean,
  ) {
    if (recordInFlight.current) return;
    // The category is the rule's and has no field here to carry an error.
    const shown = FIELDS_BY_KIND[current.kind].filter(
      (f) => f !== 'categoryId',
    );
    const refuse = (found: DraftErrors, why?: string) => {
      setErrors(found);
      setMessage(
        why ??
          (shown.some((f) => found[f])
            ? undefined
            : (found._ ?? found.categoryId ?? FORM_PROBLEM)),
      );
      focusFirstError(found, current.kind);
    };
    const checked = checkPayment(current, occurrence, confirmDuplicate);
    if (!checked.ok) {
      refuse(checked.errors);
      return;
    }
    recordInFlight.current = true;
    startSaving(async () => {
      let result: TransactionSaveResult;
      try {
        result = await recordPayment(checked.payload);
      } catch {
        result = { ok: false, message: SAVE_UNCONFIRMED };
      } finally {
        recordInFlight.current = false;
      }
      if (!result.ok && result.duplicate && !confirmDuplicate) {
        const asks = result.message ?? 'This already has a payment.';
        // In the transition, so the question appears once the save is over:
        // before that its buttons are disabled and cannot take focus.
        startSaving(() => {
          setErrors({});
          setMessage(undefined);
          setDuplicate(asks);
        });
        // What opened the sheet is out of date: it offered a paid bill.
        router.refresh();
        return;
      }
      setDuplicate(null);
      if (!result.ok) {
        refuse(
          errorsFromFields(current.kind, result.fields ?? {}),
          result.message,
        );
        return;
      }
      // The row this came from goes with the refresh: focus the heading.
      triggerRef.current = null;
      setIsOpen(false);
      openRef.current = false;
      setRecording(null);
      setDraft(null);
      router.refresh();
      toast.success(
        occurrence.type === 'income' ? 'Income recorded.' : 'Payment recorded.',
      );
    });
  }

  function remove(item: TransactionListItem) {
    rememberTrigger();
    setRemoveError(undefined);
    setRemoving(item);
  }

  function undo(recreate: TransactionRecreate) {
    void (async () => {
      let result: TransactionRestoreResult;
      try {
        result = await restoreTransaction(recreate);
      } catch {
        result = { ok: false, message: RESTORE_UNCONFIRMED };
      }
      if (!result.ok) {
        toast.error(
          result.message === RESTORE_UNCONFIRMED
            ? // The relink is a second write, which never ran.
              recreate.goalLinks?.length
              ? `${result.message} If it is back, it's no longer tied to its goal, so Safe to Spend may be too low this month.`
              : result.message
            : `We couldn't put it back. ${result.message ?? 'Add it again from Add Transaction.'}`,
        );
        return;
      }
      router.refresh();
      if (!result.recurringLinked) {
        toast.error(
          "Restored, but it's no longer tied to its recurring transaction, which may show up again as still to come.",
        );
      }
      if (!result.goalLinked) {
        toast.error(
          "Restored, but it's no longer tied to its goal, so Safe to Spend may be too low this month.",
        );
      }
      if (result.goalLinked && result.recurringLinked) {
        toast.success('Restored.');
      }
    })();
  }

  function confirmRemove(item: TransactionListItem) {
    startDeleting(async () => {
      let result: TransactionRemoveResult;
      try {
        result = await removeTransaction(item.id);
      } catch {
        result = { ok: false, message: DELETE_UNCONFIRMED };
      }
      if (!result.ok) {
        setRemoveError(result.message ?? "That didn't delete. Try again.");
        return;
      }
      setRemoving(null);
      router.refresh();
      const restore = result.undo;
      toast.success(
        item.type === 'transfer' ? 'Transfer deleted.' : 'Transaction deleted.',
        restore
          ? {
              action: {
                label: 'Undo',
                onClick: () => {
                  undo(restore);
                },
              },
            }
          : undefined,
      );
    });
  }

  function submit() {
    if (!draft) return;
    if (editing) {
      submitEdit(editing, draft);
      return;
    }
    if (recording) {
      submitRecord(recording, draft, false);
      return;
    }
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
          why === SAVE_UNCONFIRMED
            ? `We couldn't confirm that your earlier ${saving.kind} saved. Check your transactions before adding it again.`
            : `Your earlier ${saving.kind} didn't save. ${why ?? 'Check it and add it again.'}`,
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
    <Context.Provider value={{ open, edit, record, remove, optimistic }}>
      {children}
      <Dialog
        open={isOpen}
        onOpenChange={(next) => {
          if (next) open();
          else dismiss();
        }}
      >
        <DialogContent className={BOTTOM_SHEET} onCloseAutoFocus={restoreFocus}>
          <DialogHeader>
            <DialogTitle>
              {recording
                ? recordLabel(recording.type)
                : editing
                  ? 'Edit transaction'
                  : 'Add a transaction'}
            </DialogTitle>
            <DialogDescription className="wrap-anywhere">
              {recording
                ? `${recording.label}, due ${formatCalendarDate(recording.occurrenceOn)}. Category: ${recording.categoryName ?? 'Uncategorised'}.`
                : editing
                  ? 'Change any detail. Balances update once it saves.'
                  : 'Money in, money out, or moved between your accounts.'}
            </DialogDescription>
          </DialogHeader>
          {editing && !accounts.some((a) => a.id === editing.accountId) ? (
            <p className="text-sm">
              This transaction is in an archived account, which is read-only.
              Restore {editing.account.name} from Accounts to edit it.
            </p>
          ) : accounts.length === 0 ? (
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
              accounts={recording ? payableFrom(accounts, recording) : accounts}
              categories={withEditedCategory(categories, editing)}
              today={today}
              // Adding closes the sheet while it saves. An edit and a
              // recorded payment stay open, with a button to wait on.
              pending={saving}
              allowTransfer={!editing}
              fixedType={recording !== null}
              submitLabel={
                recording
                  ? recordLabel(recording.type)
                  : editing
                    ? 'Save changes'
                    : draft.kind === 'transfer'
                      ? 'Record transfer'
                      : 'Add transaction'
              }
              onSubmit={submit}
              onCancel={dismiss}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={recording !== null && duplicate !== null}
        onOpenChange={(next) => {
          if (!next && !saving) setDuplicate(null);
        }}
      >
        {recording && draft && duplicate !== null ? (
          <AlertDialogContent onCloseAutoFocus={backToSheet}>
            <AlertDialogHeader>
              <AlertDialogTitle>Already recorded</AlertDialogTitle>
              <AlertDialogDescription>{duplicate}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={saving} className="h-11">
                Don’t record it
              </AlertDialogCancel>
              {/* A plain button, as below: it must outlive the click. */}
              <Button
                type="button"
                className="h-11"
                disabled={saving}
                aria-disabled={saving}
                onClick={() => {
                  submitRecord(recording, draft, true);
                }}
              >
                {saving ? 'Saving…' : 'Record another'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>

      <AlertDialog
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next && !deleting) setRemoving(null);
        }}
      >
        {removing ? (
          <AlertDialogContent onCloseAutoFocus={restoreFocus}>
            <AlertDialogHeader>
              <AlertDialogTitle>
                Delete “{titleOf(removing)}”,{' '}
                {formatMoney(removing.amountMinor, removing.currency)}?
              </AlertDialogTitle>
              <AlertDialogDescription>
                {removing.type === 'transfer'
                  ? 'This is a transfer: both entries, the money leaving one account and arriving in the other, will be removed. You can undo it straight after.'
                  : 'It comes off your balances. You can undo it straight after.'}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <ErrorSummary message={removeError} />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting} className="h-11">
                Keep it
              </AlertDialogCancel>
              {/* A plain button, not AlertDialogAction: that closes the
                  dialog on click, before the server has answered. */}
              <Button
                type="button"
                variant="destructive"
                // Solid, from tokens AA-tested as a pair (contrast.test.ts),
                // as in account-actions-menu: the variant's red-on-tint is
                // 3.99:1 in the light theme.
                className="h-11 bg-destructive text-primary-foreground hover:bg-destructive hover:underline dark:bg-destructive dark:hover:bg-destructive"
                disabled={deleting}
                aria-disabled={deleting}
                onClick={() => {
                  confirmRemove(removing);
                }}
              >
                {deleting
                  ? 'Deleting…'
                  : removing.type === 'transfer'
                    ? 'Delete both entries'
                    : 'Delete'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </Context.Provider>
  );
}

/** What the button and the sheet it opens are called. */
export const recordLabel = (type: 'income' | 'expense') =>
  type === 'income' ? 'Record income' : 'Record payment';

/**
 * The accounts it can be recorded on: those in its currency, since the amount
 * filled in would mean something else in another.
 */
const payableFrom = (
  accounts: readonly FormAccount[],
  occurrence: RecordableOccurrence,
) => accounts.filter((a) => a.currency === occurrence.currency);

/**
 * The picker's categories, plus the edited row's own when it is no longer
 * offered (archived): a transaction keeps its category, and an edit must
 * not silently drop it.
 */
function withEditedCategory(
  categories: readonly FormCategory[],
  editing: TransactionListItem | null,
): readonly FormCategory[] {
  const own = editing?.category;
  if (!editing || !own || editing.type === 'transfer') return categories;
  if (categories.some((c) => c.id === own.id)) return categories;
  return [
    ...categories,
    {
      id: own.id,
      name: `${own.name} (archived)`,
      type: editing.type,
      color: own.color,
      icon: own.icon,
    },
  ];
}
