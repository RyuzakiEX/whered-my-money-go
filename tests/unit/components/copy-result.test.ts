import { describe, expect, it } from 'vitest';

import { copiedMessage } from '@/components/budgets/copy-result';

/** M5-F01: what "Copy last month's budgets" reports, from M5-B06's counts. */
describe('copiedMessage', () => {
  it('says how many were copied, and from which month', () => {
    expect(copiedMessage({ copied: 3, skipped: 0 }, 'November')).toBe(
      'Copied 3 budgets from November.',
    );
    expect(copiedMessage({ copied: 1, skipped: 0 }, 'November')).toBe(
      'Copied 1 budget from November.',
    );
  });

  it('names what was skipped, so a second press is not a mystery', () => {
    expect(copiedMessage({ copied: 2, skipped: 1 }, 'November')).toBe(
      'Copied 2 budgets from November. Skipped 1 already set here or no longer budgetable.',
    );
    expect(copiedMessage({ copied: 0, skipped: 4 }, 'November')).toMatch(
      /^Nothing new to copy/,
    );
  });

  it('says so when the month had nothing to copy', () => {
    expect(copiedMessage({ copied: 0, skipped: 0 }, 'November')).toBe(
      'November had no budgets to copy.',
    );
  });
});
