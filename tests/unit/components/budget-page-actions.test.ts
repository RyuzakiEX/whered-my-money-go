import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * M5-F01/F02: the budget page's adapters. They pick the form's two fields by
 * name (never spreading client input), and turn each action envelope into
 * what the budget UI shows: field errors keyed by field, anything else one
 * message.
 */

const actions = vi.hoisted(() => ({
  createBudget: vi.fn(),
  updateBudget: vi.fn(),
  deleteBudget: vi.fn(),
  copyBudgetsFromPeriod: vi.fn(),
}));
vi.mock('@/lib/server/actions/budgets', () => actions);

const { copyBudgets, create, remove, update } =
  await import('@/app/(app)/budget/actions');

beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset();
});

const values = { categoryId: 'c-1', amount: '1,000' };

describe('budget page adapters', () => {
  it('sends only the named fields, with the page’s month or id', async () => {
    actions.createBudget.mockResolvedValue({ ok: true, data: {} });
    actions.updateBudget.mockResolvedValue({ ok: true, data: {} });
    const sneaky = { ...values, userId: 'someone-else', currency: 'USD' };
    expect(await create('2026-12-01', sneaky)).toEqual({ ok: true });
    expect(actions.createBudget).toHaveBeenCalledWith({
      categoryId: 'c-1',
      amount: '1,000',
      periodStart: '2026-12-01',
    });
    expect(await update('b-1', sneaky)).toEqual({ ok: true });
    expect(actions.updateBudget).toHaveBeenCalledWith({
      id: 'b-1',
      categoryId: 'c-1',
      amount: '1,000',
    });
  });

  it('keeps validation errors keyed by field', async () => {
    const fields = { categoryId: ['You already have a budget…'] };
    actions.createBudget.mockResolvedValue({
      ok: false,
      error: { kind: 'validation', fields },
    });
    expect(await create('2026-12-01', values)).toEqual({ ok: false, fields });
  });

  it('turns every other refusal into one message', async () => {
    const cases: [object, RegExp][] = [
      [{ kind: 'not_found', entity: 'budget' }, /find that budget/],
      [{ kind: 'not_found', entity: 'category' }, /find that category/],
      [
        { kind: 'conflict', reason: 'period_closed', message: 'Closed.' },
        /^Closed\.$/,
      ],
      [{ kind: 'unauthenticated' }, /session ended/],
      [{ kind: 'unexpected', correlationId: 'abc' }, /code abc/],
    ];
    for (const [error, message] of cases) {
      actions.updateBudget.mockResolvedValueOnce({ ok: false, error });
      const result = await update('b-1', values);
      expect(result.ok).toBe(false);
      expect(!result.ok && result.message).toMatch(message);
    }
  });

  it('reports delete and copy outcomes', async () => {
    actions.deleteBudget.mockResolvedValue({ ok: true, data: null });
    expect(await remove('b-1')).toEqual({ ok: true });
    expect(actions.deleteBudget).toHaveBeenCalledWith({ id: 'b-1' });

    actions.copyBudgetsFromPeriod.mockResolvedValue({
      ok: true,
      data: { copied: 2, skipped: 1 },
    });
    expect(await copyBudgets('2026-11-01', '2026-12-01')).toEqual({
      ok: true,
      copied: 2,
      skipped: 1,
    });
    actions.copyBudgetsFromPeriod.mockResolvedValue({
      ok: false,
      error: {
        kind: 'validation',
        fields: { toPeriodStart: ['That month is over.'] },
      },
    });
    expect(await copyBudgets('2026-10-01', '2026-11-01')).toEqual({
      ok: false,
      message: 'That month is over.',
    });
  });
});
