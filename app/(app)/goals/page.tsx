// The goals page (M6-F01): answers spec §31 Q8, "How close am I to my savings
// goals?", and Q9, "When will I reach them?". A Server Component. Every figure
// comes from listGoals (lib/core on the server) and arrives computed;
// components only format and lay out.

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import {
  ContributeSheet,
  type ContributionAccount,
} from '@/components/goals/contribute-sheet';
import { DeleteGoalButton } from '@/components/goals/delete-goal-button';
import { GoalCard } from '@/components/goals/goal-card';
import { RevealLinkedGoal } from '@/components/goals/reveal-linked-goal';
import { GoalDialog } from '@/components/goals/goal-dialog';
import type { SupportedCurrency } from '@/lib/core/money/currency';
import type { Account, GoalListItem } from '@/lib/core/types';
import { listAccounts } from '@/lib/server/queries/accounts';
import { listGoals } from '@/lib/server/queries/goals';
import { formatMinorForInput } from '@/lib/utils/format-money';

import { contribute, create, remove, update } from './actions';

export const metadata: Metadata = { title: 'Goals' };

const SECTION = 'flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10';

export default async function GoalsPage() {
  const [view, accounts] = await Promise.all([listGoals(), listAccounts()]);
  if (!view) redirect('/auth/signout');
  const context: CardContext = {
    today: view.today,
    timeZone: view.timeZone,
    accounts,
  };

  // Reached and archived goals are history: kept, but folded away so the
  // goals still in progress lead.
  const inProgress = view.items.filter(
    (i) => i.goal.status === 'active' || i.goal.status === 'paused',
  );
  const reached = view.items.filter((i) => i.goal.status === 'achieved');
  const archived = view.items.filter((i) => i.goal.status === 'archived');

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
          Goals
        </h1>
        <GoalDialog
          mode="create"
          today={view.today}
          currency={view.currency}
          saveAction={create}
        />
      </div>

      {view.items.length === 0 ? (
        <section aria-labelledby="empty-title" className={SECTION}>
          <h2 id="empty-title" className="text-lg font-semibold">
            No goals yet
          </h2>
          <p className="text-muted-foreground">
            A trip, a laptop, a rainy-day fund: name it, give it a number, and
            we’ll show how close you are and when you’ll get there.
          </p>
        </section>
      ) : null}

      {inProgress.length > 0 ? (
        <GoalList
          title="In progress"
          id="in-progress"
          items={inProgress}
          context={context}
        />
      ) : null}
      {reached.length > 0 ? (
        <FoldedGoals
          title="Reached"
          id="reached"
          items={reached}
          context={context}
        />
      ) : null}
      <RevealLinkedGoal />
      {archived.length > 0 ? (
        <FoldedGoals
          title="Archived"
          id="archived"
          items={archived}
          context={context}
        />
      ) : null}
    </div>
  );
}

function GoalList({
  title,
  id,
  items,
  context,
}: {
  title: string;
  id: string;
  items: readonly GoalListItem[];
  context: CardContext;
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <h2 id={`${id}-title`} className="text-lg font-semibold">
        {title}
      </h2>
      <ul aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
        {items.map((item) => (
          <GoalCard
            key={item.goal.id}
            item={item}
            actions={<GoalActions item={item} context={context} />}
          />
        ))}
      </ul>
    </section>
  );
}

/** Collapsed by default; a native disclosure, keyboard-operable as it is. */
function FoldedGoals({
  title,
  id,
  items,
  context,
}: {
  title: string;
  id: string;
  items: readonly GoalListItem[];
  context: CardContext;
}) {
  return (
    <details className="group flex flex-col gap-3">
      <summary
        id={`${id}-title`}
        className="flex min-h-11 cursor-pointer items-center text-lg font-semibold"
      >
        {title} ({items.length})
      </summary>
      <ul aria-labelledby={`${id}-title`} className="mt-3 flex flex-col gap-3">
        {items.map((item) => (
          <GoalCard
            key={item.goal.id}
            item={item}
            actions={<GoalActions item={item} context={context} />}
          />
        ))}
      </ul>
    </details>
  );
}

interface CardContext {
  /** The user's local today. */
  readonly today: string;
  readonly timeZone: string;
  /** The user's active accounts, for the contribution sheet. */
  readonly accounts: readonly Account[];
}

/**
 * Contribute, edit and delete, with the goal's id bound here, never taken
 * from the client. An archived goal takes no more money.
 */
function GoalActions({
  item,
  context,
}: {
  item: GoalListItem;
  context: CardContext;
}) {
  const { goal } = item;
  const currency: SupportedCurrency = goal.currency;
  // Only accounts in the goal's currency can move money into it.
  const accounts: ContributionAccount[] = context.accounts
    .filter((account) => account.currency === currency)
    .map((account) => ({ id: account.id, name: account.name }));
  return (
    <>
      {goal.status === 'archived' ? null : (
        <ContributeSheet
          goalId={goal.id}
          goalName={goal.name}
          currency={currency}
          timeZone={context.timeZone}
          accounts={accounts}
          goalAccountId={
            accounts.some((a) => a.id === goal.accountId)
              ? goal.accountId
              : null
          }
          contributeAction={contribute.bind(null, goal.id)}
        />
      )}
      <GoalDialog
        mode="edit"
        today={context.today}
        currency={currency}
        goalId={goal.id}
        goalName={goal.name}
        savedMinor={goal.currentAmountMinor}
        initial={{
          name: goal.name,
          targetAmount: formatMinorForInput(goal.targetAmountMinor, currency),
          targetDate: goal.targetDate ?? '',
          displayOrder: String(goal.displayOrder),
        }}
        saveAction={update.bind(null, goal.id)}
      />
      <DeleteGoalButton
        goalName={goal.name}
        contributionCount={item.contributionCount}
        deleteAction={remove.bind(null, goal.id)}
      />
    </>
  );
}
