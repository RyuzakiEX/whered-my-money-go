// Settings > Categories (M3-F05). A Server Component reading the user's
// categories, with their transaction counts, through RLS; the client part
// is the manager's dialogs.

import type { Metadata } from 'next';
import Link from 'next/link';

import { CategoryManager } from '@/components/categories/category-manager';
import { listCategories } from '@/lib/server/queries/categories';

import { addCategory, editCategory, removeCategory } from './actions';

export const metadata: Metadata = { title: 'Categories' };

export default async function CategoriesPage() {
  const categories = await listCategories();
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link
          href="/settings"
          className="inline-flex min-h-11 items-center self-start text-sm text-muted-foreground underline-offset-4 hover:underline"
        >
          Settings
        </Link>
        <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
          Categories
        </h1>
      </div>
      <CategoryManager
        categories={categories.map(
          ({ id, name, type, color, icon, isDefault, transactionCount }) => ({
            id,
            name,
            type,
            color,
            icon,
            isDefault,
            transactionCount,
          }),
        )}
        addCategory={addCategory}
        editCategory={editCategory}
        removeCategory={removeCategory}
      />
    </div>
  );
}
