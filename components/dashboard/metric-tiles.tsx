// The dashboard's four metric tiles (M4-F01): spec §8's Current Balance,
// Monthly Income, Monthly Expenses and Monthly Savings.
//
// Presentational and hook-free: every figure arrives computed (from
// getDashboardSummary, which runs lib/core), and this only formats and lays
// out. No arithmetic happens here
// (docs/architecture/frontend-architecture.md#the-serverclient-boundary).

import { ArrowDownIcon, ArrowRightIcon, ArrowUpIcon } from 'lucide-react';

import { Skeleton } from '@/components/ui/skeleton';
import type { Minor } from '@/lib/core/money/parse';
import { formatMoney } from '@/lib/utils/format-money';

export interface MetricTileData {
  readonly id: string;
  readonly label: string;
  /** The figure, or null when there is nothing to show yet. */
  readonly valueMinor: Minor | null;
  /** Why the figure is a dash; shown in place of a misleading zero. */
  readonly emptyText: string;
  /** Change from last month, or null when there is nothing to compare. */
  readonly deltaMinor: Minor | null;
  /** Shown when deltaMinor is null; omitted for a tile with no comparison. */
  readonly deltaEmptyText?: string;
  /** A plain line under the figure, such as which accounts it counts. */
  readonly caption?: string;
}

function Delta({ minor, currency }: { minor: Minor; currency: string }) {
  // Direction is an arrow AND a sign, never colour alone: the text stays the
  // muted foreground, so it reads the same in greyscale and to colour-blind
  // users, and "up" carries no judgement (more income is good, more
  // spending is not).
  const Icon =
    minor > 0 ? ArrowUpIcon : minor < 0 ? ArrowDownIcon : ArrowRightIcon;
  const words = minor > 0 ? 'Up' : minor < 0 ? 'Down' : 'No change';
  const amount = formatMoney(minor, currency, { signDisplay: 'never' });
  return (
    <p className="flex items-center gap-1 text-sm text-muted-foreground">
      <Icon aria-hidden className="size-4 shrink-0" />
      <span aria-hidden className="tabular-nums">
        {formatMoney(minor, currency, { signDisplay: 'always' })}
      </span>
      <span aria-hidden>vs last month</span>
      <span className="sr-only">
        {minor === 0
          ? `${words} from last month`
          : `${words} ${amount} from last month`}
      </span>
    </p>
  );
}

function Tile({ tile, currency }: { tile: MetricTileData; currency: string }) {
  const titleId = `tile-${tile.id}`;
  return (
    <section
      aria-labelledby={titleId}
      className="flex min-h-32 flex-col gap-1 rounded-xl p-4 ring-1 ring-foreground/10"
    >
      <h2 id={titleId} className="text-sm font-medium text-muted-foreground">
        {tile.label}
      </h2>
      {tile.valueMinor === null ? (
        <>
          <p className="text-2xl font-semibold" aria-hidden>
            —
          </p>
          <p className="text-sm text-muted-foreground">{tile.emptyText}</p>
        </>
      ) : (
        <>
          <p
            className="text-2xl font-semibold tabular-nums break-all"
            data-testid={`${tile.id}-figure`}
          >
            {formatMoney(tile.valueMinor, currency)}
          </p>
          {tile.deltaMinor !== null ? (
            <Delta minor={tile.deltaMinor} currency={currency} />
          ) : tile.deltaEmptyText ? (
            <p className="text-sm text-muted-foreground">
              {tile.deltaEmptyText}
            </p>
          ) : null}
          {tile.caption ? (
            <p className="text-sm text-muted-foreground">{tile.caption}</p>
          ) : null}
        </>
      )}
    </section>
  );
}

export function MetricTiles({
  tiles,
  currency,
}: {
  tiles: readonly MetricTileData[];
  currency: string;
}) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {tiles.map((tile) => (
        <Tile key={tile.id} tile={tile} currency={currency} />
      ))}
    </div>
  );
}

/** The tiles' loading state: the same boxes at the same heights. */
export function MetricTilesSkeleton() {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      {[0, 1, 2, 3].map((key) => (
        <div
          key={key}
          className="flex min-h-32 flex-col gap-2 rounded-xl p-4 ring-1 ring-foreground/10"
        >
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-5 w-36" />
        </div>
      ))}
    </div>
  );
}
