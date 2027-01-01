// Settings > Recurring (M8-F04): what repeats, and when it is next due. A
// Server Component: next dates come from lib/core on the server, and the
// client parts are the dialogs and buttons.

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import {
  DeleteRecurringButton,
  PauseButton,
} from '@/components/recurring/recurring-actions';
import { RecurringDialog } from '@/components/recurring/recurring-dialog';
import type {
  RecurringFormAccount,
  RecurringFormCategory,
} from '@/components/recurring/recurring-form';
import { RecurringRow } from '@/components/recurring/recurring-row';
import type { RecurringListItem } from '@/lib/core/types';
import { listAccounts } from '@/lib/server/queries/accounts';
import { listCategories } from '@/lib/server/queries/categories';
import { listRecurring } from '@/lib/server/queries/recurring';
import { formatMinorForInput } from '@/lib/utils/format-money';

import { create, pause, remove, resume, update } from './actions';

export const metadata: Metadata = { title: 'Recurring' };

const SECTION = 'flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10';

export default async function RecurringPage() {
  const [view, allAccounts, allCategories] = await Promise.all([
    listRecurring(),
    listAccounts(),
    listCategories(),
  ]);
  if (!view) redirect('/auth/signout');
  const accounts = allAccounts.map(({ id, name, currency }) => ({
    id,
    name,
    currency,
  }));
  const categories = allCategories.map(({ id, name, type }) => ({
    id,
    name,
    type,
  }));
  const [first] = accounts;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link
          href="/settings"
          className="inline-flex min-h-11 items-center self-start text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          Settings
        </Link>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
            Recurring
          </h1>
          {first ? (
            <RecurringDialog
              today={view.today}
              accounts={accounts}
              categories={categories}
              scheduleLocked={false}
              initial={{
                type: 'expense',
                amount: '',
                accountId: first.id,
                currency: first.currency,
                categoryId: '',
                description: '',
                frequency: 'monthly',
                startOn: view.today,
                endOn: '',
              }}
              saveAction={create}
            />
          ) : null}
        </div>
        <p className="text-muted-foreground">
          Money that comes in or goes out on a schedule. Your{' '}
          <Link href="/timeline" className="underline underline-offset-4">
            timeline
          </Link>{' '}
          shows what each one leaves you with.
        </p>
      </div>

      {first ? null : (
        <section aria-labelledby="no-accounts" className={SECTION}>
          <h2 id="no-accounts" className="text-lg font-semibold">
            You’ll need an account first
          </h2>
          <p className="text-muted-foreground">
            Each one comes out of an account, or goes into it.
          </p>
          <Link
            href="/accounts"
            className="inline-flex min-h-11 items-center self-start underline underline-offset-4"
          >
            Go to accounts
          </Link>
        </section>
      )}

      {view.items.length > 0 ? (
        <ul aria-label="Recurring transactions" className="flex flex-col gap-3">
          {view.items.map((item) => (
            <RecurringRow
              key={item.rule.id}
              item={item}
              actions={
                <RowActions
                  item={item}
                  today={view.today}
                  accounts={accounts}
                  categories={categories}
                />
              }
            />
          ))}
        </ul>
      ) : first ? (
        <section aria-labelledby="empty-title" className={SECTION}>
          <h2 id="empty-title" className="text-lg font-semibold">
            Nothing repeats yet
          </h2>
          <p className="text-muted-foreground">
            Salary, rent, internet: add them once, and we’ll show when each one
            is due and what it leaves you with.
          </p>
        </section>
      ) : null}
    </div>
  );
}

/** Edit, pause and delete, with the rule's id bound here. */
function RowActions({
  item,
  today,
  accounts,
  categories,
}: {
  item: RecurringListItem;
  today: string;
  accounts: readonly RecurringFormAccount[];
  categories: readonly RecurringFormCategory[];
}) {
  const { rule, label, account, category } = item;
  return (
    <>
      <RecurringDialog
        label={label}
        ruleId={rule.id}
        today={today}
        // Its own account and category stay offered when archived, or the
        // form would show another one as chosen.
        accounts={
          accounts.some((a) => a.id === rule.accountId)
            ? accounts
            : [
                {
                  id: rule.accountId,
                  name: `${account.name}, archived`,
                  currency: account.currency,
                },
                ...accounts,
              ]
        }
        categories={
          !category || categories.some((c) => c.id === category.id)
            ? categories
            : [
                {
                  id: category.id,
                  name: `${category.name}, archived`,
                  type: rule.type,
                },
                ...categories,
              ]
        }
        scheduleLocked={item.hasPayments}
        initial={{
          type: rule.type,
          amount: formatMinorForInput(rule.amountMinor, rule.currency),
          accountId: rule.accountId,
          currency: account.currency,
          categoryId: rule.categoryId ?? '',
          description: rule.description ?? '',
          frequency: rule.frequency,
          startOn: rule.startOn,
          endOn: rule.endOn ?? '',
        }}
        saveAction={update.bind(null, rule.id)}
      />
      <PauseButton
        label={label}
        paused={!rule.isActive}
        pauseAction={pause.bind(null, rule.id)}
        resumeAction={resume.bind(null, rule.id)}
      />
      <DeleteRecurringButton
        label={label}
        deleteAction={remove.bind(null, rule.id)}
      />
    </>
  );
}
