// Skeleton for the budget page (M5-F01): the same boxes, at the same sizes,
// as the loaded page, so nothing shifts when the figures arrive.

import { Skeleton } from '@/components/ui/skeleton';

export default function BudgetLoading() {
  return (
    <div
      className="mx-auto flex w-full max-w-3xl flex-col gap-6"
      aria-busy="true"
    >
      <span className="sr-only" role="status">
        Loading your budgets…
      </span>
      <Skeleton className="h-8 w-28" />
      <div className="flex items-center gap-3">
        <Skeleton className="size-11 rounded-full" />
        <Skeleton className="h-6 w-36" />
        <Skeleton className="size-11 rounded-full" />
      </div>
      {[0, 1, 2, 3].map((key) => (
        <Skeleton key={key} className="h-28 w-full rounded-xl" />
      ))}
      <Skeleton className="h-14 w-full rounded-xl" />
    </div>
  );
}
