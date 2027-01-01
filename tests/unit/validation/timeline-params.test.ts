import { describe, expect, it } from 'vitest';

import {
  hasTimelineFilters,
  parseTimelineParams,
  timelineParamsToSearch,
  toTimelineFilters,
} from '@/lib/validation/timeline-params';

/** M8-F02: the timeline's URL. Each param falls back on its own. */

const WALLET = '1c7a4b5f-9a2d-4d3b-8e4f-6b8c9d0e1f2a';
const FOOD = '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c';

describe('parseTimelineParams', () => {
  it('is 30 days and no filter for a clean URL', () => {
    expect(parseTimelineParams({})).toEqual({ horizon: 30 });
  });

  it.each([7, 30, 60, 90])('reads a %i-day horizon', (horizon) => {
    expect(parseTimelineParams({ horizon: String(horizon) })).toEqual({
      horizon,
    });
  });

  it.each(['999', '0', '-7', '7.0', '07', ' 7', '', 'NaN', 'week'])(
    'falls back to 30 days for ?horizon=%s',
    (horizon) => {
      expect(parseTimelineParams({ horizon })).toEqual({ horizon: 30 });
    },
  );

  it('reads every filter', () => {
    expect(
      parseTimelineParams({
        horizon: '60',
        account: WALLET,
        category: FOOD,
        direction: 'out',
      }),
    ).toEqual({
      horizon: 60,
      account: WALLET,
      category: FOOD,
      direction: 'out',
    });
  });

  it('drops a bad param and keeps the good ones beside it', () => {
    expect(
      parseTimelineParams({
        horizon: '999',
        account: 'not-a-uuid',
        category: FOOD,
        direction: 'sideways',
        unknown: 'x',
      }),
    ).toEqual({ horizon: 30, category: FOOD });
  });

  it('drops a repeated param: it is ambiguous', () => {
    expect(
      parseTimelineParams({ horizon: ['7', '60'], direction: ['in', 'out'] }),
    ).toEqual({ horizon: 30 });
  });
});

describe('timelineParamsToSearch', () => {
  it('leaves the defaults out', () => {
    expect(timelineParamsToSearch({ horizon: 30 })).toBe('');
  });

  it('round-trips through the URL', () => {
    const params = {
      horizon: 90,
      account: WALLET,
      category: FOOD,
      direction: 'in',
    } as const;
    const search = timelineParamsToSearch(params);
    expect(search).toBe(
      `?horizon=90&account=${WALLET}&category=${FOOD}&direction=in`,
    );
    expect(
      parseTimelineParams(Object.fromEntries(new URLSearchParams(search))),
    ).toEqual(params);
  });
});

describe('the filters', () => {
  it('a horizon is not one: the forecast is still whole', () => {
    expect(hasTimelineFilters({ horizon: 7 })).toBe(false);
    expect(toTimelineFilters({ horizon: 7 })).toEqual({});
  });

  it.each([
    [{ account: WALLET }, { accountIds: [WALLET] }],
    [{ category: FOOD }, { categoryIds: [FOOD] }],
    [{ direction: 'out' }, { directions: ['out'] }],
  ] as const)('%o reaches lib/core as %o', (params, filters) => {
    expect(hasTimelineFilters({ horizon: 30, ...params })).toBe(true);
    expect(toTimelineFilters({ horizon: 30, ...params })).toEqual(filters);
  });
});
