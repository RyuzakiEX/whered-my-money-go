// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SafeToSpendBreakdown } from '@/components/dashboard/safe-to-spend-breakdown';
import type { SafeToSpendResult } from '@/lib/core/safe-to-spend';

/**
 * M7-F02: spec §9's arithmetic as a table, each item linked to its record.
 * Everything shown is what computeSafeToSpend returned.
 */

afterEach(cleanup);

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

const SPEC_S9: SafeToSpendResult = {
  totalMinor: 2_350_000,
  status: 'green',
  currency: 'PHP',
  horizon: { from: '2026-09-09', to: '2026-09-30' },
  terms: [
    {
      key: 'currentBalance',
      sign: 1,
      totalMinor: 4_200_000,
      contributions: [
        {
          sourceKind: 'account',
          sourceId: 'bpi',
          label: 'BPI',
          amountMinor: 4_250_000,
        },
        {
          sourceKind: 'account',
          sourceId: 'card',
          label: 'Card',
          amountMinor: -50_000,
        },
      ],
    },
    {
      key: 'expectedIncome',
      sign: 1,
      totalMinor: 1_500_000,
      contributions: [
        {
          sourceKind: 'transaction',
          sourceId: 'pay',
          label: 'Salary',
          amountMinor: 1_500_000,
          date: '2026-09-15',
        },
      ],
    },
    {
      key: 'upcomingExpenses',
      sign: -1,
      totalMinor: 1_850_000,
      contributions: [
        {
          sourceKind: 'transaction',
          sourceId: 'rent',
          label: 'Rent',
          amountMinor: 1_850_000,
          date: '2026-09-20',
        },
      ],
    },
    {
      key: 'plannedSavings',
      sign: -1,
      totalMinor: 1_500_000,
      contributions: [
        {
          sourceKind: 'goal',
          sourceId: 'fund',
          label: 'Emergency Fund',
          amountMinor: 1_500_000,
        },
      ],
    },
    { key: 'debtPayments', sign: -1, totalMinor: 0, contributions: [] },
  ],
};

async function open(convertedAt: string | null = null) {
  const user = userEvent.setup();
  render(<SafeToSpendBreakdown result={SPEC_S9} convertedAt={convertedAt} />);
  await user.click(screen.getByRole('button', { name: /worked out/ }));
  return { user, table: screen.getByRole('table') };
}

describe('SafeToSpendBreakdown', () => {
  it('lays out all five terms in order, with their signs, then the total', async () => {
    const { table } = await open();
    const rows = within(table)
      .getAllByRole('row')
      .map((row) => plain(row.textContent));
    expect(rows).toEqual([
      'LineAmount',
      'Current balance₱42,000.00',
      '+plus Expected income₱15,000.00',
      '−minus Upcoming expenses₱18,500.00',
      '−minus Planned savings₱15,000.00',
      '−minus Debt payments₱0.00',
      'Safe to Spend₱23,500.00',
    ]);
  });

  it('shows an empty term as a zero that does not pretend to open', async () => {
    const { table } = await open();
    expect(
      within(table).queryByRole('button', { name: /Debt payments/ }),
    ).toBeNull();
    expect(within(table).getByText('Debt payments')).toBeTruthy();
  });

  it.each([
    ['Current balance', 'BPI', '/accounts/bpi', '₱42,500.00'],
    ['Current balance', 'Card', '/accounts/card', '-₱500.00'],
    [
      'Expected income',
      'Salary',
      '/transactions?range=custom&from=2026-09-15&to=2026-09-15#transaction-pay',
      '₱15,000.00',
    ],
    ['Planned savings', 'Emergency Fund', '/goals#goal-fund', '₱15,000.00'],
  ])(
    '%s opens to %s, linked to its record',
    async (term, item, href, amount) => {
      const { user, table } = await open();
      const button = within(table).getByRole('button', {
        name: new RegExp(term),
      });
      expect(button.getAttribute('aria-expanded')).toBe('false');
      expect(
        within(table).queryByRole('link', { name: new RegExp(item) }),
      ).toBeNull();
      await user.click(button);
      expect(button.getAttribute('aria-expanded')).toBe('true');
      const link = within(table).getByRole('link', { name: new RegExp(item) });
      expect(link.getAttribute('href')).toBe(href);
      expect(plain(link.closest('tr')?.textContent ?? '')).toContain(amount);
    },
  );

  it('says so when any line was converted, and only then', async () => {
    await open('2026-09-08');
    expect(screen.getByRole('dialog').textContent).toContain(
      'converted to PHP at ECB rates',
    );
    cleanup();
    await open();
    expect(screen.queryByTestId('converted-note')).toBeNull();
  });

  it('gives focus back to the button when closed', async () => {
    const { user } = await open();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('table')).toBeNull();
    expect(document.activeElement?.textContent).toContain('worked out');
  });

  it('lists every occurrence of one rule, each with its date', async () => {
    const errors = vi.spyOn(console, 'error').mockReturnValue(undefined);
    const user = userEvent.setup();
    const weekly = ['2026-09-14', '2026-09-21'].map((date) => ({
      sourceKind: 'recurring' as const,
      sourceId: 'gym',
      label: 'Gym',
      amountMinor: 50_000,
      date,
    }));
    render(
      <SafeToSpendBreakdown
        convertedAt={null}
        result={{
          ...SPEC_S9,
          terms: SPEC_S9.terms.map((term) =>
            term.key === 'upcomingExpenses'
              ? { ...term, contributions: weekly }
              : term,
          ),
        }}
      />,
    );
    await user.click(screen.getByRole('button', { name: /worked out/ }));
    await user.click(screen.getByRole('button', { name: /Upcoming expenses/ }));
    const links = screen.getAllByRole('link', { name: /Gym/ });
    expect(links.map((link) => plain(link.textContent))).toEqual([
      'GymSeptember 14',
      'GymSeptember 21',
    ]);
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/settings/recurring#recurring-gym',
      '/settings/recurring#recurring-gym',
    ]);
    // React warns about two rows with one key.
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});
