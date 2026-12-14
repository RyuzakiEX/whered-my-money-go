'use client';

// One goal card's contributions in flight (M6-F03), per
// docs/architecture/state-and-caching.md#optimistic-ui:
//   1. the sheet closes and the contribution shows on the card at once
//      (useOptimistic), as a pending line;
//   2. the card's figures — saved, percent, bar — are the server's to
//      compute, so they go to a skeleton rather than an optimistic guess;
//   3. success: the refresh brings the real figures, and the pending line
//      leaves when the transition ends;
//   4. failure: the pending line leaves and the sheet reopens with the input.

import {
  createContext,
  useContext,
  useOptimistic,
  useTransition,
  type ReactNode,
} from 'react';

import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Minor } from '@/lib/core/money/parse';
import { formatMoney } from '@/lib/utils/format-money';

export interface PendingContribution {
  readonly key: string;
  readonly amountMinor: Minor;
}

interface Scope {
  readonly pending: readonly PendingContribution[];
  /** Shows `item` until `work` (the save and its refresh) has finished. */
  readonly track: (
    item: PendingContribution,
    work: () => Promise<void>,
  ) => void;
}

const NONE: Scope = { pending: [], track: () => undefined };
const Context = createContext<Scope>(NONE);

export function useContributionScope(): Scope {
  return useContext(Context);
}

export function ContributionScope({ children }: { children: ReactNode }) {
  const [pending, addPending] = useOptimistic<
    readonly PendingContribution[],
    PendingContribution
  >([], (current, item) => [...current, item]);
  const [, startTransition] = useTransition();

  function track(item: PendingContribution, work: () => Promise<void>) {
    startTransition(async () => {
      addPending(item);
      await work();
    });
  }

  return (
    <Context.Provider value={{ pending, track }}>{children}</Context.Provider>
  );
}

/**
 * The card's server-computed figures. While a contribution is saving they
 * are stale, so they dim behind a pulse and say so, and the contribution
 * itself is listed — never added into the figures by the client.
 */
export function PendingProgress({
  currency,
  children,
}: {
  currency: SupportedCurrency;
  children: ReactNode;
}) {
  const { pending } = useContributionScope();
  const busy = pending.length > 0;
  return (
    <div className="flex flex-col gap-2">
      <div
        aria-busy={busy || undefined}
        data-testid="goal-progress"
        className={busy ? 'animate-pulse opacity-50' : undefined}
      >
        {children}
      </div>
      {busy ? (
        <ul
          data-testid="goal-pending"
          className="text-sm text-muted-foreground"
        >
          {pending.map((item) => (
            <li key={item.key} className="tabular-nums">
              +{formatMoney(item.amountMinor, currency)} · saving…
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
