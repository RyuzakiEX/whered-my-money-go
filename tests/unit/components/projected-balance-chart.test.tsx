// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { cloneElement } from 'react';
import type { LineProps } from 'recharts';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ProjectedBalanceChart } from '@/components/charts/projected-balance-chart';
import {
  balanceSeries,
  buildMoneyTimeline,
  type TimelineInput,
} from '@/lib/core/timeline';

import {
  event,
  input,
  TIMELINE_FIXTURE_OPENING_NEGATIVE,
  TIMELINE_FIXTURE_SHORTFALL,
  TIMELINE_FIXTURE_SPEC_S10,
} from '../core/timeline/fixtures';

/** M8-F03: the balance line. lib/core computed the points; this draws them. */

// jsdom has no layout, so the real container would measure 0 and draw nothing.
const animated = vi.hoisted(() => vi.fn());
vi.mock('recharts', async (importOriginal) => {
  const real = await importOriginal<typeof import('recharts')>();
  return {
    ...real,
    Line: (props: LineProps) => {
      animated(props.isAnimationActive);
      return <real.Line {...props} />;
    },
    ResponsiveContainer: ({
      children,
    }: {
      children: ReactElement<{ width: number; height: number }>;
    }) => cloneElement(children, { width: 320, height: 200 }),
  };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const plain = (text: string | null) =>
  (text ?? '').replace(/[\u00a0\u202f]/g, ' ');

function show(i: TimelineInput, filtered = false) {
  return render(
    <ProjectedBalanceChart
      points={balanceSeries(buildMoneyTimeline(i))}
      currency="PHP"
      filtered={filtered}
    />,
  ).container;
}

describe('ProjectedBalanceChart', () => {
  it('is one image that says where the balance starts and ends', () => {
    show(TIMELINE_FIXTURE_SPEC_S10);
    expect(plain(screen.getByRole('img').getAttribute('aria-label'))).toBe(
      'Projected balance: ₱42,000.00 now, ₱63,700.00 on Fri, Oct 9, 2026. It stays at or above zero.',
    );
  });

  it('names the day it goes below zero, and marks the point', () => {
    const container = show(TIMELINE_FIXTURE_SHORTFALL);
    expect(plain(screen.getByRole('img').getAttribute('aria-label'))).toContain(
      'It first goes below zero on Sat, Sep 12, 2026.',
    );
    expect(container.querySelectorAll('.recharts-reference-dot')).toHaveLength(
      1,
    );
  });

  it('already below zero: says so instead of naming today', () => {
    show(TIMELINE_FIXTURE_OPENING_NEGATIVE);
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(
      /It is below zero now\.$/,
    );
  });

  it('marks the point in amber, not red', () => {
    const container = show(TIMELINE_FIXTURE_SHORTFALL);
    expect(
      container
        .querySelector('.recharts-reference-dot [fill]')
        ?.getAttribute('fill'),
    ).toBe('var(--color-status-amber)');
  });

  it('spaces days by time, and labels them with their own date', () => {
    const container = show(TIMELINE_FIXTURE_SPEC_S10);
    const numbers = (
      container.querySelector('.recharts-line-curve')?.getAttribute('d') ?? ''
    )
      .split(/[MLHV,\s]+/)
      .filter(Boolean)
      .map(Number);
    const xs = [...new Set(numbers.filter((_, i) => i % 2 === 0))];
    // Sep 9 to 10 is a day; Sep 25 to Oct 9 is fourteen.
    const [now = NaN, first = NaN] = xs;
    const [late = NaN, end = NaN] = xs.slice(-2);
    expect((end - late) / (first - now)).toBeCloseTo(14, 1);
    expect(
      container.querySelector(
        '.recharts-xAxis-tick-labels .recharts-cartesian-axis-tick-value',
      )?.textContent,
    ).toBe('September 9');
  });

  it('shows a point’s date and full amount on hover', async () => {
    const container = show(TIMELINE_FIXTURE_SHORTFALL);
    const wrapper = container.querySelector('.recharts-wrapper');
    if (!wrapper) throw new Error('no chart');
    // Far right: the end of the horizon.
    fireEvent.mouseMove(wrapper, { clientX: 300, clientY: 80 });
    const tip = await vi.waitFor(() => {
      const text = plain(
        container.querySelector('.recharts-tooltip-wrapper')?.textContent ?? '',
      );
      expect(text).not.toBe('');
      return text;
    });
    expect(tip).toContain('Fri, Oct 9, 2026');
    expect(tip).toContain('₱30,000.00');
  });

  it('marks no point without a shortfall', () => {
    const container = show(TIMELINE_FIXTURE_SPEC_S10);
    expect(container.querySelector('.recharts-reference-dot')).toBeNull();
  });

  it('always draws the zero line', () => {
    for (const i of [TIMELINE_FIXTURE_SPEC_S10, TIMELINE_FIXTURE_SHORTFALL]) {
      const container = show(i);
      expect(
        container.querySelector('.recharts-reference-line line'),
      ).not.toBeNull();
      cleanup();
    }
  });

  it('puts the line at zero and the mark on the balance line', () => {
    const container = show(TIMELINE_FIXTURE_SHORTFALL);
    const at = (selector: string, name: string) =>
      Number(container.querySelector(selector)?.getAttribute(name));
    const zero = [
      ...container.querySelectorAll(
        '.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value',
      ),
    ].find((el) => plain(el.textContent) === '₱0');
    expect(at('.recharts-reference-line line', 'y1')).toBeCloseTo(
      Number(zero?.getAttribute('y')),
    );
    // stepAfter from the balance now: across to the 12th, then down to it.
    const path = container.querySelector('.recharts-line-curve');
    const [, , x, , , down] = (path?.getAttribute('d') ?? '')
      .split(/[MLHV,\s]+/)
      .filter(Boolean)
      .map(Number);
    expect(
      at(
        '.recharts-reference-dot circle, circle.recharts-reference-dot-dot',
        'cx',
      ),
    ).toBeCloseTo(x ?? NaN);
    expect(
      at(
        '.recharts-reference-dot circle, circle.recharts-reference-dot-dot',
        'cy',
      ),
    ).toBeCloseTo(down ?? NaN);
  });

  it('labels the axis in round figures, zero among them', () => {
    // ₱12,300 is where the library's default would step by ₱3,500.
    const uneven = input([event('2026-09-12', 'Food', 'out', 100)], {
      openingBalanceMinor: 1_230_000,
    });
    for (const i of [
      TIMELINE_FIXTURE_SPEC_S10,
      TIMELINE_FIXTURE_SHORTFALL,
      uneven,
    ]) {
      const labels = [
        ...show(i).querySelectorAll(
          '.recharts-yAxis-tick-labels .recharts-cartesian-axis-tick-value',
        ),
      ].map((el) => plain(el.textContent));
      expect(labels).toContain('₱0');
      for (const label of labels) expect(label).toMatch(/^-?₱(0|\d+K)$/);
      cleanup();
    }
  });

  it('has the same numbers as a table, which can be shown', async () => {
    show(TIMELINE_FIXTURE_SHORTFALL);
    const table = screen.getByRole('table');
    expect(
      within(table)
        .getAllByRole('row')
        .slice(1)
        .map((row) => plain(row.textContent)),
    ).toEqual([
      'Now₱10,000.00',
      'Sat, Sep 12, 2026-₱5,000.00',
      'Tue, Sep 15, 2026₱30,000.00',
      'Fri, Oct 9, 2026₱30,000.00',
    ]);
    await userEvent.click(
      screen.getByRole('button', { name: 'View as table' }),
    );
    expect(screen.getByRole('region').contains(table)).toBe(true);
  });

  it.each([
    [true, false],
    [false, true],
  ])('asked for less motion: %s, so animated: %s', (reduce, expected) => {
    vi.stubGlobal('matchMedia', () => ({
      matches: reduce,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    show(TIMELINE_FIXTURE_SPEC_S10);
    expect(animated).toHaveBeenLastCalledWith(expected);
  });

  it('is labelled when it leaves something out', () => {
    show(TIMELINE_FIXTURE_SPEC_S10, true);
    expect(screen.getByRole('heading').textContent).toBe('Filtered balance');
    expect(screen.getByRole('img').getAttribute('aria-label')).toMatch(
      /^Filtered balance: /,
    );
    cleanup();
    show(TIMELINE_FIXTURE_SPEC_S10);
    expect(screen.getByRole('heading').textContent).toBe('Projected balance');
  });
});
