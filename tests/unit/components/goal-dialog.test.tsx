// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DeleteGoalButton,
  contributionsPhrase,
} from '@/components/goals/delete-goal-button';
import { GoalDialog } from '@/components/goals/goal-dialog';
import type {
  GoalFormValues,
  GoalSaveResult,
} from '@/components/goals/goal-form';
import { GOAL_MESSAGES } from '@/lib/validation/goals';

/**
 * M6-F02: one dialog for create and edit. The monthly contribution the goal
 * needs updates live as the user types; a past date is accepted with a note;
 * the duplicate-name error lands on the name field; delete confirms by name
 * with the contribution count.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const TODAY = '2026-12-14';
const GOAL = '00000000-0000-4000-8000-0000000000a1';

type Save = (values: GoalFormValues) => Promise<GoalSaveResult>;

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');
const plan = () => plain(screen.getByTestId('goal-plan').textContent);
const field = (label: string | RegExp) =>
  screen.getByLabelText<HTMLInputElement>(label);

function renderCreate(save: Save = () => Promise.resolve({ ok: true })) {
  const saveAction = vi.fn<Save>(save);
  render(
    <GoalDialog
      mode="create"
      today={TODAY}
      currency="PHP"
      saveAction={saveAction}
    />,
  );
  return { saveAction };
}

function renderEdit(save: Save = () => Promise.resolve({ ok: true })) {
  const saveAction = vi.fn<Save>(save);
  render(
    <GoalDialog
      mode="edit"
      today={TODAY}
      currency="PHP"
      goalId={GOAL}
      goalName="Japan Trip"
      savedMinor={4_200_000}
      initial={{
        name: 'Japan Trip',
        targetAmount: '120000.00',
        targetDate: '2027-05-31',
        displayOrder: '0',
      }}
      saveAction={saveAction}
    />,
  );
  return { saveAction };
}

async function openCreate(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Add goal' }));
}

describe('creating a goal', () => {
  it('opens as a dialog with focus inside it', async () => {
    const user = userEvent.setup();
    renderCreate();
    await openCreate(user);
    const dialog = screen.getByRole('dialog', { name: 'Add a goal' });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('shows the required monthly contribution live, as the user types', async () => {
    const user = userEvent.setup();
    renderCreate();
    await openCreate(user);
    expect(plan()).toBe('');
    await user.type(field('Target amount'), '120,000');
    expect(plan()).toBe('No deadline: put in what you can, when you can.');
    await user.type(field(/Target date/), '2027-05-31');
    // Dec–May is six months: 120,000 / 6.
    expect(plan()).toBe('₱20,000.00 a month to reach it by Mon, May 31, 2027');
    await user.clear(field('Target amount'));
    await user.type(field('Target amount'), '60,000');
    expect(plan()).toBe('₱10,000.00 a month to reach it by Mon, May 31, 2027');
  });

  it('accepts a past date, explaining the goal will show as behind', async () => {
    const user = userEvent.setup();
    const { saveAction } = renderCreate();
    await openCreate(user);
    await user.type(field('Name'), 'Overdue');
    await user.type(field('Target amount'), '5,000');
    await user.type(field(/Target date/), '2026-11-30');
    expect(screen.getByText(/That date has passed/)).toBeTruthy();
    expect(plan()).toBe('Past its target date, with ₱5,000.00 to go');
    await user.click(screen.getByRole('button', { name: 'Add goal' }));
    await waitFor(() => {
      expect(saveAction).toHaveBeenCalledWith({
        name: 'Overdue',
        targetAmount: '5,000',
        targetDate: '2026-11-30',
        displayOrder: '',
      });
    });
    expect(toast.success).toHaveBeenCalledWith('Overdue is on the board.');
  });

  it('checks the fields with the action schema before sending', async () => {
    const user = userEvent.setup();
    const { saveAction } = renderCreate();
    await openCreate(user);
    await user.click(screen.getByRole('button', { name: 'Add goal' }));
    expect(screen.getByText(GOAL_MESSAGES.nameRequired)).toBeTruthy();
    expect(document.activeElement).toBe(field('Name'));
    expect(saveAction).not.toHaveBeenCalled();
  });

  it('puts the duplicate-name error on the name field', async () => {
    const user = userEvent.setup();
    renderCreate(() =>
      Promise.resolve({
        ok: false,
        fields: { name: [GOAL_MESSAGES.duplicate] },
      }),
    );
    await openCreate(user);
    await user.type(field('Name'), 'Japan Trip');
    await user.type(field('Target amount'), '120,000');
    await user.click(screen.getByRole('button', { name: 'Add goal' }));
    const error = await screen.findByText(GOAL_MESSAGES.duplicate);
    expect(error.id).toBe('name-error');
    expect(field('Name').getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field('Name'));
    // The dialog stays open with the input kept.
    expect(field('Name').value).toBe('Japan Trip');
  });

  it('keeps the input and refreshes when the response is lost', async () => {
    const user = userEvent.setup();
    renderCreate(() => Promise.reject(new Error('network')));
    await openCreate(user);
    await user.type(field('Name'), 'Laptop');
    await user.type(field('Target amount'), '70,000');
    await user.click(screen.getByRole('button', { name: 'Add goal' }));
    expect(
      await screen.findByText(/couldn't confirm that it saved/),
    ).toBeTruthy();
    expect(field('Name').value).toBe('Laptop');
    expect(refresh).toHaveBeenCalled();
  });

  it('closes on Escape and returns focus to the trigger', async () => {
    const user = userEvent.setup();
    renderCreate();
    await openCreate(user);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: 'Add goal' }),
      );
    });
  });
});

describe('editing a goal', () => {
  it('starts from the goal, counts what is saved, and saves only a change', async () => {
    const user = userEvent.setup();
    const { saveAction } = renderEdit();
    await user.click(screen.getByRole('button', { name: 'Edit Japan Trip' }));
    screen.getByRole('dialog', { name: 'Edit Japan Trip' });
    expect(field('Name').value).toBe('Japan Trip');
    // 78,000 left over six months.
    expect(plan()).toBe('₱13,000.00 a month to reach it by Mon, May 31, 2027');
    const save = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Save changes',
    });
    expect(save.disabled).toBe(true);
    await user.clear(field(/Target date/));
    await user.type(field(/Target date/), '2027-02-28');
    // 78,000 over three months.
    expect(plan()).toBe('₱26,000.00 a month to reach it by Sun, Feb 28, 2027');
    expect(save.disabled).toBe(false);
    await user.click(save);
    await waitFor(() => {
      expect(saveAction).toHaveBeenCalledWith({
        name: 'Japan Trip',
        targetAmount: '120000.00',
        targetDate: '2027-02-28',
        displayOrder: '0',
      });
    });
    expect(toast.success).toHaveBeenCalledWith(
      'Saved. Japan Trip is up to date.',
    );
  });

  it('refuses a priority that is not a whole number', async () => {
    const user = userEvent.setup();
    const { saveAction } = renderEdit();
    await user.click(screen.getByRole('button', { name: 'Edit Japan Trip' }));
    await user.clear(field('Priority'));
    await user.type(field('Priority'), '1.5');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByText(GOAL_MESSAGES.displayOrderInvalid)).toBeTruthy();
    expect(saveAction).not.toHaveBeenCalled();
  });
});

describe('deleting a goal', () => {
  it('names the goal and how many contributions go with it', async () => {
    const user = userEvent.setup();
    const deleteAction = vi.fn(() => Promise.resolve({ ok: true as const }));
    render(
      <DeleteGoalButton
        goalName="Japan Trip"
        contributionCount={6}
        deleteAction={deleteAction}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Delete Japan Trip' }));
    const dialog = screen.getByRole('alertdialog', {
      name: 'Delete Japan Trip?',
    });
    expect(dialog.textContent).toContain(
      'Its 6 contributions will be deleted with it.',
    );
    expect(deleteAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete goal' }));
    await waitFor(() => {
      expect(deleteAction).toHaveBeenCalledTimes(1);
    });
    expect(toast.success).toHaveBeenCalledWith('Japan Trip is gone.');
  });

  it('keeps the dialog open with the error when the delete fails', async () => {
    const user = userEvent.setup();
    render(
      <DeleteGoalButton
        goalName="Laptop"
        contributionCount={0}
        deleteAction={() =>
          Promise.resolve({ ok: false as const, message: 'Nope.' })
        }
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Delete Laptop' }));
    expect(screen.getByRole('alertdialog').textContent).toContain(
      'It has no contributions yet.',
    );
    await user.click(screen.getByRole('button', { name: 'Delete goal' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Nope.');
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });

  it('words the count', () => {
    expect(contributionsPhrase(0)).toBe('no contributions');
    expect(contributionsPhrase(1)).toBe('1 contribution');
    expect(contributionsPhrase(12)).toBe('12 contributions');
  });
});
