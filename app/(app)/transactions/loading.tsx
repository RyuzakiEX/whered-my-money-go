// Skeleton for the transactions list (M3-F02): a heading and two days of
// rows at the loaded sizes, so nothing shifts when the data arrives.

import { Skeleton } from '@/components/ui/skeleton';

export default function TransactionsLoading() {
  return (
    <div
      className="mx-auto flex w-full max-w-3xl flex-col gap-6"
      aria-busy="true"
    >
      <span className="sr-only" role="status">
        Loading your transactions…
      </span>
      <Skeleton className="h-8 w-40" />
      {[3, 2].map((rows, day) => (
        <div key={day} className="flex flex-col gap-2">
          <Skeleton className="h-5 w-32" />
          {Array.from({ length: rows }, (_, key) => (
            <Skeleton key={key} className="h-14 w-full" />
          ))}
        </div>
      ))}
    </div>
  );
}
