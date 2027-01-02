// The Add Transaction form's state and its pure rules (M3-F01).
//
// Kept apart from the component so the rules are unit-tested without a DOM:
// which schema a draft is checked against, how errors map onto fields, and
// the row the list shows optimistically while the save is in flight.

import { formatMinorForInput } from '@/lib/utils/format-money';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { RecordableOccurrence } from '@/lib/core/recurrence';
import type { CategoryType, TransactionListItem } from '@/lib/core/types';
import { recordPaymentSchema } from '@/lib/validation/recurring';
import {
  createTransactionSchema,
  updateTransactionSchema,
  createTransferSchema,
} from '@/lib/validation/transactions';

export type TransactionKind = 'income' | 'expense' | 'transfer';

/** An account the form can pick: active, with the currency it records. */
export interface FormAccount {
  readonly id: string;
  readonly name: string;
  readonly currency: SupportedCurrency;
}

/** A category the form can pick: active only, filtered by type. */
export interface FormCategory {
  readonly id: string;
  readonly name: string;
  readonly type: CategoryType;
  readonly color: string;
  readonly icon: string;
}

/** Everything the form holds, as typed. Survives a failed save. */
export interface TransactionDraft {
  kind: TransactionKind;
  /** Decimal text as typed, e.g. `1,250.50`. */
  amount: string;
  accountId: string;
  /** `''` for uncategorised. */
  categoryId: string;
  fromAccountId: string;
  toAccountId: string;
  /** `YYYY-MM-DD`. */
  occurredOn: string;
  description: string;
}

export type DraftField = Exclude<keyof TransactionDraft, 'kind'>;
export type DraftErrors = Partial<Record<DraftField | '_', string>>;

/** The fields each kind shows, in on-screen order (focus goes to the first error). */
export const FIELDS_BY_KIND: Readonly<
  Record<TransactionKind, readonly DraftField[]>
> = {
  income: ['amount', 'accountId', 'categoryId', 'occurredOn', 'description'],
  expense: ['amount', 'accountId', 'categoryId', 'occurredOn', 'description'],
  transfer: [
    'amount',
    'fromAccountId',
    'toAccountId',
    'occurredOn',
    'description',
  ],
};

/** A fresh draft: the last-used account, today, nothing typed. */
export function emptyDraft(
  kind: TransactionKind,
  accounts: readonly FormAccount[],
  defaultAccountId: string | null,
  today: string,
): TransactionDraft {
  const first =
    accounts.find((a) => a.id === defaultAccountId)?.id ??
    accounts[0]?.id ??
    '';
  const other = accounts.find((a) => a.id !== first)?.id ?? '';
  return {
    kind,
    amount: '',
    accountId: first,
    categoryId: '',
    fromAccountId: first,
    toAccountId: other,
    occurredOn: today,
    description: '',
  };
}

/** The currency the amount is in: the account's (the source's, for a transfer). */
export function draftCurrency(
  draft: TransactionDraft,
  accounts: readonly FormAccount[],
): SupportedCurrency | null {
  const id = draft.kind === 'transfer' ? draft.fromAccountId : draft.accountId;
  return accounts.find((a) => a.id === id)?.currency ?? null;
}

export type CheckedDraft =
  | {
      ok: true;
      kind: 'income' | 'expense';
      payload: Record<string, unknown>;
      amountMinor: number;
    }
  | {
      ok: true;
      kind: 'transfer';
      payload: Record<string, unknown>;
      amountMinor: number;
    }
  | { ok: false; errors: DraftErrors };

/**
 * The draft checked by the SAME schema the Server Action parses with
 * (M3-B05), so the form and the server cannot disagree. `payload` is what
 * the action is sent: the fields named one by one, never the draft spread.
 */
export function checkDraft(
  draft: TransactionDraft,
  accounts: readonly FormAccount[],
  /** Set when editing (M3-F04): the update schema, and the id sent. */
  editingId?: string,
): CheckedDraft {
  const currency = draftCurrency(draft, accounts) ?? '';
  const description =
    draft.description.trim() === '' ? null : draft.description;
  const payload =
    draft.kind === 'transfer'
      ? {
          fromAccountId: draft.fromAccountId,
          toAccountId: draft.toAccountId,
          amount: draft.amount,
          currency,
          occurredOn: draft.occurredOn,
          description,
        }
      : {
          ...(editingId === undefined ? {} : { id: editingId }),
          accountId: draft.accountId,
          type: draft.kind,
          categoryId: draft.categoryId === '' ? null : draft.categoryId,
          amount: draft.amount,
          currency,
          occurredOn: draft.occurredOn,
          description,
        };
  const result =
    draft.kind === 'transfer'
      ? createTransferSchema.safeParse(payload)
      : editingId === undefined
        ? createTransactionSchema.safeParse(payload)
        : updateTransactionSchema.safeParse(payload);
  if (result.success) {
    return draft.kind === 'transfer'
      ? {
          ok: true,
          kind: 'transfer',
          payload,
          amountMinor: result.data.amountMinor,
        }
      : {
          ok: true,
          kind: draft.kind,
          payload,
          amountMinor: result.data.amountMinor,
        };
  }
  return { ok: false, errors: errorsFrom(draft.kind, result.error.issues) };
}

/**
 * A recurring bill or income as a payment to record: today, all its own. Its
 * account can be missing from `accounts`, which the layout read earlier. Then
 * none is picked, because any other would take the money from the wrong place.
 */
export function draftFromOccurrence(
  occurrence: RecordableOccurrence,
  accounts: readonly FormAccount[],
  today: string,
): TransactionDraft {
  return {
    ...emptyDraft(occurrence.type, accounts, occurrence.accountId, today),
    accountId: accounts.some((a) => a.id === occurrence.accountId)
      ? occurrence.accountId
      : '',
    amount: formatMinorForInput(occurrence.amountMinor, occurrence.currency),
    description: occurrence.description ?? '',
  };
}

/**
 * That draft checked by recordRecurringPayment's own schema (M8-B09). The
 * type and category are not sent: the server takes them from the rule.
 */
export function checkPayment(
  draft: TransactionDraft,
  occurrence: RecordableOccurrence,
  confirmDuplicate: boolean,
):
  | { ok: true; payload: Record<string, unknown> }
  | { ok: false; errors: DraftErrors } {
  const payload = {
    ruleId: occurrence.ruleId,
    occurrenceOn: occurrence.occurrenceOn,
    accountId: draft.accountId,
    amount: draft.amount,
    currency: occurrence.currency,
    occurredOn: draft.occurredOn,
    description: draft.description.trim() === '' ? null : draft.description,
    confirmDuplicate,
  };
  const result = recordPaymentSchema.safeParse(payload);
  return result.success
    ? { ok: true, payload }
    : { ok: false, errors: errorsFrom(draft.kind, result.error.issues) };
}

/** Schema issues (or a server's field map) as one message per field. */
export function errorsFrom(
  kind: TransactionKind,
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
): DraftErrors {
  const fields = FIELDS_BY_KIND[kind];
  const errors: DraftErrors = {};
  for (const issue of issues) {
    const head = issue.path[0];
    // `type` and `currency` are not inputs: their problems are the form's.
    const key = fields.find((f) => f === head) ?? '_';
    errors[key] ??= issue.message;
  }
  return errors;
}

/** The server's `{ field: [messages] }` in the same shape. */
export function errorsFromFields(
  kind: TransactionKind,
  fields: Readonly<Record<string, readonly string[]>>,
): DraftErrors {
  return errorsFrom(
    kind,
    Object.entries(fields).flatMap(([field, messages]) =>
      messages.slice(0, 1).map((message) => ({ path: [field], message })),
    ),
  );
}

/**
 * The row(s) the list shows while the save is in flight: one for income or
 * expense, both legs for a transfer. Ids are marked `optimistic-` so nothing
 * mistakes them for real rows. Display only: no balance is adjusted
 * (state-and-caching.md#optimistic-ui).
 */
export function optimisticRows(
  draft: TransactionDraft,
  checked: Extract<CheckedDraft, { ok: true }>,
  accounts: readonly FormAccount[],
  categories: readonly FormCategory[],
  tempId: string,
  now: string,
): TransactionListItem[] {
  const accountOf = (id: string) => {
    const account = accounts.find((a) => a.id === id);
    return { id, name: account?.name ?? '' };
  };
  const currency = draftCurrency(draft, accounts) ?? 'PHP';
  const description =
    draft.description.trim() === '' ? null : draft.description.trim();
  const base = {
    amountMinor: checked.amountMinor,
    currency,
    occurredOn: draft.occurredOn,
    description,
    createdAt: now,
    updatedAt: now,
  };
  if (checked.kind === 'transfer') {
    const leg = (direction: 'out' | 'in') => {
      const accountId =
        direction === 'out' ? draft.fromAccountId : draft.toAccountId;
      return {
        ...base,
        id: `optimistic-${tempId}-${direction}`,
        accountId,
        type: 'transfer' as const,
        categoryId: null,
        transferGroupId: `optimistic-${tempId}`,
        transferDirection: direction,
        account: accountOf(accountId),
        category: null,
      };
    };
    return [leg('out'), leg('in')];
  }
  const category = categories.find((c) => c.id === draft.categoryId);
  return [
    {
      ...base,
      id: `optimistic-${tempId}`,
      accountId: draft.accountId,
      type: checked.kind,
      categoryId: category?.id ?? null,
      transferGroupId: null,
      transferDirection: null,
      account: accountOf(draft.accountId),
      category: category
        ? {
            id: category.id,
            name: category.name,
            color: category.color,
            icon: category.icon,
          }
        : null,
    },
  ];
}

export const isOptimistic = (item: TransactionListItem) =>
  item.id.startsWith('optimistic-');

/**
 * A listed income or expense as a draft to edit (M3-F04). The amount is
 * written out from the integer as plain text, so saving it unchanged
 * stores the same minor units. Transfer legs are not edited here: the
 * update action refuses them (M3-B07).
 */
export function draftFromItem(item: TransactionListItem): TransactionDraft {
  return {
    kind: item.type,
    amount: formatMinorForInput(item.amountMinor, item.currency),
    accountId: item.accountId,
    categoryId: item.categoryId ?? '',
    fromAccountId: item.accountId,
    toAccountId: item.accountId,
    occurredOn: item.occurredOn,
    description: item.description ?? '',
  };
}
