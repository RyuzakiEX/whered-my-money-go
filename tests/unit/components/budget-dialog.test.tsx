// @vitest-environment jsdom
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { BudgetDialog } from '@/components/budgets/budget-dialog';
import type {
  BudgetCategoryOption,
  BudgetFormValues,
  BudgetSaveResult,
} from '@/components/budgets/budget-form';
import { DeleteBudgetButton } from '@/components/budgets/delete-budget-button';
import { BUDGET_MESSAGES } from '@/lib/validation/budgets';

/**
 * M5-F02: one dialog for create and edit. The picker offers what the page
 * hands it (expense categories without a budget this month), last month's
 * limit is suggested, the category's spend so far is shown, server errors
 * land on their fields, and delete confirms by name.
 */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const FOOD = '00000000-0000-4000-8000-000000000001';
const RENT = '00000000-0000-4000-8000-000000000002';
const TRAVEL = '00000000-0000-4000-8000-000000000003';
const BUDGET = '00000000-0000-4000-8000-0000000000b1';

const OPTIONS: BudgetCategoryOption[] = [
  { id: FOOD, name: 'Food', spentMinor: 720_000, lastMonthMinor: 1_000_000 },
  { id: RENT, name: 'Rent', spentMinor: 0, lastMonthMinor: null },
  { id: TRAVEL, name: 'Travel', spentMinor: 0, lastMonthMinor: 200_000 },
];

type Save = (values: BudgetFormValues) => Promise<BudgetSaveResult>;

function renderCreate(
  save: Save = () => Promise.resolve({ ok: true }),
  extra: Partial<Parameters<typeof BudgetDialog>[0]> = {},
) {
  const saveAction = vi.fn<Save>(save);
  render(
    <BudgetDialog
      mode="create"
      currency="PHP"
      periodStart="2026-12-01"
      monthLabel="December 2026"
      monthName="December"
      options={OPTIONS}
      saveAction={saveAction}
      {...(extra as object)}
    />,
  );
  return { saveAction };
}

const plain = (text: string | null) => (text ?? '').replace(/[  ]/g, ' ');
const amount = () => screen.getByLabelText<HTMLInputElement>('Monthly limit');
const category = () => screen.getByLabelText<HTMLSelectElement>('Category');

describe('creating a budget', () => {
  it('opens as a dialog naming the month, with focus inside it', async () => {
    const user = userEvent.setup();
    renderCreate();
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    const dialog = screen.getByRole('dialog', {
      name: 'Add a budget for December 2026',
    });
    expect(dialog.contains(document.activeElement)).toBe(true);
  });

  it('offers only the categories it is given', async () => {
    const user = userEvent.setup();
    renderCreate();
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    const names = [...category().options]
      .filter((o) => !o.disabled)
      .map((o) => o.textContent);
    expect(names).toEqual(['Food', 'Rent', 'Travel']);
  });

  it("suggests last month's limit, and shows the spend so far", async () => {
    const user = userEvent.setup();
    renderCreate();
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.selectOptions(category(), FOOD);
    expect(amount().value).toBe('10000.00');
    expect(
      plain(document.getElementById('amount-suggestion')!.textContent),
    ).toBe('Last month’s limit was ₱10,000.00.');
    expect(
      plain(document.getElementById('categoryId-spent')!.textContent),
    ).toBe('Spent so far in December: ₱7,200.00');
    // Rent has no last month: nothing to suggest.
    await user.selectOptions(category(), RENT);
    expect(amount().value).toBe('');
  });

  it('keeps an amount the user typed when the category changes', async () => {
    const user = userEvent.setup();
    renderCreate();
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.selectOptions(category(), RENT);
    await user.type(amount(), '2,500');
    await user.selectOptions(category(), FOOD);
    expect(amount().value).toBe('2,500');
  });

  it('sends decimal text and the category, then closes with a toast', async () => {
    const user = userEvent.setup();
    const { saveAction } = renderCreate();
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.selectOptions(category(), RENT);
    await user.type(amount(), '25,000.50');
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    expect(saveAction).toHaveBeenCalledWith({
      categoryId: RENT,
      amount: '25,000.50',
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(toast.success).toHaveBeenCalledWith(
      "Rent has a budget now. We'll keep count.",
    );
  });

  it('refuses a zero limit against the field, without calling the server', async () => {
    const user = userEvent.setup();
    const { saveAction } = renderCreate();
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.selectOptions(category(), RENT);
    await user.type(amount(), '0');
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    expect(saveAction).not.toHaveBeenCalled();
    expect(amount().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(amount());
  });

  it('asks for a category before anything else', async () => {
    const user = userEvent.setup();
    const { saveAction } = renderCreate();
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    expect(saveAction).not.toHaveBeenCalled();
    expect(document.getElementById('categoryId-error')?.textContent).toBe(
      BUDGET_MESSAGES.categoryRequired,
    );
  });

  it('puts the server’s duplicate refusal on the category, and stays open', async () => {
    const user = userEvent.setup();
    renderCreate(() =>
      Promise.resolve({
        ok: false,
        fields: { categoryId: [BUDGET_MESSAGES.duplicate] },
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.selectOptions(category(), FOOD);
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await waitFor(() => {
      expect(document.getElementById('categoryId-error')?.textContent).toBe(
        BUDGET_MESSAGES.duplicate,
      );
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(document.activeElement).toBe(category());
  });

  it('shows a period refusal as a message, since the month is not a field here', async () => {
    const user = userEvent.setup();
    renderCreate(() =>
      Promise.resolve({
        ok: false,
        fields: { periodStart: [BUDGET_MESSAGES.periodClosed] },
      }),
    );
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.selectOptions(category(), FOOD);
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    expect(await screen.findByText(BUDGET_MESSAGES.periodClosed)).toBeTruthy();
  });

  it('starts on a preset category with its suggestion, for "Set a budget"', async () => {
    const user = userEvent.setup();
    renderCreate(undefined, { presetCategory: { id: FOOD, name: 'Food' } });
    await user.click(
      screen.getByRole('button', { name: 'Set a budget for Food' }),
    );
    expect(category().value).toBe(FOOD);
    expect(amount().value).toBe('10000.00');
  });

  it("swaps a preset's suggestion when the category changes, as it was never typed", async () => {
    // Code review of M5-F02: the preset's ₱10,000 stayed when switching to
    // Travel, whose own last limit was ₱2,000, one click from saving.
    const user = userEvent.setup();
    renderCreate(undefined, { presetCategory: { id: FOOD, name: 'Food' } });
    await user.click(
      screen.getByRole('button', { name: 'Set a budget for Food' }),
    );
    expect(amount().value).toBe('10000.00');
    await user.selectOptions(category(), TRAVEL);
    expect(amount().value).toBe('2000.00');
    await user.selectOptions(category(), RENT);
    expect(amount().value).toBe('');
  });

  it('clears an amount error when a suggestion fills the field', async () => {
    const user = userEvent.setup();
    renderCreate();
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.selectOptions(category(), RENT);
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    expect(amount().getAttribute('aria-invalid')).toBe('true');
    await user.selectOptions(category(), FOOD);
    expect(amount().value).toBe('10000.00');
    expect(amount().getAttribute('aria-invalid')).toBeNull();
    expect(document.getElementById('amount-error')).toBeNull();
  });

  it('refreshes when it cannot tell whether the save went through', async () => {
    const user = userEvent.setup();
    renderCreate(() => Promise.reject(new Error('network')));
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    await user.selectOptions(category(), FOOD);
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    expect(
      await screen.findByText(/couldn't confirm that it saved/),
    ).toBeTruthy();
    expect(refresh).toHaveBeenCalled();
  });

  it('hands focus to "Add budget" after a preset create, whose row goes away', async () => {
    const user = userEvent.setup();
    render(
      <>
        <button type="button" data-budget-trigger="create">
          Add budget
        </button>
        <BudgetDialog
          mode="create"
          currency="PHP"
          periodStart="2026-12-01"
          monthLabel="December 2026"
          monthName="December"
          options={OPTIONS}
          presetCategory={{ id: FOOD, name: 'Food' }}
          saveAction={() => Promise.resolve({ ok: true })}
        />
      </>,
    );
    await user.click(
      screen.getByRole('button', { name: 'Set a budget for Food' }),
    );
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Add budget',
      }),
    );
    await waitFor(() => {
      expect(document.activeElement?.getAttribute('data-budget-trigger')).toBe(
        'create',
      );
    });
  });

  it('says so when every category already has a budget', async () => {
    const user = userEvent.setup();
    renderCreate(undefined, { options: [] });
    await user.click(screen.getByRole('button', { name: 'Add budget' }));
    expect(
      screen.getByText(/No spending category is free for December/),
    ).toBeTruthy();
    expect(
      screen
        .getByRole('link', { name: 'Manage categories' })
        .getAttribute('href'),
    ).toBe('/settings/categories');
    expect(screen.queryByLabelText('Monthly limit')).toBeNull();
  });
});

describe('editing a budget', () => {
  it('starts from the budget and sends only what the form holds', async () => {
    const user = userEvent.setup();
    const saveAction = vi.fn<Save>(() => Promise.resolve({ ok: true }));
    render(
      <BudgetDialog
        mode="edit"
        budgetId={BUDGET}
        categoryName="Food"
        initial={{ categoryId: FOOD, amount: '10000.00' }}
        currency="PHP"
        periodStart="2026-12-01"
        monthLabel="December 2026"
        monthName="December"
        options={OPTIONS}
        saveAction={saveAction}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'Edit the Food budget' }),
    );
    expect(screen.getByRole('dialog', { name: 'Edit the Food budget' }));
    const save = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Save changes',
    });
    expect(save.disabled).toBe(true); // nothing changed yet
    await user.clear(amount());
    await user.type(amount(), '12,000');
    await user.click(save);
    expect(saveAction).toHaveBeenCalledWith({
      categoryId: FOOD,
      amount: '12,000',
    });
    expect(toast.success).toHaveBeenCalledWith(
      "Saved. Food's budget is up to date.",
    );
  });
});

describe('deleting a budget', () => {
  it('confirms by category and month, with Cancel focused', async () => {
    const user = userEvent.setup();
    const deleteAction = vi.fn(() => Promise.resolve({ ok: true as const }));
    render(
      <DeleteBudgetButton
        categoryName="Food"
        monthLabel="December 2026"
        deleteAction={deleteAction}
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'Delete the Food budget' }),
    );
    expect(
      screen.getByRole('alertdialog', {
        name: 'Delete the Food budget for December 2026?',
      }),
    ).toBeTruthy();
    expect(document.activeElement?.textContent).toBe('Keep it');
    expect(deleteAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Delete budget' }));
    expect(deleteAction).toHaveBeenCalledTimes(1);
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
  });

  it('keeps the dialog open with the reason when the server refuses', async () => {
    const user = userEvent.setup();
    render(
      <DeleteBudgetButton
        categoryName="Food"
        monthLabel="November 2026"
        deleteAction={() =>
          Promise.resolve({
            ok: false as const,
            message: BUDGET_MESSAGES.periodClosedForChanges,
          })
        }
      />,
    );
    await user.click(
      screen.getByRole('button', { name: 'Delete the Food budget' }),
    );
    await user.click(screen.getByRole('button', { name: 'Delete budget' }));
    expect((await screen.findByRole('alert')).textContent).toBe(
      BUDGET_MESSAGES.periodClosedForChanges,
    );
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});
