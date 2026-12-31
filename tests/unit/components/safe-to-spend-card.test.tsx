// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  SafeToSpendCard,
  SafeToSpendCardSkeleton,
} from '@/components/dashboard/safe-to-spend-card';
import {
  safeToSpendStatus,
  type SafeToSpendResult,
} from '@/lib/core/safe-to-spend';

/**
 * M7-F01: the hero card shows the figure, its band in words, and the date it
 * holds until. It receives the result computed and only formats it.
 */

afterEach(cleanup);

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');

function result(totalMinor: number, periodIncomeMinor = 1_500_000) {
  return {
    totalMinor,
    status: safeToSpendStatus({ totalMinor, periodIncomeMinor }),
    terms: [],
    currency: 'PHP',
    horizon: { from: '2026-09-09', to: '2026-09-30' },
  } satisfies SafeToSpendResult;
}

function show(r: SafeToSpendResult, convertedAt: string | null = null) {
  render(<SafeToSpendCard state={{ kind: 'ready', result: r, convertedAt }} />);
  return screen.getByRole('region', { name: 'Safe to Spend' });
}

describe('SafeToSpendCard', () => {
  it('shows spec §9’s figure in full, and the date it holds until', () => {
    const card = show(result(2_350_000));
    expect(
      plain(within(card).getByTestId('safe-to-spend-figure').textContent),
    ).toBe('₱23,500.00');
    expect(plain(card.textContent)).toContain('Through September 30');
  });

  it.each([
    [
      2_350_000,
      'green',
      '🟢',
      'Comfortable',
      'Good news: future-you still has money.',
    ],
    [
      100_000,
      'amber',
      '🟡',
      'Go steady',
      'Your plans are covered. Keep a little cushion.',
    ],
    [
      0,
      'red',
      '🔴',
      'Nothing to spare',
      'nothing left over once your plans are counted',
    ],
    [
      -120_000,
      'red',
      '🔴',
      'Nothing to spare',
      'nothing left over once your plans are counted',
    ],
  ] as const)(
    'at %i says the %s band in words, beside its dot',
    (total, status, dot, label, line) => {
      const r = result(total);
      expect(r.status).toBe(status);
      const card = show(r);
      expect(within(card).getByText(label)).toBeTruthy();
      expect(card.textContent).toContain(line);
      // The dot repeats the words, so a screen reader skips it.
      expect(within(card).getByText(dot).getAttribute('aria-hidden')).toBe(
        'true',
      );
    },
  );

  // A large total with no known income is amber too, so amber's words must
  // not claim there is little left.
  it('does not call a large amount small when no income is known', () => {
    const card = show(result(400_000_000, 0));
    expect(card.textContent).toContain('Go steady');
    expect(card.textContent).not.toMatch(/tight|thin|low|not a lot/i);
  });

  // One centavo is amber: the words must not promise room.
  it('does not promise room when a centavo is left', () => {
    const card = show(result(1));
    expect(card.textContent).toContain('Your plans are covered');
    expect(card.textContent).not.toMatch(/room|plenty/i);
  });

  it('says so when the figure counts income that has not arrived', () => {
    const r = result(5_000_000);
    const line = 'counting income still to come';
    expect(show(r).textContent).not.toContain(line);
    cleanup();
    const card = show({
      ...r,
      terms: [
        {
          key: 'expectedIncome',
          totalMinor: 5_000_000,
          sign: 1,
          contributions: [],
        },
      ],
    });
    expect(card.textContent).toContain(line);
  });

  it('states a negative figure plainly, without alarm styling on it', () => {
    const card = show(result(-120_000));
    const figure = within(card).getByTestId('safe-to-spend-figure');
    expect(plain(figure.textContent)).toBe('-₱1,200.00');
    expect(figure.className).not.toMatch(/red|destructive/);
  });

  it('says at which rate when the figure includes another currency', () => {
    const card = show(result(2_350_000), '2026-09-08');
    expect(plain(card.textContent)).toContain(
      'converted to PHP at ECB rates of Tue, Sep 8, 2026.',
    );
  });

  it.each([
    ['no_accounts', /Add an account/],
    ['all_excluded', /left out of Safe to Spend/],
    ['unavailable', /can’t be converted right now/],
    ['error', /didn’t load this time/],
  ] as const)(
    '%s: explains itself, with no figure and no band',
    (kind, words) => {
      render(<SafeToSpendCard state={{ kind }} />);
      const card = screen.getByRole('region', { name: 'Safe to Spend' });
      expect(card.textContent).toMatch(words);
      expect(within(card).queryByTestId('safe-to-spend-figure')).toBeNull();
      expect(card.textContent).not.toMatch(/₱|🟢|🟡|🔴/u);
    },
  );

  const expense = {
    key: 'upcomingExpenses',
    sign: -1,
    totalMinor: 300_000,
    contributions: [
      {
        sourceKind: 'transaction',
        sourceId: 'rent',
        label: 'Rent',
        amountMinor: 300_000,
        date: '2026-09-20',
      },
    ],
  } as const;

  it('at zero or below, offers the timeline as a next step', () => {
    const card = show({ ...result(-200_000), terms: [expense] });
    expect(
      within(card)
        .getByRole('link', { name: 'See what’s coming up' })
        .getAttribute('href'),
    ).toBe('/timeline');
    expect(card.textContent).not.toMatch(/overspen|warning|!|should/i);
  });

  it('does not offer an empty list when nothing is scheduled', () => {
    // As lib/core returns it: every term is present, the bills empty.
    const none = (['upcomingExpenses', 'debtPayments'] as const).map(
      (key) => ({ key, sign: -1, totalMinor: 0, contributions: [] }) as const,
    );
    const card = show({ ...result(-200_000), terms: none });
    expect(within(card).queryByRole('link')).toBeNull();
    expect(card.textContent).toContain('Open the breakdown');
  });

  // The timeline lists recurring bills too, so savings never hide them.
  it.each([
    ['alone', []],
    ['with a scheduled bill', [expense]],
    [
      'with savings',
      [
        {
          key: 'plannedSavings',
          sign: -1,
          totalMinor: 10_000,
          contributions: [
            {
              sourceKind: 'goal',
              sourceId: 'trip',
              label: 'Trip',
              amountMinor: 10_000,
            },
          ],
        },
      ],
    ],
  ] as const)('a recurring bill %s leads to the timeline', (_, others) => {
    for (const key of ['upcomingExpenses', 'debtPayments'] as const) {
      const card = show({
        ...result(-500_000),
        terms: [
          ...others,
          {
            key,
            sign: -1,
            totalMinor: 1_500_000,
            contributions: [
              {
                sourceKind: 'recurring',
                sourceId: 'rent',
                label: 'Rent',
                amountMinor: 1_500_000,
                date: '2026-09-12',
              },
            ],
          },
        ],
      });
      expect(
        within(card)
          .getAllByRole('link')
          .map((link) => link.getAttribute('href')),
      ).toEqual(['/timeline']);
      cleanup();
    }
  });

  // Income that is still to come is not something to put off.
  it('does not call income a bill', () => {
    const card = show({
      ...result(-500_000),
      terms: [
        {
          key: 'expectedIncome',
          sign: 1,
          totalMinor: 1,
          contributions: [
            {
              sourceKind: 'recurring',
              sourceId: 'pay',
              label: 'Pay',
              amountMinor: 1,
              date: '2026-09-12',
            },
          ],
        },
      ],
    });
    expect(within(card).queryByRole('link')).toBeNull();
  });

  it('leads to the goals when savings are what is set aside', () => {
    const card = show({
      ...result(-500_000),
      terms: [
        {
          key: 'plannedSavings',
          sign: -1,
          totalMinor: 1_000_000,
          contributions: [
            {
              sourceKind: 'goal',
              sourceId: 'trip',
              label: 'Trip',
              amountMinor: 1_000_000,
              date: '2026-09-30',
            },
          ],
        },
      ],
    });
    expect(
      within(card)
        .getByRole('link', { name: 'Review your goals' })
        .getAttribute('href'),
    ).toBe('/goals');
  });

  it('offers no next step while there is money left', () => {
    const card = show({ ...result(100_000), terms: [expense] });
    expect(within(card).queryByRole('link')).toBeNull();
  });

  it('explains itself until dismissed, and remembers that', async () => {
    const ready = {
      kind: 'ready',
      result: result(2_350_000),
      convertedAt: null,
    } as const;
    const dismiss = vi.fn(() => Promise.resolve());
    render(<SafeToSpendCard state={ready} onDismissExplainer={dismiss} />);
    expect(screen.getByRole('note').textContent).toContain(
      'This isn’t your balance',
    );
    await userEvent.click(screen.getByRole('button', { name: 'Got it' }));
    expect(screen.queryByRole('note')).toBeNull();
    expect(dismiss).toHaveBeenCalledOnce();
    expect(document.activeElement?.textContent).toBe('Safe to Spend');
  });

  it('does not explain a figure it is not showing', () => {
    render(
      <SafeToSpendCard
        state={{ kind: 'no_accounts' }}
        onDismissExplainer={vi.fn()}
      />,
    );
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('has a loading state', () => {
    const { container } = render(<SafeToSpendCardSkeleton />);
    expect(
      container.querySelectorAll('[data-slot="skeleton"]').length,
    ).toBeGreaterThan(0);
  });
});
