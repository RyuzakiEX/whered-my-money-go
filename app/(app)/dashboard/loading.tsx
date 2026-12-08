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
    </div>
  );
}
