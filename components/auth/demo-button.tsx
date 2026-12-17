'use client';

import { useActionState } from 'react';

import { Button } from '@/components/ui/button';

import {
  ErrorSummary,
  useResultKey,
  type FormAction,
  type FormState,
} from './form-parts';

/** "Try the demo" (M9-B13): no fields, so a visitor is one click from the app. */
export function DemoButton({ action }: { action: FormAction }) {
  const [state, formAction, pending] = useActionState<FormState, FormData>(
    action,
    {},
  );
  const resultKey = useResultKey(state);

  return (
    <form action={formAction} className="flex flex-col gap-2">
      <ErrorSummary key={resultKey} message={state.message} />
      <Button
        type="submit"
        variant="outline"
        disabled={pending}
        aria-describedby="demo-hint"
        className="h-11 w-full"
      >
        {pending ? 'Setting up your demo…' : 'Try the demo'}
      </Button>
      <p id="demo-hint" className="text-sm text-muted-foreground">
        No sign-up. A private copy with sample data, just for you.
      </p>
    </form>
  );
}
