import { describe, expect, it } from 'vitest';

import { todayIn } from '@/lib/utils/today';

/** "Today" is the user's calendar date, never the server's or UTC's. */
describe('todayIn', () => {
  // 17:30 UTC on 31 October is already 1 November in Manila (UTC+8).
  const instant = new Date('2026-10-31T17:30:00Z');

  it('is the calendar date in the given timezone', () => {
    expect(todayIn('Asia/Manila', instant)).toBe('2026-11-01');
    expect(todayIn('UTC', instant)).toBe('2026-10-31');
    expect(todayIn('America/Los_Angeles', instant)).toBe('2026-10-31');
  });

  it('pads single-digit months and days', () => {
    expect(todayIn('UTC', new Date('2026-03-05T12:00:00Z'))).toBe('2026-03-05');
  });
});
