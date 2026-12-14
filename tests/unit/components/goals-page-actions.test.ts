import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * M6-F02: the goals page's adapters. They pick the form's four fields by name
 * (never spreading client input), bind the id the page gives them, and turn
 * each action envelope into what the goal UI shows.
 */

const actions = vi.hoisted(() => ({
  createGoal: vi.fn(),
  updateGoal: vi.fn(),
  deleteGoal: vi.fn(),
}));
vi.mock('@/lib/server/actions/goals', () => actions);

const { create, remove, update } = await import('@/app/(app)/goals/actions');

beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset();
});

const values = {
  name: 'Japan Trip',
  targetAmount: '120,000',
  targetDate: '2027-05-31',
  displayOrder: '2',
};

describe('goals page adapters', () => {
  it('sends only the named fields, with the page’s id', async () => {
    actions.createGoal.mockResolvedValue({ ok: true, data: { id: 'g-1' } });
    actions.updateGoal.mockResolvedValue({ ok: true, data: { id: 'g-1' } });
    const sneaky = { ...values, userId: 'someone-else', status: 'achieved' };
    expect(await create(sneaky)).toEqual({ ok: true });
    expect(actions.createGoal).toHaveBeenCalledWith({
      name: 'Japan Trip',
      targetAmount: '120,000',
      targetDate: '2027-05-31',
      displayOrder: 2,
    });
    expect(await update('g-1', sneaky)).toEqual({ ok: true });
    expect(actions.updateGoal).toHaveBeenCalledWith({
      id: 'g-1',
      name: 'Japan Trip',
      targetAmount: '120,000',
      targetDate: '2027-05-31',
      displayOrder: 2,
    });
  });

  it('leaves a blank priority unset on create, and the top (0) on edit', async () => {
    actions.createGoal.mockResolvedValue({ ok: true, data: { id: 'g-1' } });
    actions.updateGoal.mockResolvedValue({ ok: true, data: { id: 'g-1' } });
    await create({ ...values, displayOrder: '' });
    expect(actions.createGoal.mock.calls[0]?.[0]).toMatchObject({
      displayOrder: undefined,
    });
    await update('g-1', { ...values, displayOrder: ' ' });
    expect(actions.updateGoal.mock.calls[0]?.[0]).toMatchObject({
      displayOrder: 0,
    });
  });

  it('turns a non-string field into blank rather than throwing', async () => {
    actions.createGoal.mockResolvedValue({ ok: true, data: { id: 'g-1' } });
    await create({
      ...values,
      displayOrder: 7 as unknown as string,
      name: { evil: true } as unknown as string,
    });
    expect(actions.createGoal).toHaveBeenCalledWith({
      name: '',
      targetAmount: '120,000',
      targetDate: '2027-05-31',
      displayOrder: undefined,
    });
  });

  it('keeps validation errors keyed by field', async () => {
    const fields = { name: ['You already have a goal with this name…'] };
    actions.createGoal.mockResolvedValue({
      ok: false,
      error: { kind: 'validation', fields },
    });
    expect(await create(values)).toEqual({ ok: false, fields });
  });

  it('turns every other refusal into one message', async () => {
    const cases: [object, RegExp][] = [
      [{ kind: 'not_found', entity: 'goal' }, /find that goal/],
      [{ kind: 'unauthenticated' }, /session ended/],
      [{ kind: 'unexpected', correlationId: 'abc' }, /code abc/],
      [{ kind: 'rate_limited' }, /Refresh and try again/],
    ];
    for (const [error, pattern] of cases) {
      actions.updateGoal.mockResolvedValue({ ok: false, error });
      const result = await update('g-1', values);
      expect(result.ok).toBe(false);
      expect(result.ok ? '' : result.message).toMatch(pattern);
    }
  });

  it('deletes by the bound id only', async () => {
    actions.deleteGoal.mockResolvedValue({ ok: true, data: { id: 'g-1' } });
    expect(await remove('g-1')).toEqual({ ok: true });
    expect(actions.deleteGoal).toHaveBeenCalledWith({ id: 'g-1' });
    actions.deleteGoal.mockResolvedValue({
      ok: false,
      error: { kind: 'not_found', entity: 'goal' },
    });
    expect(await remove('g-2')).toEqual({
      ok: false,
      message: expect.stringMatching(/find that goal/) as string,
    });
  });
});
