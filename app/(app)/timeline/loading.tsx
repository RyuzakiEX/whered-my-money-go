// Skeleton for the timeline page (M8-F01): the heading, today's row and a few
// days, about where the loaded page puts them.

import { Skeleton } from '@/components/ui/skeleton';

export default function TimelineLoading() {
  return (
    <div
      className="mx-auto flex w-full max-w-3xl flex-col gap-6"
      aria-busy="true"
    >
      <span className="sr-only" role="status">
        Loading your timeline…
      </span>
      <div className="flex flex-col gap-1">
        <Skeleton className="h-8 w-32" />
        <Skeleton className="h-6 w-full max-w-md" />
      </div>
      <div className="ml-1.5 flex flex-col gap-6 border-l pl-5">
        <Skeleton className="h-6 w-full" />
        {[0, 1, 2, 3].map((key) => (
          <Skeleton key={key} className="h-20 w-full" />
        ))}
      </div>
    </div>
  );
}
