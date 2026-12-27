// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { ContributeSheet } from '@/components/goals/contribute-sheet';
import {
  ContributionScope,
  PendingProgress,
} from '@/components/goals/contribution-scope';
import {
  CONTRIBUTION_UNCONFIRMED,
  type ContributionFormValues,
  type ContributionSaveResult,
} from '@/components/goals/goal-values';
import { GOAL_MESSAGES } from '@/lib/validation/goals';

/**
 * M6-F03: the quick-contribute sheet. An amount, a date starting at today,
 * and optionally the accounts the money moved between — the copy says which.
 * The save is optimistic: the sheet closes, the card lists the amount as
 * saving and dims its server-computed figures (never adds it in), and a
 * failure brings the sheet back with the input. Reaching the target is
 * celebrated.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const clock = vi.hoisted(() => ({ today: '2026-12-14' }));
vi.mock('@/lib/utils/today', () => ({ todayIn: () => clock.today }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  clock.today = '2026-12-14';
});

const WALLET = '00000000-0000-4000-8000-0000000000c1';
const SAVINGS = '00000000-0000-4000-8000-0000000000c2';
const GOAL = '00000000-0000-4000-8000-0000000000a1';
const ACCOUNTS = [
  { id: WALLET, name: 'Wallet' },
  { id: SAVINGS, name: 'Savings' },
];

type Contribute = (
  values: ContributionFormValues,
) => Promise<ContributionSaveResult>;

function renderSheet(
  contribute: Contribute = () =>
    Promise.resolve({ ok: true, goalStatus: 'active' }),
  goalAccountId: string | null = null,
) {
  const action = vi.fn<Contribute>(contribute);
  render(
    <ContributionScope>
      <PendingProgress currency="PHP">
        <span data-testid="figures">₱42,000.00 / ₱120,000.00</span>
      </PendingProgress>
      <ContributeSheet
        goalId={GOAL}
        goalName="Japan Trip"
        currency="PHP"
        timeZone="Asia/Manila"
        accounts={ACCOUNTS}
        goalAccountId={goalAccountId}
        contributeAction={action}
      />
    </ContributionScope>,
  );
  return { action };
}

const field = (label: string | RegExp) =>
  screen.getByLabelText<HTMLInputElement>(label);
const select = (label: string | RegExp) =>
  screen.getByLabelText<HTMLSelectElement>(label);

async function open(user: ReturnType<typeof userEvent.setup>) {
  await user.click(
    screen.getByRole('button', { name: 'Add money to Japan Trip' }),
  );
}

describe('the contribution sheet', () => {
  it('starts at the day it is opened, not the day the page loaded', async () => {
    const user = userEvent.setup();
    renderSheet();
    clock.today = '2026-12-15';
    await open(user);
    expect(field('Date').value).toBe('2026-12-15');
  });

  it('keeps a date typed before midnight when it is reopened after', async () => {
    const user = userEvent.setup();
    renderSheet();
    await open(user);
    fireEvent.change(field('Date'), { target: { value: '2026-12-01' } });
    await user.keyboard('{Escape}');
    clock.today = '2026-12-15';
    await open(user);
    expect(field('Date').value).toBe('2026-12-01');
  });

  it('starts at today, logging only, and says so', async () => {
    const user = userEvent.setup();
    renderSheet();
    await open(user);
    screen.getByRole('dialog', { name: 'Add to Japan Trip' });
    expect(field('Amount').value).toBe('');
    expect(field('Date').value).toBe('2026-12-14');
    expect(select('Moved from an account?').value).toBe('');
    expect(
      screen.getByText(/Logging only: no account balance changes/),
    ).toBeTruthy();
    expect(screen.queryByLabelText('Into')).toBeNull();
  });

  it('asks where the money went once it came from an account, prefilling the goal’s own', async () => {
    const user = userEvent.setup();
    renderSheet(undefined, SAVINGS);
    await open(user);
    await user.selectOptions(select('Moved from an account?'), WALLET);
    expect(screen.getByText(/We’ll record the transfer too/)).toBeTruthy();
    expect(select('Into').value).toBe(SAVINGS);
    // The source is not offered as the destination.
    expect([...select('Into').options].map((o) => o.textContent)).toEqual([
      'Pick where it went',
      'Savings',
    ]);
  });

  it('refuses a source without a destination before sending', async () => {
    const user = userEvent.setup();
    const { action } = renderSheet();
    await open(user);
    await user.type(field('Amount'), '5,000');
    await user.selectOptions(select('Moved from an account?'), WALLET);
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    expect(screen.getByText(GOAL_MESSAGES.toAccountRequired)).toBeTruthy();
    expect(document.activeElement).toBe(select('Into'));
    expect(action).not.toHaveBeenCalled();
  });

  it('closes at once, shows the amount as saving and dims the figures, then refreshes', async () => {
    const user = userEvent.setup();
    let finish: (r: ContributionSaveResult) => void = () => undefined;
    const { action } = renderSheet(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await open(user);
    await user.type(field('Amount'), '5,000');
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(screen.getByTestId('goal-pending').textContent).toBe(
      '+₱5,000.00 · saving…',
    );
    expect(screen.getByTestId('goal-progress').getAttribute('aria-busy')).toBe(
      'true',
    );
    // The figures are the server's: unchanged, never optimistically summed.
    expect(screen.getByTestId('figures').textContent).toBe(
      '₱42,000.00 / ₱120,000.00',
    );
    expect(action).toHaveBeenCalledWith({
      amount: '5,000',
      occurredOn: '2026-12-14',
      note: '',
      fromAccountId: '',
      toAccountId: '',
    });
    await act(async () => {
      finish({ ok: true, goalStatus: 'active' });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.queryByTestId('goal-pending')).toBeNull();
    });
    expect(refresh).toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith('Added to Japan Trip.');
  });

  it('celebrates the contribution that reaches the target', async () => {
    const user = userEvent.setup();
    renderSheet(() => Promise.resolve({ ok: true, goalStatus: 'achieved' }));
    await open(user);
    await user.type(field('Amount'), '78,000');
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        '🎉 You did it! Japan Trip is fully funded.',
        expect.objectContaining({ description: expect.any(String) as string }),
      );
    });
  });

  it('rolls back on failure: the sheet reopens with the input and the server’s error', async () => {
    const user = userEvent.setup();
    renderSheet(() =>
      Promise.resolve({
        ok: false,
        fields: { toAccountId: [GOAL_MESSAGES.accountCurrency('PHP')] },
      }),
    );
    await open(user);
    await user.type(field('Amount'), '5,000');
    await user.selectOptions(select('Moved from an account?'), WALLET);
    await user.selectOptions(select('Into'), SAVINGS);
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    expect(
      await screen.findByText(GOAL_MESSAGES.accountCurrency('PHP')),
    ).toBeTruthy();
    expect(field('Amount').value).toBe('5,000');
    expect(select('Moved from an account?').value).toBe(WALLET);
    expect(select('Into').value).toBe(SAVINGS);
    // The optimistic line leaves when the transition ends, a tick after the
    // sheet reopens.
    await waitFor(() => {
      expect(screen.queryByTestId('goal-pending')).toBeNull();
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it('warns against adding it twice when the response is lost', async () => {
    const user = userEvent.setup();
    renderSheet(() => Promise.reject(new Error('network')));
    await open(user);
    await user.type(field('Amount'), '5,000');
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    expect(
      await screen.findByText(/Check the goal before adding it again/),
    ).toBeTruthy();
    expect(field('Amount').value).toBe('5,000');
  });

  it('logs only, by default, to a goal that has its own account', async () => {
    const user = userEvent.setup();
    const { action } = renderSheet(undefined, SAVINGS);
    await open(user);
    await user.type(field('Amount'), '77');
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    expect(screen.queryByText(GOAL_MESSAGES.fromAccountRequired)).toBeNull();
    expect(action).toHaveBeenCalledOnce();
  });

  it('starts blank when opened again mid-save, so nothing is sent twice', async () => {
    const user = userEvent.setup();
    const { action } = renderSheet(() => new Promise(() => undefined));
    await open(user);
    await user.type(field('Amount'), '5,000');
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    await open(user);
    expect(field('Amount').value).toBe('');
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    expect(action).toHaveBeenCalledOnce();
  });

  it.each([
    [
      'Your session ended.',
      "Your earlier contribution to Japan Trip didn't go through. Your session ended.",
    ],
    [
      CONTRIBUTION_UNCONFIRMED,
      "We couldn't confirm that your earlier contribution to Japan Trip saved. Check the goal before adding it again, so it isn't counted twice.",
    ],
  ])('keeps a newer contribution being typed: %s', async (message, said) => {
    const user = userEvent.setup();
    let settle: (r: ContributionSaveResult) => void = () => undefined;
    renderSheet(
      () =>
        new Promise((resolve) => {
          settle = resolve;
        }),
    );
    await open(user);
    await user.type(field('Amount'), '5,000');
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    await open(user);
    await user.type(field('Amount'), '42');
    await act(async () => {
      settle({ ok: false, message });
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(said);
    });
    expect(field('Amount').value).toBe('42');
  });

  it('checks the amount with the action’s schema', async () => {
    const user = userEvent.setup();
    const { action } = renderSheet();
    await open(user);
    await user.type(field('Amount'), '0');
    await user.click(screen.getByRole('button', { name: 'Add money' }));
    expect(field('Amount').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field('Amount'));
    expect(action).not.toHaveBeenCalled();
  });
});
