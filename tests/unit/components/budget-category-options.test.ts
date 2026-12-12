import { describe, expect, it } from 'vitest';

import { budgetPickerOptions } from '@/app/(app)/budget/category-options';
import type { CategoryListItem } from '@/lib/core/types';
import type { BudgetPeriodView } from '@/lib/server/queries/budgets';

/**
 * M5-F02: the picker offers only active expense categories without a budget
 * this month, so the duplicate error is unreachable through normal use; each
 * carries its spend so far and last month's limit in this currency.
 */

const cat = (
  id: string,
  type: 'expense' | 'income' = 'expense',
  archivedAt: string | null = null,
): CategoryListItem => ({
  id,
  name: id,
  type,
  color: '#000000',
  icon: 'tag',
  isDefault: false,
  archivedAt,
  createdAt: '2026-01-01T00:00:00Z',
  transactionCount: 0,
});

const bc = (id: string) => ({
  id,
  name: id,
  color: '#000000',
  icon: 'tag',
  archivedAt: null,
});

function budgetItem(categoryId: string, amountMinor: number, currency = 'PHP') {
  return {
    budget: {
      id: `b-${categoryId}`,
      categoryId,
      amountMinor,
      currency: currency as 'PHP',
      period: 'monthly' as const,
      periodStart: '2026-12-01',
      createdAt: '',
      updatedAt: '',
    },
    category: bc(categoryId),
    progress: {
      budgetMinor: amountMinor,
      spentMinor: 4_000,
      remainingMinor: amountMinor - 4_000,
      percentUsed: 0,
      status: 'on_track' as const,
      daysElapsed: 1,
      daysRemaining: 30,
      daysInPeriod: 31,
    },
  };
}

function view(overrides: Partial<BudgetPeriodView> = {}): BudgetPeriodView {
  return {
    today: '2026-12-12',
    currency: 'PHP',
    periodStart: '2026-12-01',
    periodEnd: '2026-12-31',
    access: 'current',
    readOnly: false,
    items: [],
    unbudgeted: [],
    otherCurrency: [],
    totals: { budgetMinor: 0, spentMinor: 0, remainingMinor: 0 },
    convertedAt: null,
    ...overrides,
  };
}

const CATEGORIES = [
  cat('Food'),
  cat('Rent'),
  cat('Pets'),
  cat('Travel'),
  cat('Salary', 'income'),
  cat('Old', 'expense', '2026-06-01T00:00:00Z'),
];

describe('budgetPickerOptions', () => {
  it('offers active expense categories without a budget this month', () => {
    const picker = budgetPickerOptions(
      view({
        items: [budgetItem('Food', 1_000_000)],
        otherCurrency: [
          {
            budget: budgetItem('Travel', 50_000, 'USD').budget,
            category: bc('Travel'),
          },
        ],
      }),
      CATEGORIES,
      null,
    );
    // Not Food (budgeted), not Travel (budgeted, in USD), not Salary
    // (income), not Old (archived).
    expect(picker.create.map((o) => o.id)).toEqual(['Pets', 'Rent']);
  });

  it("adds the budget's own category when editing it", () => {
    const picker = budgetPickerOptions(
      view({ items: [budgetItem('Food', 1_000_000)] }),
      CATEGORIES,
      null,
    );
    expect(picker.forEdit(bc('Food')).map((o) => o.id)).toEqual([
      'Food',
      'Pets',
      'Rent',
      'Travel',
    ]);
  });

  it("carries spend so far and last month's limit in this currency only", () => {
    const picker = budgetPickerOptions(
      view({
        unbudgeted: [{ category: bc('Pets'), spentMinor: 150_000 }],
      }),
      CATEGORIES,
      view({
        periodStart: '2026-11-01',
        items: [budgetItem('Pets', 300_000), budgetItem('Rent', 9_000, 'USD')],
      }),
    );
    const pets = picker.create.find((o) => o.id === 'Pets');
    const rent = picker.create.find((o) => o.id === 'Rent');
    expect(pets).toEqual({
      id: 'Pets',
      name: 'Pets',
      spentMinor: 150_000,
      lastMonthMinor: 300_000,
    });
    expect(rent?.lastMonthMinor).toBeNull();
    expect(rent?.spentMinor).toBe(0);
  });
});
