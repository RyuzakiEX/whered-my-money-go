// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CategoryBreakdown } from '@/components/charts/category-breakdown';
import type { CategoryBreakdown as Breakdown } from '@/lib/core/aggregates/breakdown';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

// Recharts' ResponsiveContainer measures its parent; jsdom has no layout
// and no ResizeObserver.
vi.stubGlobal(
  'ResizeObserver',
  class {
    observe = vi.fn();
    unobserve = vi.fn();
    disconnect = vi.fn();
  },
);

const breakdown: Breakdown = {
  totalMinor: 65_000,
  slices: [
    {
      kind: 'category',
      category: { id: 'c-food', name: 'Food', color: '#e11d48', icon: 'tag' },
      amountMinor: 24_000,
      shareBps: 3692,
    },
    {
      kind: 'category',
      category: { id: 'c-rent', name: 'Rent', color: '#2563eb', icon: 'tag' },
      amountMinor: 21_000,
      shareBps: 3231,
    },
    { kind: 'uncategorised', amountMinor: 20_000, shareBps: 3077 },
  ],
};

function renderIt(b: Breakdown = breakdown) {
  return render(
    <CategoryBreakdown breakdown={b} currency="PHP" periodLabel="This month" />,
  );
}

afterEach(cleanup);

describe('CategoryBreakdown', () => {
  it('labels the chart with the total and the largest slice', () => {
    renderIt();
    expect(screen.getByRole('img').getAttribute('aria-label')).toBe(
      'Spending by category, this month: ₱650.00 in total; the largest is Food, 36.92%',
    );
  });

  it('links each category to its filtered transactions', () => {
    renderIt();
    const legend = screen.getByRole('list', { name: 'Categories' });
    const links = within(legend).getAllByRole('link');
    expect(links.map((l) => l.getAttribute('href'))).toEqual([
      '/transactions?category=c-food&range=this-month',
      '/transactions?category=c-rent&range=this-month',
    ]);
    expect(links[0]?.textContent).toMatch(/Food\s*₱240\.00\s*36\.92%/);
  });

  it('shows uncategorised spending without a link', () => {
    renderIt();
    const legend = screen.getByRole('list', { name: 'Categories' });
    const item = within(legend).getByText('Uncategorised').closest('li');
    expect(item).not.toBeNull();
    expect(within(item as HTMLElement).queryByRole('link')).toBeNull();
    expect(item?.textContent).toContain('30.77%');
  });

  it('tabulates every slice with a 100% total', () => {
    renderIt();
    const table = screen.getByRole('table');
    expect(within(table).getAllByRole('row')).toHaveLength(5);
    expect(
      within(table).getByRole('row', { name: /^Total/ }).textContent,
    ).toMatch(/Total\s*₱650\.00\s*100\.00%/);
  });

  it('says so when nothing was spent', () => {
    renderIt({ totalMinor: 0, slices: [] });
    expect(screen.queryByRole('img')).toBeNull();
    expect(
      screen.getByText(/No spending recorded this month yet/),
    ).toBeTruthy();
  });
});
