// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import TimelineLoading from '@/app/(app)/timeline/loading';
import TimelinePage from '@/app/(app)/timeline/page';
import { toCalendarDate } from '@/lib/core/dates/calendar-date';
import { MixedCurrencyError } from '@/lib/core/money/arithmetic';
import { buildMoneyTimeline, type TimelineInput } from '@/lib/core/timeline';
import type { RecordableOccurrence } from '@/lib/core/recurrence';
import type { TimelineView } from '@/lib/server/queries/timeline';

import {
  TIMELINE_FIXTURE_EMPTY,
  TIMELINE_FIXTURE_OPENING_NEGATIVE,
  TIMELINE_FIXTURE_SHORTFALL,
  TIMELINE_FIXTURE_SPEC_S10,
} from '../core/timeline/fixtures';

/**
 * M8-F01, the timeline page. An async Server Component: called for its JSX,
 * then rendered, with getTimeline mocked to what lib/core really returns.
 * The page formats that result; it adds nothing up and sorts nothing.
 */

vi.mock('next/navigation', () => ({
  usePathname: () => '/timeline',
  useRouter: () => ({ push: vi.fn() }),
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
const getProfile = vi.hoisted(() => vi.fn());
const getTimeline = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/queries/profile', () => ({ getProfile }));
const getUnrecorded = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/queries/timeline', () => ({
  getTimeline,
  getUnrecorded,
}));
// The sheet lives in the (app) layout; the page only opens it.
const record = vi.hoisted(() => vi.fn());
vi.mock(
  '@/components/transactions/add-transaction-provider',
  async (original) => ({
    ...(await original<object>()),
    useAddTransaction: () => ({ record }),
  }),
);
const listAccounts = vi.hoisted(() => vi.fn());
const listCategories = vi.hoisted(() => vi.fn());
vi.mock('@/lib/server/queries/accounts', () => ({ listAccounts }));
vi.mock('@/lib/server/queries/categories', () => ({ listCategories }));

const WALLET = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const LOCKED = '2d8b5c6a-0b3e-4e4c-9f5a-7c9d0e1f2a3b';
const FOOD = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';

const view = (
  input: TimelineInput,
  over: Partial<TimelineView> = {},
): TimelineView => ({
  result: buildMoneyTimeline(input),
  recordable: {},
  accounts: 'counted',
  convertedAt: null,
  ...over,
});

beforeEach(() => {
  getProfile.mockResolvedValue({ currency: 'PHP', timezone: 'Asia/Manila' });
  getTimeline.mockResolvedValue(view(TIMELINE_FIXTURE_SPEC_S10));
  getUnrecorded.mockResolvedValue([]);
  listAccounts.mockResolvedValue([
    { id: WALLET, name: 'Wallet', archivedAt: null },
    {
      id: LOCKED,
      name: 'Locked savings',
      archivedAt: null,
      excludeFromSafeToSpend: true,
    },
  ]);
  listCategories.mockResolvedValue([
    { id: FOOD, name: 'Food', type: 'expense' },
  ]);
});
afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

const plain = (el: Element) => el.textContent.replace(/[\u00a0\u202f]/g, ' ');

type Params = Record<string, string | string[] | undefined>;
const page = (params: Params = {}) =>
  TimelinePage({ searchParams: Promise.resolve(params) });

async function show(params?: Params) {
  return render(await page(params));
}

const days = () => screen.getAllByTestId('timeline-day');
const events = () => screen.getAllByTestId('timeline-event');

describe('the forecast', () => {
  it('asks for the next 30 days', async () => {
    await show();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe(
      'Timeline',
    );
    expect(getTimeline).toHaveBeenCalledWith(30, {});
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
    expect(plain(container)).not.toContain('₱');
    const list = [screen.getByTestId('timeline-today'), ...days()];
    expect(
      list
        .map(plain)
        .join(' ')
        .match(/\$[\d,.]+\d/g),
    ).toEqual([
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
    expect(
      within(repeats).getByRole('link', { name: 'Rent' }).getAttribute('href'),
    ).toBe('/settings/recurring#recurring-rule-1');
    expect(repeats.textContent).toContain('Repeats');
  });

  it('states a balance below zero without alarm', async () => {
    getTimeline.mockResolvedValue(view(TIMELINE_FIXTURE_OPENING_NEGATIVE));
    const { container } = await show();
    expect(plain(screen.getByTestId('timeline-today'))).toContain('-₱2,000.00');
    expect(container.textContent).not.toMatch(/warning|overspen|!/i);
  });
});

describe('the view in the URL', () => {
  it('asks the server for the horizon and filters it names', async () => {
    const { container } = await show({
      horizon: '60',
      account: WALLET,
      category: FOOD,
      direction: 'out',
    });
    expect(getTimeline).toHaveBeenCalledWith(60, {
      accountIds: [WALLET],
      categoryIds: [FOOD],
      directions: ['out'],
    });
    expect(container.textContent).toContain('over the next 60 days');
  });

  it('a hand-edited one is the default view, not an error', async () => {
    await show({ horizon: '999', account: 'x', direction: ['in', 'out'] });
    expect(getTimeline).toHaveBeenCalledWith(30, {});
  });

  // A saved link outlives what it names: an archived or left-out account, a
  // deleted category. Filtering by it would match nothing, with no option
  // selected to say why.
  it.each([
    ['account', '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f'],
    ['account', LOCKED],
    ['category', '9f8e7d6c-5b4a-4c3d-8e2f-1a0b9c8d7e6f'],
  ])(
    'ignores an %s it cannot offer (%s), keeping the rest',
    async (key, id) => {
      await show({ horizon: '7', direction: 'in', [key]: id });
      expect(getTimeline).toHaveBeenCalledWith(7, { directions: ['in'] });
      expect(
        screen.getAllByRole('button', { name: /^Remove filter/ }),
      ).toHaveLength(1);
    },
  );

  it('offers only the accounts the forecast counts', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: 'Filters' }));
    expect(
      within(screen.getByLabelText('Account'))
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All accounts', 'Wallet']);
  });
});

describe('a filtered projection', () => {
  const filtered = (over: Partial<TimelineInput> = {}) =>
    view({
      ...TIMELINE_FIXTURE_SPEC_S10,
      filters: { directions: ['out'] },
      ...over,
    });

  it('is labelled, above the list and on every balance in it', async () => {
    getTimeline.mockResolvedValue(filtered());
    await show({ direction: 'out' });
    expect(screen.getByRole('note').textContent).toMatch(
      /Filtered view.*isn’t your full forecast.*starts from the total of all the accounts you count/,
    );
    const balances = [
      ...screen.getAllByTestId('event-balance'),
      ...screen.getAllByTestId('day-balance'),
    ];
    expect(balances).toHaveLength(6);
    for (const balance of balances) {
      expect(balance.textContent).toMatch(/^Filtered /);
    }
    // Today's is real: a filter never changes what is there now.
    expect(plain(screen.getByTestId('timeline-today'))).toContain(
      'Balance now ₱42,000.00',
    );
  });

  it('an unfiltered one is not, at any horizon', async () => {
    const { container } = await show({ horizon: '90' });
    expect(container.textContent).not.toMatch(/filtered/i);
  });

  it('with no match says so, and offers the way back at this horizon', async () => {
    getTimeline.mockResolvedValue(filtered({ events: [] }));
    await show({ horizon: '60', direction: 'out' });
    expect(screen.getByRole('heading', { name: 'No matches' })).toBeTruthy();
    expect(
      screen.queryByRole('heading', { name: 'Nothing coming up' }),
    ).toBeNull();
    expect(
      screen.getByRole('link', { name: 'clear them all' }).getAttribute('href'),
    ).toBe('/timeline?horizon=60');
  });

  it('with no match in a cut list does not claim there is none', async () => {
    const empty = filtered({ events: [] });
    getTimeline.mockResolvedValue({
      ...empty,
      result: { ...empty.result, truncated: true },
    });
    const { container } = await show({ direction: 'out' });
    expect(container.textContent).toMatch(/too much coming up to check/);
  });
});

describe('the verdict and the chart', () => {
  const chart = () => screen.getByRole('img').getAttribute('aria-label') ?? '';

  it('a shortfall is said above the controls, and drawn', async () => {
    getTimeline.mockResolvedValue(view(TIMELINE_FIXTURE_SHORTFALL));
    await show();
    const verdict = screen.getByRole('region', { name: /go below zero on/ });
    const filters = screen.getByRole('button', { name: 'Filters' });
    expect(
      verdict.compareDocumentPosition(filters) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(chart()).toMatch(/^Projected balance: .*first goes below zero on/);
    expect(getTimeline).toHaveBeenCalledTimes(1);
  });

  it('a filter changes the chart, never the verdict', async () => {
    // Money out only would fall below zero; the whole forecast does not.
    getTimeline.mockImplementation((_: number, filters: object) =>
      Promise.resolve(
        view({
          ...TIMELINE_FIXTURE_SPEC_S10,
          openingBalanceMinor: 1_000_000,
          ...(Object.keys(filters).length > 0
            ? { filters: { directions: ['out'] } }
            : {}),
        }),
      ),
    );
    const { container } = await show({ horizon: '60', direction: 'out' });
    expect(getTimeline).toHaveBeenCalledWith(60, {});
    expect(plain(container)).toContain('Good news');
    expect(plain(container)).toContain('In the next 60 days, the lowest');
    expect(plain(container)).toContain('This is about your full forecast');
    expect(chart()).toMatch(/^Filtered balance: .*first goes below zero on/);
  });

  it('the recurring payment it names leads to its rule', async () => {
    const [rent] = TIMELINE_FIXTURE_SHORTFALL.events;
    if (!rent) throw new Error('fixture');
    getTimeline.mockResolvedValue(
      view({
        ...TIMELINE_FIXTURE_SHORTFALL,
        events: [
          {
            ...rent,
            sourceKind: 'recurring',
            sourceId: `rule-1:${rent.date}`,
            recurringTransactionId: 'rule-1',
          },
        ],
      }),
    );
    await show({ horizon: '60' });
    const verdict = screen.getByRole('region', { name: /below zero/ });
    expect(
      within(verdict).getByRole('link', { name: 'Rent' }).getAttribute('href'),
    ).toBe('/settings/recurring#recurring-rule-1');
  });

  it('neither appears with nothing coming up', async () => {
    getTimeline.mockResolvedValue(view(TIMELINE_FIXTURE_EMPTY));
    const { container } = await show();
    expect(screen.queryByRole('img')).toBeNull();
    expect(container.textContent).not.toContain('Good news');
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
      expect(screen.queryByRole('button', { name: 'Filters' })).toBeNull();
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
    await expect(page()).rejects.toThrow('read failed');
  });

  it.each(['profile', 'timeline'])(
    'signs out when there is no %s',
    async (missing) => {
      (missing === 'profile' ? getProfile : getTimeline).mockResolvedValue(
        null,
      );
      await expect(page()).rejects.toThrow('redirect /auth/signout');
    },
  );

  it('has a loading state', () => {
    render(<TimelineLoading />);
    expect(screen.getByRole('status').textContent).toContain('Loading');
  });
});

describe('recording a payment (M8-F06)', () => {
  const due = (
    label: string,
    on: string,
    rest: Partial<RecordableOccurrence> = {},
  ): RecordableOccurrence => ({
    ruleId: `rule-${label}`,
    occurrenceOn: toCalendarDate(on),
    label,
    type: 'expense',
    accountId: WALLET,
    amountMinor: 1_500_000,
    currency: 'PHP',
    categoryName: null,
    description: label,
    ...rest,
  });

  it('is offered on a recurring event, and only there', async () => {
    const user = userEvent.setup();
    const [salary, rent] = TIMELINE_FIXTURE_SPEC_S10.events;
    if (!salary || !rent) throw new Error('fixture');
    const sourceId = `rule-Rent:${rent.date}`;
    const occurrence = due('Rent', rent.date);
    getTimeline.mockResolvedValue(
      view(
        {
          ...TIMELINE_FIXTURE_SPEC_S10,
          events: [
            salary,
            {
              ...rent,
              sourceKind: 'recurring',
              sourceId,
              recurringTransactionId: 'rule-Rent',
            },
          ],
        },
        { recordable: { [sourceId]: occurrence } },
      ),
    );
    await show();
    const button = screen.getByRole('button', { name: /^Record/ });
    expect(button.getAttribute('aria-label')).toBe(
      'Record payment: Rent, Sat, Sep 12, 2026',
    );
    await user.click(button);
    expect(record).toHaveBeenCalledExactlyOnceWith(occurrence);
  });

  it('lists what was due with nothing recorded, apart from every balance', async () => {
    const user = userEvent.setup();
    const pay = due('Pay', '2026-09-01', { type: 'income', currency: 'USD' });
    getUnrecorded.mockResolvedValue([due('Gym', '2026-09-05'), pay]);
    await show();
    const section = screen.getByRole('region', { name: 'Not recorded yet' });
    expect(within(section).getAllByTestId('unrecorded').map(plain)).toEqual([
      'Gym−₱15,000.00, due Sat, Sep 5, 2026Record payment',
      'Pay+$15,000.00, due Tue, Sep 1, 2026Record income',
    ]);
    expect(
      within(section).getByRole('link', { name: 'Gym' }).getAttribute('href'),
    ).toBe('/settings/recurring#recurring-rule-Gym');
    // The forecast is the one it was without them.
    expect(plain(screen.getByTestId('timeline-today'))).toContain('₱42,000.00');
    expect(events()).toHaveLength(5);
    await user.click(
      within(section).getByRole('button', { name: /^Record income: Pay/ }),
    );
    expect(record).toHaveBeenCalledExactlyOnceWith(pay);
  });

  it('folds all but three of them', async () => {
    getUnrecorded.mockResolvedValue(
      [1, 2, 3, 4, 5].map((n) => due(`Bill ${String(n)}`, '2026-09-01')),
    );
    await show();
    const folded = screen.getByText('Show 2 more').closest('details');
    if (!folded) throw new Error('not folded');
    expect(within(folded).getAllByTestId('unrecorded')).toHaveLength(2);
    expect(screen.getAllByTestId('unrecorded')).toHaveLength(5);
  });

  it('lists them whatever the filters are', async () => {
    getUnrecorded.mockResolvedValue([due('Gym', '2026-09-05')]);
    await show({ direction: 'in', horizon: '7' });
    expect(screen.getAllByTestId('unrecorded')).toHaveLength(1);
  });

  it('warns that one added by hand would count twice', async () => {
    getUnrecorded.mockResolvedValue([due('Gym', '2026-09-05')]);
    await show();
    expect(
      screen.getByRole('region', { name: 'Not recorded yet' }).textContent,
    ).toMatch(/already added it as a transaction, leave it/);
  });

  it('says so when they cannot be read, and keeps the forecast', async () => {
    getUnrecorded.mockResolvedValue(null);
    const { container } = await show();
    expect(container.textContent).toContain('We couldn’t check for bills');
    expect(events()).toHaveLength(5);
    // It also shows beside "Figures unavailable": it vouches for nothing.
    expect(container.textContent).not.toContain('forecast is');
  });

  it('says nothing when there are none', async () => {
    await show();
    expect(screen.queryByText('Not recorded yet')).toBeNull();
  });

  it('still lists them when the forecast cannot be worked out', async () => {
    getTimeline.mockRejectedValue(new MixedCurrencyError('PHP', 'USD', 'x'));
    getUnrecorded.mockResolvedValue([due('Gym', '2026-09-05')]);
    await show();
    expect(screen.getByText('Figures unavailable')).toBeTruthy();
    expect(screen.getAllByTestId('unrecorded')).toHaveLength(1);
  });
});
