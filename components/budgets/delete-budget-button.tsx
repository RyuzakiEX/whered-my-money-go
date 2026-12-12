'use client';

// Delete a budget (M5-F02). Not undoable, so it confirms in an alert dialog
// that names the category and the month, the pattern from M2-F03
// (frontend-architecture.md#destructive-actions). The spending stays: only
// the limit goes.

import { Trash2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useRef, useState, useTransition } from 'react';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';

import { UNCONFIRMED_MESSAGE } from './copy-result';

export type DeleteBudgetResult = { ok: true } | { ok: false; message: string };

export function DeleteBudgetButton({
  categoryName,
  monthLabel,
  deleteAction,
}: {
  categoryName: string;
  /** `December 2026`. */
  monthLabel: string;
  deleteAction: () => Promise<DeleteBudgetResult>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const deletedRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const router = useRouter();

  function confirmDelete() {
    setError(undefined);
    startTransition(async () => {
      let result: DeleteBudgetResult;
      try {
        result = await deleteAction();
      } catch {
        result = { ok: false, message: UNCONFIRMED_MESSAGE };
        // It may have gone through: show where things stand.
        router.refresh();
      }
      if (result.ok) {
        deletedRef.current = true;
        setConfirming(false);
        toast.success(
          `The ${categoryName} budget is gone. Its spending stays put.`,
        );
      } else {
        setError(result.message);
      }
    });
  }

  return (
    <>
      <Button
        ref={triggerRef}
        variant="outline"
        size="sm"
        className="min-h-11"
        aria-label={`Delete the ${categoryName} budget`}
        onClick={() => {
          setError(undefined);
          setConfirming(true);
        }}
      >
        <Trash2Icon aria-hidden />
        Delete
      </Button>
      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!open && pending) return;
          setConfirming(open);
        }}
      >
        <AlertDialogContent
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            // A delete takes this row away: focus the page heading instead.
            const deleted = deletedRef.current;
            deletedRef.current = false;
            const trigger = triggerRef.current;
            requestAnimationFrame(() => {
              if (!deleted && trigger?.isConnected) trigger.focus();
              else document.querySelector<HTMLElement>('main h1')?.focus();
            });
          }}
        >
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete the {categoryName} budget for {monthLabel}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              The limit goes; the spending stays where it is. This can&apos;t be
              undone, but you can always set a new one.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {error ? (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogCancel className="h-11" disabled={pending}>
              Keep it
            </AlertDialogCancel>
            {/* A plain button, not AlertDialogAction, which would close the
                dialog before the server has answered. */}
            <Button
              variant="destructive"
              className="h-11 bg-destructive text-primary-foreground hover:bg-destructive hover:underline dark:bg-destructive dark:hover:bg-destructive"
              disabled={pending}
              aria-disabled={pending}
              onClick={confirmDelete}
            >
              <Trash2Icon aria-hidden />
              {pending ? 'Deleting…' : 'Delete budget'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
