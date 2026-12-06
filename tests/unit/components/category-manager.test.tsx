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

import {
  CategoryManager,
  type ManagedCategory,
} from '@/components/categories/category-manager';
import { iconLabel } from '@/components/categories/category-form';
import type {
  CategoryFormValues,
  CategoryResult,
} from '@/components/categories/category-save-result';

/** M3-F05: Settings > Categories shows each rule before it is hit. */

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(async () => {
  cleanup();
  // Let an unmounted Radix dialog's zero-delay focus return run now.
  await new Promise((resolve) => setTimeout(resolve, 0));
  vi.clearAllMocks();
});

const food: ManagedCategory = {
  id: '3e9c6d7b-1c4f-4f5d-8a6b-8d0e1f2a3b4c',
  name: 'Food',
  type: 'expense',
  color: '#EA580C',
  icon: 'utensils',
  isDefault: true,
  transactionCount: 4,
};
const coffee: ManagedCategory = {
  id: '4fad7e8c-2d5a-4a6e-9b7c-9e1f2a3b4c5d',
  name: 'Coffee',
  type: 'expense',
  color: '#B45309',
  icon: 'coffee',
  isDefault: false,
  transactionCount: 3,
};
const pets: ManagedCategory = {
  ...coffee,
  id: '5abe8f9d-3e6b-4b7f-8c8d-af2a3b4c5d6e',
  name: 'Pets',
  icon: 'paw-print',
  transactionCount: 0,
};

type Add = (values: CategoryFormValues) => Promise<CategoryResult>;
type Edit = (id: string, values: CategoryFormValues) => Promise<CategoryResult>;
type Remove = (id: string) => Promise<CategoryResult>;

function setup({
  categories = [food, coffee, pets],
  addCategory = vi.fn<Add>(() => Promise.resolve({ ok: true })),
  editCategory = vi.fn<Edit>(() => Promise.resolve({ ok: true })),
  removeCategory = vi.fn<Remove>(() => Promise.resolve({ ok: true })),
}: {
  categories?: ManagedCategory[];
  addCategory?: Add;
  editCategory?: Edit;
  removeCategory?: Remove;
} = {}) {
  render(
    <main>
      <h1 tabIndex={-1}>Categories</h1>
      <CategoryManager
        categories={categories}
        addCategory={addCategory}
        editCategory={editCategory}
        removeCategory={removeCategory}
      />
    </main>,
  );
  return { user: userEvent.setup(), addCategory, editCategory, removeCategory };
}

describe('CategoryManager list', () => {
  it('groups by type, marks starters, and shows each count', () => {
    setup();
    const expense = screen.getByRole('region', { name: 'Expense categories' });
    const rows = within(expense).getAllByRole('listitem');
    expect(rows.map((r) => r.textContent)).toEqual([
      expect.stringMatching(/^FoodStarter4 transactions$/),
      expect.stringMatching(/^Coffee3 transactions$/),
      expect.stringMatching(/^PetsNo transactions$/),
    ]);
    const income = screen.getByRole('region', { name: 'Income categories' });
    expect(within(income).getByText(/No income categories yet/)).toBeTruthy();
  });

  it("disables a starter's Delete with the reason, without hiding it", async () => {
    const { user, removeCategory } = setup();
    const del = screen.getByRole('button', { name: 'Delete Food' });
    expect(del.getAttribute('aria-disabled')).toBe('true');
    expect(del.hasAttribute('disabled')).toBe(false);
    const note = document.getElementById(del.getAttribute('aria-describedby')!);
    expect(note?.textContent).toMatch(/not delete them/);
    await user.click(del);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(removeCategory).not.toHaveBeenCalled();
  });
});

describe('delete', () => {
  it('says how many transactions become uncategorised, then deletes', async () => {
    const { user, removeCategory } = setup();
    await user.click(screen.getByRole('button', { name: 'Delete Coffee' }));
    const dialog = screen.getByRole('alertdialog', { name: 'Delete Coffee?' });
    expect(
      within(dialog).getByText(/3 transactions will become uncategorised/),
    ).toBeTruthy();
    await user.click(
      within(dialog).getByRole('button', { name: 'Delete category' }),
    );
    expect(removeCategory).toHaveBeenCalledWith(coffee.id);
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Deleted Coffee.');
    });
    expect(refresh).toHaveBeenCalled();
  });

  it('says nothing else changes when no transaction uses it', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Delete Pets' }));
    expect(screen.getByText(/No transactions use it/)).toBeTruthy();
  });

  it('keeps the dialog open with the reason when the delete fails', async () => {
    const removeCategory = vi.fn<Remove>(() =>
      Promise.resolve({
        ok: false,
        message:
          "This is one of the starter categories, so it can't be deleted.",
      }),
    );
    const { user } = setup({ removeCategory });
    await user.click(screen.getByRole('button', { name: 'Delete Coffee' }));
    await user.click(screen.getByRole('button', { name: 'Delete category' }));
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toMatch(
        /starter categories/,
      );
    });
    expect(screen.getByRole('alertdialog')).toBeTruthy();
  });
});

describe('create and edit', () => {
  it('creates with a picked colour and icon, announced by name', async () => {
    const { user, addCategory } = setup();
    await user.click(screen.getByRole('button', { name: 'Add category' }));
    const dialog = screen.getByRole('dialog', { name: 'Add a category' });
    await user.type(within(dialog).getByLabelText('Name'), 'Gym');
    await user.click(within(dialog).getByRole('radio', { name: 'Teal' }));
    await user.click(within(dialog).getByRole('radio', { name: 'Dumbbell' }));
    await user.click(
      within(dialog).getByRole('button', { name: 'Add category' }),
    );
    expect(addCategory).toHaveBeenCalledWith({
      name: 'Gym',
      type: 'expense',
      color: '#0D9488',
      icon: 'dumbbell',
    });
    await waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith('Category added.');
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('puts a duplicate name error on the name field, keeping the input', async () => {
    const addCategory = vi.fn<Add>(() =>
      Promise.resolve({
        ok: false,
        fields: { name: 'You already have an expense category called “Food”.' },
      }),
    );
    const { user } = setup({ addCategory });
    await user.click(screen.getByRole('button', { name: 'Add category' }));
    await user.type(screen.getByLabelText('Name'), 'food');
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Add category',
      }),
    );
    const name = screen.getByLabelText<HTMLInputElement>('Name');
    await waitFor(() => {
      expect(name.getAttribute('aria-invalid')).toBe('true');
    });
    expect(
      screen.getByText(/already have an expense category called “Food”/),
    ).toBeTruthy();
    expect(name.value).toBe('food');
  });

  it('refuses an empty name without a round trip', async () => {
    const { user, addCategory } = setup();
    await user.click(screen.getByRole('button', { name: 'Add category' }));
    await user.click(
      within(screen.getByRole('dialog')).getByRole('button', {
        name: 'Add category',
      }),
    );
    expect(screen.getByText('Give the category a name.')).toBeTruthy();
    expect(addCategory).not.toHaveBeenCalled();
  });

  it('locks the type of a category in use, and says why', async () => {
    const { user } = setup();
    await user.click(screen.getByRole('button', { name: 'Edit Coffee' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit Coffee' });
    const income = within(dialog).getByRole('radio', { name: 'Income' });
    expect(income).toHaveProperty('disabled', true);
    expect(within(dialog).getByText(/has to stay expense/)).toBeTruthy();
  });

  it('lets an unused category change type, and shows a server lock on Type', async () => {
    const editCategory = vi.fn<Edit>(() =>
      Promise.resolve({
        ok: false,
        fields: {
          type: 'This category already has transactions, so it has to stay expense.',
        },
      }),
    );
    const { user } = setup({ editCategory });
    await user.click(screen.getByRole('button', { name: 'Edit Pets' }));
    const dialog = screen.getByRole('dialog', { name: 'Edit Pets' });
    const income = within(dialog).getByRole('radio', { name: 'Income' });
    expect(income).toHaveProperty('disabled', false);
    await user.click(income);
    await user.click(
      within(dialog).getByRole('button', { name: 'Save changes' }),
    );
    expect(editCategory).toHaveBeenCalledWith(
      pets.id,
      expect.objectContaining({ type: 'income' }),
    );
    await waitFor(() => {
      expect(within(dialog).getByText(/has to stay expense/)).toBeTruthy();
    });
    // Focus goes to the field with the error, on its checked option.
    await waitFor(() => {
      expect(document.activeElement).toBe(income);
    });
  });
});

describe('iconLabel', () => {
  it('speaks a kebab name as words, without a trailing variant number', () => {
    expect(iconLabel('heart-pulse')).toBe('Heart pulse');
    expect(iconLabel('gamepad-2')).toBe('Gamepad');
  });
});
