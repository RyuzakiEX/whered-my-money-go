'use client';

// Settings > Categories (M3-F05): the user's categories grouped by type,
// with create, edit and delete. The rules M3-B08 enforces are shown before
// they are hit, never discovered by failing:
//   - a starter (default) category's Delete is disabled with the reason,
//     not hidden;
//   - deleting a category in use says first how many transactions will
//     become uncategorised (data-model.md#changing-and-deleting-a-category);
//   - a category's type is locked once transactions use it, and the form
//     says why.
// The server still re-checks each rule at the moment of the write.

import { PencilIcon, PlusIcon, Trash2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { toast } from 'sonner';

import { ErrorSummary } from '@/components/auth/form-parts';
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import type { CategoryType } from '@/lib/core/types';
import { CATEGORY_MESSAGES } from '@/lib/validation/categories';

import { CategoryForm } from './category-form';
import { CategoryIcon } from './category-icon';
import type {
  CategoryFormValues,
  CategoryResult,
} from './category-save-result';

export interface ManagedCategory {
  readonly id: string;
  readonly name: string;
  readonly type: CategoryType;
  readonly color: string;
  readonly icon: string;
  readonly isDefault: boolean;
  readonly transactionCount: number;
}

const BOTTOM_SHEET =
  'max-sm:top-auto max-sm:bottom-0 max-sm:left-0 max-sm:max-w-full max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-b-none max-sm:max-h-[90dvh] max-sm:overflow-y-auto sm:max-w-lg';

const GROUPS: readonly { type: CategoryType; title: string }[] = [
  { type: 'expense', title: 'Expense categories' },
  { type: 'income', title: 'Income categories' },
];

const STARTER_NOTE_ID = 'starter-note';
/** A new category's colour until one is picked: categories.color's column
 * default, Slate in the palette. */
const DEFAULT_COLOR = '#64748B';

export function countLabel(count: number): string {
  if (count === 0) return 'No transactions';
  return count === 1 ? '1 transaction' : `${String(count)} transactions`;
}

type Editing = { mode: 'create' } | { mode: 'edit'; category: ManagedCategory };

export function CategoryManager({
  categories,
  addCategory,
  editCategory,
  removeCategory,
}: {
  categories: readonly ManagedCategory[];
  addCategory: (values: CategoryFormValues) => Promise<CategoryResult>;
  editCategory: (
    id: string,
    values: CategoryFormValues,
  ) => Promise<CategoryResult>;
  removeCategory: (id: string) => Promise<CategoryResult>;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState<Editing | null>(null);
  const [removing, setRemoving] = useState<ManagedCategory | null>(null);
  const [removeError, setRemoveError] = useState<string | undefined>();
  const [deleting, startDeleting] = useTransition();
  const triggerRef = useRef<HTMLElement | null>(null);

  function remember() {
    triggerRef.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
  }

  /** Back to what opened the dialog, or the page heading if it is gone. */
  function restoreFocus(event: Event) {
    event.preventDefault();
    const trigger = triggerRef.current;
    requestAnimationFrame(() => {
      if (trigger?.isConnected) trigger.focus();
      else document.querySelector<HTMLElement>('main h1')?.focus();
    });
  }

  function saved(message: string) {
    setEditing(null);
    router.refresh();
    toast.success(message);
  }

  function confirmRemove(category: ManagedCategory) {
    setRemoveError(undefined);
    startDeleting(async () => {
      let result: CategoryResult;
      try {
        result = await removeCategory(category.id);
      } catch {
        result = {
          ok: false,
          message:
            "We couldn't confirm the delete. Refresh to check before trying again.",
        };
      }
      if (!result.ok) {
        setRemoveError(result.message ?? "That didn't delete. Try again.");
        return;
      }
      setRemoving(null);
      router.refresh();
      toast.success(`Deleted ${category.name}.`);
    });
  }

  const initial: CategoryFormValues =
    editing?.mode === 'edit'
      ? {
          name: editing.category.name,
          type: editing.category.type,
          color: editing.category.color,
          icon: editing.category.icon,
        }
      : {
          name: '',
          type: 'expense',
          color: DEFAULT_COLOR,
          icon: 'tag',
        };

  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p id={STARTER_NOTE_ID} className="text-sm text-muted-foreground">
          Starter categories came with your account. You can rename and recolour
          them, but not delete them.
        </p>
        <Button
          type="button"
          className="h-11"
          onClick={() => {
            remember();
            setEditing({ mode: 'create' });
          }}
        >
          <PlusIcon aria-hidden />
          Add category
        </Button>
      </div>

      {GROUPS.map(({ type, title }) => {
        const inGroup = categories.filter((c) => c.type === type);
        return (
          <section
            key={type}
            aria-labelledby={`group-${type}`}
            className="flex flex-col gap-2"
          >
            <h2 id={`group-${type}`} className="text-lg font-semibold">
              {title}
            </h2>
            {inGroup.length === 0 ? (
              <p className="rounded-xl p-4 text-muted-foreground ring-1 ring-foreground/10">
                No {type} categories yet. Use <strong>Add category</strong> to
                make one.
              </p>
            ) : (
              <ul className="flex flex-col divide-y rounded-xl ring-1 ring-foreground/10">
                {inGroup.map((category) => (
                  <li
                    key={category.id}
                    className="flex min-h-14 items-center gap-3 px-3 py-2"
                  >
                    <span
                      aria-hidden
                      className="flex size-9 shrink-0 items-center justify-center rounded-full border"
                      style={{ color: category.color }}
                    >
                      <CategoryIcon name={category.icon} />
                    </span>
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="flex flex-wrap items-center gap-x-2 font-medium">
                        <span className="max-w-full truncate">
                          {category.name}
                        </span>
                        {category.isDefault ? (
                          <Badge variant="outline">Starter</Badge>
                        ) : null}
                      </span>
                      <span className="text-sm text-muted-foreground">
                        {countLabel(category.transactionCount)}
                      </span>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      className="size-11"
                      aria-label={`Edit ${category.name}`}
                      onClick={() => {
                        remember();
                        setEditing({ mode: 'edit', category });
                      }}
                    >
                      <PencilIcon aria-hidden />
                    </Button>
                    {category.isDefault ? (
                      // aria-disabled, not disabled: it stays in the tab
                      // order, so the rule is found, and the note says why.
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-11 opacity-50"
                        aria-label={`Delete ${category.name}`}
                        aria-disabled="true"
                        aria-describedby={STARTER_NOTE_ID}
                        title={CATEGORY_MESSAGES.defaultUndeletable}
                      >
                        <Trash2Icon aria-hidden />
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-11"
                        aria-label={`Delete ${category.name}`}
                        onClick={() => {
                          remember();
                          setRemoveError(undefined);
                          setRemoving(category);
                        }}
                      >
                        <Trash2Icon aria-hidden />
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        );
      })}

      <Dialog
        open={editing !== null}
        onOpenChange={(next) => {
          if (!next) setEditing(null);
        }}
      >
        <DialogContent className={BOTTOM_SHEET} onCloseAutoFocus={restoreFocus}>
          <DialogHeader>
            <DialogTitle>
              {editing?.mode === 'edit'
                ? `Edit ${editing.category.name}`
                : 'Add a category'}
            </DialogTitle>
            <DialogDescription>
              Pick a name, a colour and an icon. They show on your transactions
              and charts.
            </DialogDescription>
          </DialogHeader>
          {editing ? (
            <CategoryForm
              initial={initial}
              typeLockedReason={
                editing.mode === 'edit' && editing.category.transactionCount > 0
                  ? CATEGORY_MESSAGES.typeLocked(editing.category.type)
                  : undefined
              }
              submitLabel={
                editing.mode === 'edit' ? 'Save changes' : 'Add category'
              }
              onSave={(values) =>
                editing.mode === 'edit'
                  ? editCategory(editing.category.id, values)
                  : addCategory(values)
              }
              onSaved={() => {
                saved(
                  editing.mode === 'edit'
                    ? 'Category updated.'
                    : 'Category added.',
                );
              }}
              onCancel={() => {
                setEditing(null);
              }}
            />
          ) : null}
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={removing !== null}
        onOpenChange={(next) => {
          if (!next && !deleting) setRemoving(null);
        }}
      >
        {removing ? (
          <AlertDialogContent onCloseAutoFocus={restoreFocus}>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete {removing.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                {removing.transactionCount === 0
                  ? 'No transactions use it, so nothing else changes.'
                  : `${countLabel(removing.transactionCount)} will become uncategorised. ${removing.transactionCount === 1 ? 'It stays' : 'They stay'} in your history and balances.`}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <ErrorSummary message={removeError} />
            <AlertDialogFooter>
              <AlertDialogCancel disabled={deleting} className="h-11">
                Keep it
              </AlertDialogCancel>
              {/* A plain button, not AlertDialogAction, which would close
                  the dialog before the server has answered. Solid, from
                  tokens AA-tested as a pair, as in account-actions-menu. */}
              <Button
                type="button"
                variant="destructive"
                className="h-11 bg-destructive text-primary-foreground hover:bg-destructive hover:underline dark:bg-destructive dark:hover:bg-destructive"
                disabled={deleting}
                aria-disabled={deleting}
                onClick={() => {
                  confirmRemove(removing);
                }}
              >
                {deleting ? 'Deleting…' : 'Delete category'}
              </Button>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>
    </div>
  );
}
