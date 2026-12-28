// The budget page (M5-F01): answers spec §31 Q7, "Am I staying within my
// budget?" A Server Component. Every figure comes from listBudgets (lib/core
// on the server) and arrives computed; components only format and lay out.

import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';

import { BudgetDialog } from '@/components/budgets/budget-dialog';
import { BudgetRow, BudgetTotal } from '@/components/budgets/budget-rows';
import { DeleteBudgetButton } from '@/components/budgets/delete-budget-button';
import { CopyBudgetsButton } from '@/components/budgets/copy-budgets-button';
import { ConvertedNote } from '@/components/money/converted-note';
import { PeriodNav } from '@/components/budgets/period-nav';
import { shiftPeriod } from '@/lib/core/budgets/period';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import {
  listBudgets,
  type BudgetPeriodView,
} from '@/lib/server/queries/budgets';
import { listCategories } from '@/lib/server/queries/categories';
import { getProfile } from '@/lib/server/queries/profile';
import { formatMinorForInput } from '@/lib/utils/format-money';
import { formatMonthLabel, formatMonthName } from '@/lib/utils/format-date';
import { formatMoney } from '@/lib/utils/format-money';

import { copyBudgets, create, remove, update } from './actions';
import {
  budgetPickerOptions,
  type BudgetPickerOptions,
} from './category-options';
import { parsePeriodParam, periodHref } from './period-param';

export const metadata: Metadata = { title: 'Budget' };

const SECTION = 'flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10';

export default async function BudgetPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const [profile, params] = await Promise.all([getProfile(), searchParams]);
  if (!profile) redirect('/auth/signout');

  const result = await viewOrUnavailable(parsePeriodParam(params['period']));
  if (result === null) redirect('/auth/signout');

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
        Budget
      </h1>
      {result === 'unavailable' ? (
        <section aria-labelledby="unavailable-title" className={SECTION}>
          <h2 id="unavailable-title" className="text-lg font-semibold">
            Figures unavailable
          </h2>
          <p className="text-muted-foreground">
            Some of this month’s spending is in a different currency from your
            profile’s ({profile.currency}), and there are no exchange rates yet
            to convert it, so it can’t be compared with your budgets. Check your
            currency in{' '}
            <Link
              href="/settings/profile"
              className="underline underline-offset-4"
            >
              Settings
            </Link>
            .
          </p>
        </section>
      ) : (
        <BudgetPeriod view={result} picker={await pickerFor(result)} />
      )}
    </div>
  );
}

function BudgetPeriod({
  view,
  picker,
}: {
  view: BudgetPeriodView;
  /** The dialog's category options; null in a read-only month. */
  picker: BudgetPickerOptions | null;
}) {
  const { periodStart, currency, access, readOnly, items } = view;
  const previous = shiftPeriod(periodStart, -1);
  const month = formatMonthName(periodStart);
  const monthLabel = formatMonthLabel(periodStart);
  const dialogProps = {
    currency,
    periodStart,
    monthLabel,
    monthName: month,
  };
  const copyButton = readOnly ? null : (
    <CopyBudgetsButton
      fromPeriodStart={previous}
      toPeriodStart={periodStart}
      fromMonth={formatMonthName(previous)}
      copy={copyBudgets}
    />
  );

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodNav
          label={formatMonthLabel(periodStart)}
          previousHref={periodHref(previous)}
          // Next month takes budgets; the one after does not yet.
          nextHref={
            access === 'past' || access === 'current'
              ? periodHref(shiftPeriod(periodStart, 1))
              : null
          }
          currentHref={access === 'current' ? null : '/budget'}
        />
        {/* One place in every state: a copy that fills an empty month must
            not unmount the button the user pressed. */}
        {picker ? (
          <div className="flex flex-wrap items-start gap-2">
            <BudgetDialog
              mode="create"
              {...dialogProps}
              options={picker.create}
              saveAction={create.bind(null, periodStart)}
            />
            {copyButton}
          </div>
        ) : (
          copyButton
        )}
      </div>

      {view.convertedAt ? (
        <ConvertedNote rateDate={view.convertedAt} currency={currency} />
      ) : null}
      {access === 'past' ? (
        <p className="text-sm text-muted-foreground">
          {month} is over, so its budgets are read-only.
        </p>
      ) : null}
      {access === 'beyond' ? (
        <p className="text-sm text-muted-foreground">
          Budgets open a month ahead. Check back closer to the time.
        </p>
      ) : null}

      {items.length > 0 ? (
        <section
          aria-labelledby="budgets-title"
          className="flex flex-col gap-3"
        >
          <h2 id="budgets-title" className="sr-only">
            Budgets for {formatMonthLabel(periodStart)}
          </h2>
          <ul aria-labelledby="budgets-title" className="flex flex-col gap-3">
            {items.map((item) => (
              <BudgetRow
                key={item.budget.id}
                item={item}
                currency={currency}
                actions={
                  picker ? (
                    <>
                      <BudgetDialog
                        mode="edit"
                        {...dialogProps}
                        budgetId={item.budget.id}
                        categoryName={item.category.name}
                        initial={{
                          categoryId: item.category.id,
                          amount: formatMinorForInput(
                            item.budget.amountMinor,
                            currency,
                          ),
                        }}
                        options={picker.forEdit(item.category)}
                        saveAction={update.bind(null, item.budget.id)}
                      />
                      <DeleteBudgetButton
                        categoryName={item.category.name}
                        monthLabel={monthLabel}
                        deleteAction={remove.bind(null, item.budget.id)}
                      />
                    </>
                  ) : undefined
                }
              />
            ))}
          </ul>
          <BudgetTotal totals={view.totals} currency={currency} />
        </section>
      ) : (
        <section aria-labelledby="empty-title" className={SECTION}>
          <h2 id="empty-title" className="text-lg font-semibold">
            No budgets for {month}
          </h2>
          <p className="text-muted-foreground">
            {access === 'past'
              ? `Nothing was budgeted in ${month}.`
              : access === 'beyond'
                ? 'Nothing planned this far ahead yet.'
                : 'Give a category a monthly limit and we’ll keep count. No judgement, promise.'}
          </p>
        </section>
      )}

      {view.unbudgeted.length > 0 ? (
        <section aria-labelledby="unbudgeted-title" className={SECTION}>
          <h2 id="unbudgeted-title" className="text-lg font-semibold">
            Spending without a budget
          </h2>
          <p className="text-sm text-muted-foreground">
            {readOnly
              ? 'Money went here with no limit set.'
              : 'Money went here with no limit set. Give it a budget if you’d like to keep an eye on it.'}
          </p>
          <ul className="flex flex-col divide-y">
            {view.unbudgeted.map(({ category, spentMinor }) => (
              <li
                key={category.id}
                className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-2"
              >
                <span className="flex max-w-full min-w-0 items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="size-3 shrink-0 rounded-full"
                    style={{ backgroundColor: category.color }}
                  />
                  <span className="truncate">{category.name}</span>
                </span>
                <span className="ml-auto flex items-center gap-3">
                  <span className="tabular-nums">
                    {formatMoney(spentMinor, currency)}
                  </span>
                  {/* Only a category the picker offers: an archived one
                      can't take a budget. */}
                  {picker?.create.some((o) => o.id === category.id) ? (
                    <BudgetDialog
                      mode="create"
                      {...dialogProps}
                      options={picker.create}
                      presetCategory={{ id: category.id, name: category.name }}
                      saveAction={create.bind(null, periodStart)}
                    />
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {view.otherCurrency.length > 0 ? (
        <section aria-labelledby="other-currency-title" className={SECTION}>
          <h2 id="other-currency-title" className="text-lg font-semibold">
            Budgets in another currency
          </h2>
          <p className="text-sm text-muted-foreground">
            Set before your currency changed to {currency}, so they aren’t
            compared with this month’s spending.
          </p>
          <ul className="flex flex-col divide-y">
            {view.otherCurrency.map(({ budget, category }) => (
              <li
                key={budget.id}
                className="flex min-h-11 flex-wrap items-center justify-between gap-x-3 py-2"
              >
                <span className="max-w-full truncate">{category.name}</span>
                <span className="ml-auto flex items-center gap-3">
                  <span className="tabular-nums">
                    {formatMoney(budget.amountMinor, budget.currency)}
                  </span>
                  {picker ? (
                    <DeleteBudgetButton
                      categoryName={category.name}
                      monthLabel={monthLabel}
                      deleteAction={remove.bind(null, budget.id)}
                    />
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

/**
 * The period's view; null without a session or profile; 'unavailable' for
 * spend in another currency than the profile's (possible after a currency
 * change): no figures rather than wrong ones. Anything else still throws.
 */
async function viewOrUnavailable(
  periodStart: string | undefined,
): Promise<BudgetPeriodView | 'unavailable' | null> {
  try {
    return await listBudgets(periodStart);
  } catch (error) {
    if (!(error instanceof MixedCurrencyError)) throw error;
    return 'unavailable';
  }
}

/**
 * The dialog's category options for a writable month, or null for a
 * read-only one. Last month's view supplies the suggestions; if it cannot be
 * read (spend in another currency), the dialog simply suggests nothing.
 */
async function pickerFor(
  view: BudgetPeriodView,
): Promise<BudgetPickerOptions | null> {
  if (view.readOnly) return null;
  const [categories, lastMonth] = await Promise.all([
    listCategories(),
    viewOrUnavailable(shiftPeriod(view.periodStart, -1)),
  ]);
  return budgetPickerOptions(
    view,
    categories,
    lastMonth === 'unavailable' ? null : lastMonth,
  );
}
