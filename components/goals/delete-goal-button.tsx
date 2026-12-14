'use client';

// Delete a goal (M6-F02). Not undoable, and it takes the goal's contributions
// with it, so it confirms in an alert dialog that names the goal and how many
// contributions go (frontend-architecture.md#destructive-actions). Linked
// transactions stay: they are real money movements.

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

export type DeleteGoalResult = { ok: true } | { ok: false; message: string };

const UNCONFIRMED_MESSAGE =
  "We couldn't confirm that went through. Refresh to see where things stand.";

/** `3 contributions` / `1 contribution` / `no contributions`. */
export function contributionsPhrase(count: number): string {
  if (count === 0) return 'no contributions';
  return `${String(count)} contribution${count === 1 ? '' : 's'}`;
}

export function DeleteGoalButton({
  goalName,
  contributionCount,
  deleteAction,
}: {
  goalName: string;
  contributionCount: number;
  deleteAction: () => Promise<DeleteGoalResult>;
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
      let result: DeleteGoalResult;
      try {
        result = await deleteAction();
      } catch {
        result = { ok: false, message: UNCONFIRMED_MESSAGE };
        router.refresh();
      }
      if (result.ok) {
        deletedRef.current = true;
        setConfirming(false);
        toast.success(`${goalName} is gone.`);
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
        aria-label={`Delete ${goalName}`}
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
            // A delete takes this card away: focus the page heading instead.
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
            <AlertDialogTitle>Delete {goalName}?</AlertDialogTitle>
            <AlertDialogDescription>
              {contributionCount === 0
                ? 'It has no contributions yet. '
                : `Its ${contributionsPhrase(contributionCount)} will be deleted with it. Any transactions you linked stay where they are. `}
              This can&apos;t be undone.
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
              {pending ? 'Deleting…' : 'Delete goal'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
