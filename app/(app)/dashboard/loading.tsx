// Skeleton for the dashboard (M4-F01): the same boxes, at the same sizes, as
// the loaded page, so nothing shifts when the figures arrive.

import { MetricTilesSkeleton } from '@/components/dashboard/metric-tiles';
import { Skeleton } from '@/components/ui/skeleton';

export default function DashboardLoading() {
  return (
    <div
      className="mx-auto flex w-full max-w-5xl flex-col gap-6"
      aria-busy="true"
    >
      <span className="sr-only" role="status">
        Loading your dashboard…
      </span>
      <Skeleton className="h-8 w-36" />
      <MetricTilesSkeleton />
      <div className="flex flex-col gap-4 rounded-xl p-4 ring-1 ring-foreground/10">
        <Skeleton className="h-7 w-28" />
        <div className="flex flex-wrap gap-2">
          {[0, 1, 2, 3, 4].map((key) => (
            <Skeleton key={key} className="h-11 w-28 rounded-full" />
          ))}
        </div>
        <Skeleton className="h-64 w-full" />
        <Skeleton className="h-11 w-32" />
      </div>
    </div>
  );
}
