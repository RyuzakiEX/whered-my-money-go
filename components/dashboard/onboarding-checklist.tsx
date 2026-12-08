// The first-run checklist (M4-F05): spec §30's journey as three explicit
// steps. Shown until all three are done, then gone for good — progress is
// read from the user's own records (getOnboardingProgress), not a flag.

import { CheckCircle2Icon, CircleIcon } from 'lucide-react';
import Link from 'next/link';

import { AddTransactionButton } from '@/components/shell/add-transaction-button';
import { buttonVariants } from '@/components/ui/button';
import { cn } from '@/components/ui/cn';

/** What the page passes in: the shape getOnboardingProgress returns. */
export interface OnboardingProgress {
  readonly hasAccount: boolean;
  readonly hasIncome: boolean;
  readonly hasExpense: boolean;
}

interface Step {
  readonly id: string;
  readonly label: string;
  readonly hint: string;
  readonly done: boolean;
}

export function isOnboardingComplete(progress: OnboardingProgress): boolean {
  return progress.hasAccount && progress.hasIncome && progress.hasExpense;
}

export function OnboardingChecklist({
  progress,
}: {
  progress: OnboardingProgress;
}) {
  if (isOnboardingComplete(progress)) return null;
  const steps: Step[] = [
    {
      id: 'account',
      label: 'Create an account',
      hint: 'A wallet, a bank account, a card: wherever your money lives.',
      done: progress.hasAccount,
    },
    {
      id: 'income',
      label: 'Add your income',
      hint: 'Your salary or any money coming in.',
      done: progress.hasIncome,
    },
    {
      id: 'expense',
      label: 'Add an expense',
      hint: 'Something you spent on. Then this page starts answering.',
      done: progress.hasExpense,
    },
  ];
  const next = steps.find((step) => !step.done);
  const doneCount = steps.filter((step) => step.done).length;

  return (
    <section
      aria-labelledby="onboarding-title"
      className="flex flex-col gap-4 rounded-xl bg-muted/40 p-4 ring-1 ring-foreground/10"
    >
      <div className="flex flex-col gap-1">
        <h2 id="onboarding-title" className="text-lg font-semibold">
          Let’s get you set up
        </h2>
        <p className="text-sm text-muted-foreground">
          {doneCount} of {steps.length} done. Three quick steps and you’ll see
          where your money goes.
        </p>
      </div>
      <ol className="flex flex-col gap-3">
        {steps.map((step) => (
          <li key={step.id} className="flex items-start gap-3">
            {step.done ? (
              <CheckCircle2Icon
                aria-hidden
                className="mt-0.5 size-5 shrink-0 text-income"
              />
            ) : (
              <CircleIcon
                aria-hidden
                className="mt-0.5 size-5 shrink-0 text-muted-foreground"
              />
            )}
            <div className="flex flex-col">
              <span className={cn('font-medium', step.done && 'line-through')}>
                {step.label}
                <span className="sr-only">
                  {step.done ? ', done' : ', to do'}
                </span>
              </span>
              <span className="text-sm text-muted-foreground">{step.hint}</span>
            </div>
          </li>
        ))}
      </ol>
      {next?.id === 'account' ? (
        <Link
          href="/accounts"
          className={cn(buttonVariants({ size: 'lg' }), 'min-h-11 self-start')}
        >
          Create an account
        </Link>
      ) : next ? (
        <AddTransactionButton
          className="w-auto self-start"
          label={next.id === 'income' ? 'Add your income' : 'Add an expense'}
        />
      ) : null}
    </section>
  );
}
