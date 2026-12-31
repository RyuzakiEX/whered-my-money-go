// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TimelineLoading from '@/app/(app)/timeline/loading';
import TimelinePage from '@/app/(app)/timeline/page';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import { buildMoneyTimeline, type TimelineInput } from '@/lib/core/timeline';
import type { TimelineView } from '@/lib/server/queries/timeline';

import {
  TIMELINE_FIXTURE_EMPTY,
  TIMELINE_FIXTURE_OPENING_NEGATIVE,
  TIMELINE_FIXTURE_SPEC_S10,
} from '../core/timeline/fixtures';

/**
 * M8-F01, the timeline page. An async Server Component: called for its JSX,
 * then rendered, with getTimeline mocked to what lib/core really returns.
 * The page formats that result; it adds nothing up and sorts nothing.
 */

vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
const getProfile = vi.hoisted(() => vi.fn());
const getTimeline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/queries/profile', () => ({ getProfile }));
vi.mock('@/lib/server/queries/timeline', () => ({ getTimeline }));

const view = (
  input: TimelineInput,
  over: Partial<TimelineView> = {},
): TimelineView => ({
  result: buildMoneyTimeline(input),
  accounts: 'counted',
  convertedAt: null,
  ...over,
});

beforeEach(() => {
  getProfile.mockResolvedValue({ currency: 'PHP', timezone: 'Asia/Manila' });
  getTimeline.mockResolvedValue(view(TIMELINE_FIXTURE_SPEC_S10));
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const plain = (el: Element) => el.textContent.replace(/[\u00a0\u202f]/g, ' ');

async function show() {
  return render(await TimelinePage());
}

const days = () => screen.getAllByTestId('timeline-day');
const events = () => screen.getAllByTestId('timeline-event');

describe('the forecast', () => {
  it('asks for the next 30 days', async () => {
    await show();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Timeline',
    );
    expect(getTimeline).toHaveBeenCalledWith(30);
  });

  it('starts from today and the balance now', async () => {
    await show();
    const today = plain(screen.getByTestId('timeline-today'));
    expect(today).toContain('Today');
    expect(today).toContain('Wed, Sep 9, 2026');
    expect(today).toContain('₱42,000.00');
  });

  it('reads spec §10 in order, with the balance after each event', async () => {
    await show();
    expect(
      events().map((event) => [
        plain(within(event).getByTestId('event-label')),
        plain(within(event).getByTestId('event-amount')),
        plain(within(event).getByTestId('event-balance')),
      ]),
    ).toEqual([
      ['Salary', '+₱35,000.00, money in', 'Balance ₱77,000.00'],
      ['Rent', '−₱15,000.00, money out', 'Balance ₱62,000.00'],
      ['Credit Card', '−₱8,500.00, money out', 'Balance ₱53,500.00'],
      ['Freelance', '+₱12,000.00, money in', 'Balance ₱65,500.00'],
      ['Internet', '−₱1,800.00, money out', 'Balance ₱63,700.00'],
    ]);
  });

  it('shows every amount in the profile’s currency', async () => {
    const [salary] = TIMELINE_FIXTURE_SPEC_S10.events;
    if (!salary) throw new Error('fixture');
    getTimeline.mockResolvedValue(
      view({
        ...TIMELINE_FIXTURE_SPEC_S10,
        currency: 'USD',
        events: [{ ...salary, currency: 'USD' }],
      }),
    );
    const { container } = await show();
    const text = plain(container);
    expect(text).not.toContain('₱');
    expect(text.match(/\$[\d,.]+\d/g)).toEqual([
      '$42,000.00', // now
      '$77,000.00', // end of day
      '$35,000.00', // the event
      '$77,000.00', // after it
    ]);
  });

  it('colours money in and money out differently', async () => {
    await show();
    const [salary, rent] = screen.getAllByTestId('event-amount');
    expect(salary?.className).toContain('text-income');
    expect(rent?.className).toContain('text-expense');
  });

  it('groups a day’s events under its date and closing balance', async () => {
    const [first, second, ...rest] = TIMELINE_FIXTURE_SPEC_S10.events;
    if (!first || !second) throw new Error('fixture');
    getTimeline.mockResolvedValue(
      view({
        ...TIMELINE_FIXTURE_SPEC_S10,
        events: [first, { ...second, date: first.date }, ...rest],
      }),
    );
    await show();
    // Four days with something on them, and no row for the days between.
    expect(days()).toHaveLength(4);
    const day = days()[0];
    if (!day) throw new Error('no day');
    // In order, so the last balance is the one the day closes on.
    expect(
      within(day)
        .getAllByTestId('event-balance')
        .map((el) => plain(el)),
    ).toEqual(['Balance ₱77,000.00', 'Balance ₱62,000.00']);
    expect(within(day).getByRole('heading').textContent).toBe(
      'Thu, Sep 10, 2026',
    );
    expect(plain(within(day).getByTestId('day-balance'))).toBe(
      'End of day ₱62,000.00',
    );
  });

  it('links a one-off event to its row, and marks a recurring one', async () => {
    const [salary, rent] = TIMELINE_FIXTURE_SPEC_S10.events;
    if (!salary || !rent) throw new Error('fixture');
    getTimeline.mockResolvedValue(
      view({
        ...TIMELINE_FIXTURE_SPEC_S10,
        events: [
          { ...salary, sourceKind: 'scheduled', sourceId: 'pay' },
          {
            ...rent,
            sourceKind: 'recurring',
            sourceId: `rule-1:${rent.date}`,
            recurringTransactionId: 'rule-1',
          },
        ],
      }),
    );
    await show();
    const [oneOff, repeats] = events();
    if (!oneOff || !repeats) throw new Error('no events');
    expect(
      within(oneOff).getByRole('link', { name: 'Salary' }).getAttribute('href'),
    ).toBe(
      '/transactions?range=custom&from=2026-09-10&to=2026-09-10#transaction-pay',
    );
    expect(oneOff.textContent).not.toContain('Repeats');
    // A rule has no page until M8-F04.
    expect(within(repeats).queryByRole('link')).toBeNull();
    expect(repeats.textContent).toContain('Repeats');
  });

  it('states a balance below zero without alarm', async () => {
    getTimeline.mockResolvedValue(view(TIMELINE_FIXTURE_OPENING_NEGATIVE));
    const { container } = await show();
    expect(plain(screen.getByTestId('timeline-today'))).toContain('-₱2,000.00');
    expect(container.textContent).not.toMatch(/warning|overspen|!/i);
  });
});

describe('what the list does not show is said', () => {
  it('names the day a cut list stops at', async () => {
    getTimeline.mockResolvedValue(
      view({ ...TIMELINE_FIXTURE_SPEC_S10, maxEvents: 2 }),
    );
    await show();
    expect(days()).toHaveLength(2);
    expect(plain(screen.getByRole('note'))).toContain(
      'stops at Sat, Sep 12, 2026',
    );
  });

  it('says nothing of the kind about a whole list', async () => {
    await show();
    expect(screen.queryByRole('note')).toBeNull();
    expect(screen.queryByTestId('converted-note')).toBeNull();
  });

  it('says at which rate amounts were converted', async () => {
    getTimeline.mockResolvedValue(
      view(TIMELINE_FIXTURE_SPEC_S10, { convertedAt: '2026-09-08' }),
    );
    await show();
    expect(plain(screen.getByTestId('converted-note'))).toContain(
      'Sep 8, 2026',
    );
  });
});

describe('when there is no forecast to show', () => {
  it('nothing coming up keeps today’s balance and says what to do', async () => {
    getTimeline.mockResolvedValue(view(TIMELINE_FIXTURE_EMPTY));
    await show();
    expect(plain(screen.getByTestId('timeline-today'))).toContain('₱42,000.00');
    expect(screen.queryAllByTestId('timeline-day')).toEqual([]);
    expect(
      screen.getByRole('heading', { name: 'Nothing coming up' }),
    ).toBeTruthy();
  });

  it.each([
    ['none', /Add an account/],
    ['all_excluded', /left out of Safe to Spend/],
  ] as const)(
    'accounts: %s explains itself with no figure',
    async (accounts, words) => {
      getTimeline.mockResolvedValue(view(TIMELINE_FIXTURE_EMPTY, { accounts }));
      const { container } = await show();
      expect(container.textContent).toMatch(words);
      expect(container.textContent).not.toContain('₱');
      expect(
        screen
          .getByRole('link', { name: 'Go to accounts' })
          .getAttribute('href'),
      ).toBe('/accounts');
    },
  );

  it('a missing exchange rate shows no figure rather than a wrong one', async () => {
    getTimeline.mockRejectedValue(
      new MixedCurrencyError('PHP', 'USD', 'timeline'),
    );
    const { container } = await show();
    expect(
      screen.getByRole('heading', { name: 'Figures unavailable' }),
    ).toBeTruthy();
    expect(container.textContent).not.toContain('₱');
  });

  it('any other failure is not dressed up as one', async () => {
    getTimeline.mockRejectedValue(new Error('read failed'));
    await expect(TimelinePage()).rejects.toThrow('read failed');
  });

  it.each(['profile', 'timeline'])(
    'signs out when there is no %s',
    async (missing) => {
      (missing === 'profile' ? getProfile : getTimeline).mockResolvedValue(
        null,
      );
      await expect(TimelinePage()).rejects.toThrow('redirect /auth/signout');
    },
  );

  it('has a loading state', () => {
    render(<TimelineLoading />);
    expect(screen.getByRole('status').textContent).toContain('Loading');
  });
});
