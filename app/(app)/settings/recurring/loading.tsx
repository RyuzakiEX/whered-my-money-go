// Skeleton for the recurring page (M8-F04): the same boxes, at the same sizes, as
// the loaded page, so nothing shifts when the list arrives.

import { Skeleton } from '@/components/ui/skeleton';

export default function RecurringLoading() {
  return (
    <div
      className="mx-auto flex w-full max-w-3xl flex-col gap-6"
      aria-busy="true"
    >
      <span className="sr-only" role="status">
        Loading your recurring transactions…
      </span>
      <Skeleton className="h-8 w-32" />
      {[0, 1, 2].map((key) => (
        <Skeleton key={key} className="h-40 w-full rounded-xl" />
      ))}
    </div>
  );
}
