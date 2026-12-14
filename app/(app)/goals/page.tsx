// The goals page (M6-F01): answers spec §31 Q8, "How close am I to my savings
// goals?", and Q9, "When will I reach them?". A Server Component. Every figure
// comes from listGoals (lib/core on the server) and arrives computed;
// components only format and lay out.

import type { Metadata } from 'next';
import { redirect } from 'next/navigation';

import { GoalCard } from '@/components/goals/goal-card';
import type { GoalListItem } from '@/lib/core/types';
import { listGoals } from '@/lib/server/queries/goals';

export const metadata: Metadata = { title: 'Goals' };

const SECTION = 'flex flex-col gap-3 rounded-xl p-4 ring-1 ring-foreground/10';

export default async function GoalsPage() {
  const view = await listGoals();
  if (!view) redirect('/auth/signout');

  // Reached and archived goals are history: kept, but folded away so the
  // goals still in progress lead.
  const inProgress = view.items.filter(
    (i) => i.goal.status === 'active' || i.goal.status === 'paused',
  );
  const reached = view.items.filter((i) => i.goal.status === 'achieved');
  const archived = view.items.filter((i) => i.goal.status === 'archived');

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 tabIndex={-1} className="text-2xl font-semibold outline-none">
          Goals
        </h1>
      </div>

      {view.items.length === 0 ? (
        <section aria-labelledby="empty-title" className={SECTION}>
          <h2 id="empty-title" className="text-lg font-semibold">
            No goals yet
          </h2>
          <p className="text-muted-foreground">
            A trip, a laptop, a rainy-day fund: name it, give it a number, and
            we’ll show how close you are and when you’ll get there.
          </p>
        </section>
      ) : null}

      {inProgress.length > 0 ? (
        <GoalList title="In progress" id="in-progress" items={inProgress} />
      ) : null}
      {reached.length > 0 ? (
        <FoldedGoals title="Reached" id="reached" items={reached} />
      ) : null}
      {archived.length > 0 ? (
        <FoldedGoals title="Archived" id="archived" items={archived} />
      ) : null}
    </div>
  );
}

function GoalList({
  title,
  id,
  items,
}: {
  title: string;
  id: string;
  items: readonly GoalListItem[];
}) {
  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
      <h2 id={`${id}-title`} className="text-lg font-semibold">
        {title}
      </h2>
      <ul aria-labelledby={`${id}-title`} className="flex flex-col gap-3">
        {items.map((item) => (
          <GoalCard key={item.goal.id} item={item} />
        ))}
      </ul>
    </section>
  );
}

/** Collapsed by default; a native disclosure, keyboard-operable as it is. */
function FoldedGoals({
  title,
  id,
  items,
}: {
  title: string;
  id: string;
  items: readonly GoalListItem[];
}) {
  return (
    <details className="group flex flex-col gap-3">
      <summary
        id={`${id}-title`}
        className="flex min-h-11 cursor-pointer items-center text-lg font-semibold"
      >
        {title} ({items.length})
      </summary>
      <ul aria-labelledby={`${id}-title`} className="mt-3 flex flex-col gap-3">
        {items.map((item) => (
          <GoalCard key={item.goal.id} item={item} />
        ))}
      </ul>
    </details>
  );
}
