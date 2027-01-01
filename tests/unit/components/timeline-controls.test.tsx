// @vitest-environment jsdom
import { act, cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Suspense, use, useState, type ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { TimelineControls } from '@/components/timeline/timeline-controls';
import type { TimelineParams } from '@/lib/validation/timeline-params';

/** M8-F02: every choice is a navigation; nothing filters in the browser. */

const push = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({
  usePathname: () => '/timeline',
  useRouter: () => ({ push }),
}));

// The real one ignores clicks outside Next's own router context. What a click
// does in the app is tests/e2e/timeline-page.spec.ts.
vi.mock('next/link', () => ({
  default: ({
    onNavigate,
    href,
    children,
    'aria-current': current,
  }: ComponentProps<'a'> & {
    onNavigate?: (event: { preventDefault: () => void }) => void;
  }) => (
    <a
      href={href}
      aria-current={current}
      onClick={(event) => {
        event.preventDefault();
        // As the real one does: it navigates too, unless told not to.
        const preventDefault = vi.fn();
        onNavigate?.({ preventDefault });
        if (preventDefault.mock.calls.length === 0) push(href);
      }}
    >
      {children}
    </a>
  ),
}));

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const WALLET = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const FOOD = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';

function controls(params: Partial<TimelineParams> = {}) {
  return (
    <TimelineControls
      params={{ horizon: 30, ...params }}
      accounts={[{ id: WALLET, name: 'Wallet' }]}
      categories={[
        { id: FOOD, name: 'Food', type: 'expense' },
        { id: SALARY, name: 'Salary', type: 'income' },
      ]}
    />
  );
}

const SALARY = '4f0d7e8c-2d5a-4a6e-9b7c-9e1f2a3b4c5d';

const urls = () => push.mock.calls.map(([url]) => url as string);
const horizons = () =>
  within(screen.getByRole('navigation', { name: 'How far ahead' }));

describe('the horizon', () => {
  it('offers four, and marks the one shown', () => {
    render(controls({ horizon: 60 }));
    const links = horizons().getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual([
      '7 days',
      '30 days',
      '60 days',
      '90 days',
    ]);
    expect(
      links
        .filter((l) => l.getAttribute('aria-current') === 'true')
        .map((l) => l.textContent),
    ).toEqual(['60 days']);
  });

  it('is a real link that keeps the filters, 30 days being the clean URL', () => {
    render(controls({ horizon: 60, direction: 'out' }));
    const href = (name: string) =>
      horizons().getByRole('link', { name }).getAttribute('href');
    expect(href('90 days')).toBe('/timeline?horizon=90&direction=out');
    expect(href('30 days')).toBe('/timeline?direction=out');
  });

  it('navigates once, without jumping to the top', async () => {
    const user = userEvent.setup();
    render(controls());
    await user.click(horizons().getByRole('link', { name: '7 days' }));
    expect(push.mock.calls).toEqual([
      ['/timeline?horizon=7', { scroll: false }],
    ]);
  });

  it('choosing the one shown does nothing', async () => {
    const user = userEvent.setup();
    render(controls({ horizon: 7 }));
    await user.click(horizons().getByRole('link', { name: '7 days' }));
    expect(push).not.toHaveBeenCalled();
  });

  it('is not listed as a filter', () => {
    render(controls({ horizon: 7 }));
    expect(screen.queryByRole('button', { name: 'Clear all' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Filters' })).toBeTruthy();
  });
});

describe('the filters', () => {
  it.each([
    ['Account', WALLET, `account=${WALLET}`],
    ['Category', FOOD, `category=${FOOD}`],
    ['Direction', 'in', 'direction=in'],
  ])('%s is applied, keeping the horizon', async (label, value, param) => {
    const user = userEvent.setup();
    render(controls({ horizon: 7 }));
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeTruthy();
    await user.selectOptions(screen.getByLabelText(label), value);
    expect(urls()).toEqual([`/timeline?horizon=7&${param}`]);
  });

  it('lists each category under its own type', async () => {
    const user = userEvent.setup();
    render(controls());
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    const inGroup = (name: string) =>
      within(screen.getByRole('group', { name }))
        .getAllByRole('option')
        .map((o) => o.textContent);
    expect(inGroup('Expense')).toEqual(['Food']);
    expect(inGroup('Income')).toEqual(['Salary']);
  });

  it('names each one, and removes one or all, keeping the horizon', async () => {
    const user = userEvent.setup();
    render(
      controls({
        horizon: 90,
        account: WALLET,
        category: FOOD,
        direction: 'out',
      }),
    );
    expect(
      screen.getByRole('button', { name: /^Filters,\s*3\s*applied$/ }),
    ).toBeTruthy();
    for (const name of ['Wallet', 'Food']) {
      expect(
        screen.getByRole('button', { name: `Remove filter: ${name}` }),
      ).toBeTruthy();
    }
    await user.click(
      screen.getByRole('button', { name: 'Remove filter: Money out' }),
    );
    await user.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(urls()).toEqual([
      `/timeline?horizon=90&account=${WALLET}&category=${FOOD}`,
      '/timeline?horizon=90',
    ]);
  });

  it('a second choice made while the first is loading adds to it', async () => {
    const user = userEvent.setup();
    // A navigation that never lands: the URL's params stay as they were.
    const never = new Promise<never>(() => undefined);
    function Page() {
      const [going, setGoing] = useState(false);
      push.mockImplementation(() => {
        setGoing(true);
      });
      if (going) use(never);
      return controls();
    }
    render(
      <Suspense fallback={null}>
        <Page />
      </Suspense>,
    );
    await user.click(horizons().getByRole('link', { name: '90 days' }));
    await act(async () => {
      await Promise.resolve();
    });
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    await user.selectOptions(screen.getByLabelText('Direction'), 'out');
    expect(urls()).toEqual([
      '/timeline?horizon=90',
      '/timeline?horizon=90&direction=out',
    ]);
  });
});
