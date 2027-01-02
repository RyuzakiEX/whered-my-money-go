import type { BrowserContext } from '@playwright/test';

import {
  generateDemoData,
  type DemoTransaction,
} from '../../scripts/seed-demo/generate.mjs';

import { clientFor, signInAsExisting } from './session';

/**
 * The demo seed's expected figures (M4-B05), worked out here from the
 * generator's own rows with plain integer sums — deliberately NOT through
 * lib/core, so a bug there cannot also be in the expectation. The rules are
 * spec §8's, restated: actuals only (dated on or before today), transfers
 * are neither income nor spending, savings = income − expenses.
 */

export const DEMO_EMAIL = 'demo@example.com';
const DEMO_PASSWORD = 'demo-password-123';

/** Today in the demo user's timezone: the seed's anchor and the app's today. */
export const DEMO_ANCHOR = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Manila',
}).format(new Date());

export async function signInAsDemo(
  context: BrowserContext,
  baseURL: string | undefined,
) {
  await signInAsExisting(
    context,
    baseURL ?? 'http://localhost:3000',
    DEMO_EMAIL,
    process.env['DEMO_PASSWORD'] ?? DEMO_PASSWORD,
  );
}

/** A client acting as the demo user, to read what was seeded. */
export const demoClient = () =>
  clientFor(DEMO_EMAIL, process.env['DEMO_PASSWORD'] ?? DEMO_PASSWORD);

function monthStart(date: string, back: number): string {
  const index =
    Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1 - back;
  const y = Math.floor(index / 12);
  const m = (index % 12) + 1;
  return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
}

const sum = (rows: readonly DemoTransaction[]) =>
  rows.reduce((total, row) => total + row.amountMinor, 0);

export interface DemoExpectation {
  readonly incomeMinor: number;
  readonly expensesMinor: number;
  readonly savingsMinor: number;
  readonly prior: {
    readonly incomeMinor: number;
    readonly expensesMinor: number;
  };
  /** Transfer legs this month: there, and excluded from every figure. */
  readonly transfersThisMonth: number;
  /** Rows after today: there in the data, absent from every figure. */
  readonly scheduled: readonly DemoTransaction[];
  /** This month's spending by category name ('Uncategorised' for none). */
  readonly byCategory: ReadonlyMap<string, number>;
}

export function expectedFigures(anchor = DEMO_ANCHOR): DemoExpectation {
  const { transactions } = generateDemoData(anchor);
  const current = monthStart(anchor, 0);
  const prior = monthStart(anchor, 1);
  const actual = transactions.filter((t) => t.occurredOn <= anchor);
  const inMonth = (from: string, to: string) =>
    actual.filter((t) => t.occurredOn >= from && t.occurredOn < to);
  const thisMonth = inMonth(current, '9999-99-99');
  const lastMonth = inMonth(prior, current);
  const of = (rows: DemoTransaction[], type: 'income' | 'expense') =>
    rows.filter((t) => t.type === type);

  const byCategory = new Map<string, number>();
  for (const t of of(thisMonth, 'expense')) {
    const name = t.category?.[0] ?? 'Uncategorised';
    byCategory.set(name, (byCategory.get(name) ?? 0) + t.amountMinor);
  }
  const incomeMinor = sum(of(thisMonth, 'income'));
  const expensesMinor = sum(of(thisMonth, 'expense'));
  return {
    incomeMinor,
    expensesMinor,
    savingsMinor: incomeMinor - expensesMinor,
    prior: {
      incomeMinor: sum(of(lastMonth, 'income')),
      expensesMinor: sum(of(lastMonth, 'expense')),
    },
    transfersThisMonth: thisMonth.filter((t) => t.type === 'transfer').length,
    scheduled: transactions.filter((t) => t.occurredOn > anchor),
    byCategory,
  };
}

/** `₱1,234.56` from 123456, written out by hand rather than formatMoney. */
export function peso(minor: number): string {
  const sign = minor < 0 ? '-' : '';
  const abs = Math.abs(minor);
  const whole = Math.floor(abs / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${sign}₱${whole}.${String(abs % 100).padStart(2, '0')}`;
}
