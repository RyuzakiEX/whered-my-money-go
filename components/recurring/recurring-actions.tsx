'use client';

// Pause, resume and delete for one recurring transaction (M8-F04). Pausing
// can be undone by the same button, so it acts at once; deleting cannot, so
// it confirms by name, as components/goals/delete-goal-button.tsx.

import { PauseIcon, PlayIcon, Trash2Icon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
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
import { RECURRING_MESSAGES } from '@/lib/validation/recurring';

import {
  RECURRING_UNCONFIRMED,
  type RecurringActionResult,
} from './recurring-values';

type Action = () => Promise<RecurringActionResult>;

/** Runs the action; a lost answer may have gone through, so look again. */
function useSettled() {
  const router = useRouter();
  return async (action: Action): Promise<RecurringActionResult> => {
    try {
      return await action();
    } catch {
      router.refresh();
      return { ok: false, message: RECURRING_UNCONFIRMED };
    }
  };
}

export function PauseButton({
  label,
  paused,
  pauseAction,
  resumeAction,
}: {
  label: string;
  paused: boolean;
  pauseAction: Action;
  resumeAction: Action;
}) {
  const [pending, startTransition] = useTransition();
  const settled = useSettled();
  const ref = useRef<HTMLButtonElement>(null);
  const actedRef = useRef(false);
  const verb = paused ? 'Resume' : 'Pause';

  // The list orders by next date, so this row has moved, and moving an
  // element drops its focus.
  useEffect(() => {
    if (!actedRef.current) return;
    actedRef.current = false;
    if (document.activeElement === document.body) ref.current?.focus();
  }, [paused]);

  return (
    <Button
      ref={ref}
      variant="outline"
      size="sm"
      className="min-h-11"
      aria-label={`${verb} ${label}`}
      // Not `disabled`, which would drop the focus.
      aria-disabled={pending}
      onClick={() => {
        if (pending) return;
        startTransition(async () => {
          actedRef.current = true;
          const result = await settled(paused ? resumeAction : pauseAction);
          if (result.ok) {
            toast.success(
              paused ? `${label} is back on.` : `${label} is paused.`,
            );
          } else {
            actedRef.current = false;
            toast.error(result.message);
          }
        });
      }}
    >
      {paused ? <PlayIcon aria-hidden /> : <PauseIcon aria-hidden />}
      {verb}
    </Button>
  );
}

export function DeleteRecurringButton({
  label,
  deleteAction,
}: {
  label: string;
  deleteAction: Action;
}) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [pending, startTransition] = useTransition();
  const settled = useSettled();
  const deletedRef = useRef(false);
  const triggerRef = useRef<HTMLButtonElement>(null);

  function confirmDelete() {
    setError(undefined);
    startTransition(async () => {
      const result = await settled(deleteAction);
      if (result.ok) {
        deletedRef.current = true;
        setConfirming(false);
        toast.success(`${label} is gone.`);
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
        aria-label={`Delete ${label}`}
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
            <AlertDialogTitle className="max-w-full break-words">
              Delete {label}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              {RECURRING_MESSAGES.deleteKeepsPayments} This can’t be undone.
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
              onClick={confirmDelete}
            >
              <Trash2Icon aria-hidden />
              {pending ? 'Deleting…' : 'Delete'}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
