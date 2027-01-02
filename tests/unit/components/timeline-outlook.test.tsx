// @vitest-environment jsdom
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';

import { TimelineOutlook } from '@/components/timeline/timeline-outlook';
import { buildMoneyTimeline, type TimelineInput } from '@/lib/core/timeline';

import {
  event,
  input,
  TIMELINE_FIXTURE_ALL_INCOME,
  TIMELINE_FIXTURE_EMPTY,
  TIMELINE_FIXTURE_EXACT_ZERO,
  TIMELINE_FIXTURE_MULTI_CROSSING,
  TIMELINE_FIXTURE_OPENING_NEGATIVE,
  TIMELINE_FIXTURE_SHORTFALL,
  TIMELINE_FIXTURE_SPEC_S10,
  TODAY,
} from '../core/timeline/fixtures';

/** M8-F03: the verdict above the timeline, in words. */

afterEach(cleanup);

const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, ' ');

function show(i: TimelineInput, filtered = false) {
  const { container } = render(
    <TimelineOutlook
      forecast={buildMoneyTimeline(i)}
      filtered={filtered}
      horizonDays={30}
    />,
  );
  return plain(container.textContent);
}
const link = () => screen.getByRole('link');

describe('a shortfall', () => {
  it('names the day, the amount and the payment to look at', () => {
    const text = show(TIMELINE_FIXTURE_SHORTFALL);
    expect(
      screen.getByRole('region', {
        name: 'Your balance is set to go below zero on Sat, Sep 12, 2026',
      }),
    ).toBeTruthy();
    expect(text).toContain('It would be ₱5,000.00 short that day.');
    expect(text).toContain(
      'The biggest payment by then is Rent, ₱15,000.00 on Sat, Sep 12, 2026.',
    );
    expect(link().textContent).toBe('Rent');
    expect(link().getAttribute('href')).toBe(
      '/transactions?range=custom&from=2026-09-12&to=2026-09-12#transaction-txn-rent-2026-09-12',
    );
  });

  it('gives the lowest point its own day when it comes later', () => {
    const deeper: TimelineInput = {
      ...TIMELINE_FIXTURE_MULTI_CROSSING,
      openingBalanceMinor: 1_000_000,
      events: [
        ...TIMELINE_FIXTURE_MULTI_CROSSING.events,
        event('2026-09-22', 'School', 'out', 100_000),
      ],
    };
    // ₱10,000 − 15,000 + 35,000 − 40,000 − 1,000 = −₱11,000, on the 22nd.
    const text = show(deeper);
    expect(text).toContain('below zero on Sat, Sep 12, 2026');
    expect(text).toContain(
      'At the lowest point, Tue, Sep 22, 2026, it would be ₱11,000.00 short.',
    );
    // Tuition is bigger and due by then, so the sentence names its own day.
    expect(text).toContain(
      'The biggest payment up to Sat, Sep 12, 2026 is Rent',
    );
  });

  it('a balance of exactly zero is not below zero yet', () => {
    const text = show({
      ...TIMELINE_FIXTURE_EXACT_ZERO,
      openingBalanceMinor: 0,
    });
    expect(text).toContain('set to go below zero on Sat, Sep 12, 2026');
    expect(text).toContain('It would be ₱15,000.00 short that day.');
    expect(text).not.toContain('today');
    expect(text).not.toContain('short now');
  });

  it('a recurring payment leads to its rule', () => {
    show({
      ...TIMELINE_FIXTURE_SHORTFALL,
      events: [
        event('2026-09-12', 'Rent', 'out', 1_500_000, {
          sourceId: 'rule-1:2026-09-12',
          sourceKind: 'recurring',
          recurringTransactionId: 'rule-1',
        }),
      ],
    });
    expect(link().getAttribute('href')).toBe(
      '/settings/recurring#recurring-rule-1',
    );
  });

  it('already below zero: says so, and what is coming', () => {
    const text = show(TIMELINE_FIXTURE_OPENING_NEGATIVE);
    expect(
      screen.getByRole('region', { name: 'Your balance is below zero today' }),
    ).toBeTruthy();
    expect(text).toContain('It’s ₱2,000.00 short now.');
    expect(text).toContain('The biggest payment in the next 30 days is Rent');
  });

  it('already below zero and getting lower: both figures', () => {
    const text = show(
      input([event('2026-09-12', 'Rent', 'out', 1_500_000)], {
        openingBalanceMinor: -200_000,
      }),
    );
    expect(text).toContain('It’s ₱2,000.00 short now.');
    expect(text).toContain(
      'At the lowest point, Sat, Sep 12, 2026, it would be ₱17,000.00 short.',
    );
  });

  it('already below zero with nothing going out: check the accounts', () => {
    const text = show(
      input(TIMELINE_FIXTURE_ALL_INCOME.events, {
        openingBalanceMinor: -200_000,
      }),
    );
    expect(text).toContain('No payments are due in the next 30 days.');
    expect(link().getAttribute('href')).toBe('/accounts');
  });

  it('already below zero with only income in a cut list', () => {
    const text = show({
      ...TIMELINE_FIXTURE_ALL_INCOME,
      openingBalanceMinor: -200_000,
      maxEvents: 1,
    });
    expect(text).toMatch(/No payments are due up to \w{3}, \w{3} \d+, 2026\./);
  });

  it('a cut list with no day left claims nothing about the days ahead', () => {
    const forecast = buildMoneyTimeline(
      input([], { openingBalanceMinor: -200_000 }),
    );
    const { container } = render(
      <TimelineOutlook
        forecast={{ ...forecast, truncated: true }}
        filtered={false}
        horizonDays={30}
      />,
    );
    const text = plain(container.textContent);
    expect(text).toContain('There’s too much coming up to check all of it.');
    expect(text).not.toMatch(/30 days|No payments|are counted/);
    expect(link().getAttribute('href')).toBe('/accounts');
  });

  it('short today by a bill due today is not "already" short', () => {
    const text = show(
      input(
        [
          event(TODAY, 'Netflix', 'out', 54_900, {
            sourceId: `rule-n:${TODAY}`,
            sourceKind: 'recurring',
          }),
        ],
        { openingBalanceMinor: 10_000 },
      ),
    );
    expect(text).toContain('Your balance is set to go below zero today');
    expect(text).toContain('It would be ₱449.00 short that day.');
  });

  it('is said once, without alarm or blame', () => {
    for (const i of [
      TIMELINE_FIXTURE_SHORTFALL,
      TIMELINE_FIXTURE_OPENING_NEGATIVE,
    ]) {
      const text = show(i);
      expect(text).not.toMatch(/warning|overspen|!|should|danger/i);
      expect(screen.queryByRole('alert')).toBeNull();
      cleanup();
    }
  });
});

describe('no shortfall', () => {
  it('is one quiet line, with the lowest point', () => {
    const text = show(TIMELINE_FIXTURE_SPEC_S10);
    expect(text).toBe(
      'Good news: future-you still has money. In the next 30 days, the lowest your balance gets is ₱42,000.00, today.',
    );
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('at exactly zero does not claim there is money left', () => {
    const text = show(TIMELINE_FIXTURE_EXACT_ZERO);
    expect(text).toBe(
      'Everything in the next 30 days is covered, with nothing to spare on Sat, Sep 12, 2026.',
    );
  });

  it('a cut list vouches only for the days it shows', () => {
    const text = show({ ...TIMELINE_FIXTURE_SPEC_S10, maxEvents: 2 });
    expect(text).toContain(
      'Up to Sat, Sep 12, 2026, the lowest your balance gets is',
    );
    cleanup();
    expect(
      show(
        input(
          [
            event('2026-09-12', 'Rent', 'out', 1_500_000),
            event('2026-09-15', 'Food', 'out', 1),
          ],
          { openingBalanceMinor: 1_500_000, maxEvents: 1 },
        ),
      ),
    ).toMatch(/^Everything up to Sat, Sep 12, 2026 is covered/);
  });

  it('says nothing with nothing coming up', () => {
    expect(show(TIMELINE_FIXTURE_EMPTY)).toBe('');
  });
});

describe('beside a filtered list', () => {
  it('says it is about everything, whichever the verdict', () => {
    for (const i of [TIMELINE_FIXTURE_SHORTFALL, TIMELINE_FIXTURE_SPEC_S10]) {
      expect(show(i, true)).toContain(
        'This is about your full forecast, not only what the filter shows.',
      );
      cleanup();
      expect(show(i)).not.toContain('full forecast');
      cleanup();
    }
  });
});

it('a shortfall in a cut list says the lowest point may be later', () => {
  const text = show({
    ...TIMELINE_FIXTURE_MULTI_CROSSING,
    maxEvents: 1,
  });
  expect(text).toContain('Only the days up to Sat, Sep 12, 2026 are counted.');
  cleanup();
  const overdrawn = show({
    ...TIMELINE_FIXTURE_MULTI_CROSSING,
    openingBalanceMinor: -200_000,
    maxEvents: 1,
  });
  expect(overdrawn).toContain(
    'The biggest payment up to Sat, Sep 12, 2026 is Rent',
  );
  expect(within(document.body).getAllByRole('link')).toHaveLength(1);
});
