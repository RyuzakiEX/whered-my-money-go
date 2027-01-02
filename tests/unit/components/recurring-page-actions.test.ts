import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * M8-F04: the recurring page's adapters. They pick the form's fields by name
 * (never spreading client input), bind the page's id, and turn each action
 * envelope into what the page shows.
 */

const actions = vi.hoisted(() => ({
  createRecurring: vi.fn(),
  updateRecurring: vi.fn(),
  pauseRecurring: vi.fn(),
  resumeRecurring: vi.fn(),
  deleteRecurring: vi.fn(),
}));
vi.mock('@/lib/server/actions/recurring', () => actions);

const { create, pause, remove, resume, update } =
  await import('@/app/(app)/settings/recurring/actions');

beforeEach(() => {
  for (const fn of Object.values(actions)) fn.mockReset();
});

const ok = { ok: true, data: { id: 'r-1' } };
const values = {
  type: 'expense' as const,
  amount: '15,000',
  accountId: 'a-1',
  currency: 'PHP',
  categoryId: '',
  description: ' ',
  frequency: 'monthly' as const,
  startOn: '2027-01-31',
  endOn: '',
};
const sent = { ...values, categoryId: null, description: null };

describe('recurring page adapters', () => {
  it('sends only the named fields, with the page’s id', async () => {
    actions.createRecurring.mockResolvedValue(ok);
    actions.updateRecurring.mockResolvedValue(ok);
    const sneaky = { ...values, userId: 'x', nextOn: '2030-01-01', id: 'r-9' };
    expect(await create(sneaky)).toEqual({ ok: true });
    expect(actions.createRecurring).toHaveBeenCalledWith(sent);
    expect(await update('r-1', sneaky)).toEqual({ ok: true });
    expect(actions.updateRecurring).toHaveBeenCalledWith({
      id: 'r-1',
      ...sent,
    });
  });

  it('passes every field through as it was given', async () => {
    actions.createRecurring.mockResolvedValue(ok);
    const other = {
      type: 'income' as const,
      amount: '1234.56',
      accountId: 'a-2',
      currency: 'USD',
      categoryId: 'c-2',
      description: 'Allowance',
      frequency: 'biweekly' as const,
      startOn: '2026-03-05',
      endOn: '2028-06-30',
    };
    await create(other);
    expect(actions.createRecurring).toHaveBeenCalledWith(other);
  });

  it('turns what is not text into blank rather than throwing', async () => {
    actions.createRecurring.mockResolvedValue(ok);
    await create({ ...values, amount: 5, startOn: null } as never);
    expect(actions.createRecurring).toHaveBeenCalledWith({
      ...sent,
      amount: '',
      startOn: '',
    });
    await create(null as never);
    expect(actions.createRecurring).toHaveBeenCalledTimes(2);
  });

  it('keeps validation errors keyed by field', async () => {
    const fields = { endOn: ['Too early.'] };
    actions.createRecurring.mockResolvedValue({
      ok: false,
      error: { kind: 'validation', fields },
    });
    expect(await create(values)).toEqual({ ok: false, fields });
  });

  it.each([
    [{ kind: 'conflict', reason: 'x', message: 'Too many.' }, /^Too many\.$/],
    [{ kind: 'not_found', entity: 'recurring' }, /that recurring transaction/],
    [{ kind: 'not_found', entity: 'account' }, /that account/],
    [{ kind: 'unauthenticated' }, /Log in/],
    [{ kind: 'unexpected', correlationId: 'c-7' }, /c-7/],
    [{ kind: 'unconfirmed' }, /couldn't confirm/],
  ])('turns %o into one message', async (error, words) => {
    actions.updateRecurring.mockResolvedValue({ ok: false, error });
    const result = await update('r-1', values);
    expect(result).toMatchObject({ ok: false });
    expect('message' in result && result.message).toMatch(words);
  });

  it('pauses, resumes and deletes by the bound id only', async () => {
    for (const [adapter, action] of [
      [pause, actions.pauseRecurring],
      [resume, actions.resumeRecurring],
      [remove, actions.deleteRecurring],
    ] as const) {
      action.mockResolvedValue(ok);
      expect(await adapter('r-1')).toEqual({ ok: true });
      expect(action).toHaveBeenCalledWith({ id: 'r-1' });
    }
  });
});
