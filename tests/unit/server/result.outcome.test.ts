import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

const { outcomeUnknown } = await import('@/lib/server/result');

describe('outcomeUnknown', () => {
  it.each(['23505', '42501', '57014', 'P0001', 'PGRST116', 'PGRST301'])(
    'a refusal with code %s settles it: nothing was saved',
    (code) => {
      expect(outcomeUnknown({ code }, 400)).toBe(false);
    },
  );

  it.each(['', null, 'EPIPE1', 'PGRST001', '08006', '40003', '57P01'])(
    'code %s leaves the write possibly saved',
    (code) => {
      expect(outcomeUnknown({ code }, 503)).toBe(true);
    },
  );

  it('no HTTP answer at all is unknown, whatever the code', () => {
    expect(outcomeUnknown({ code: '23505' }, 0)).toBe(true);
  });
});
