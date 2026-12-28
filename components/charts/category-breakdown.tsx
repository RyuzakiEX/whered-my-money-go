'use client';

// Spending by category for the period (M4-F03): spec §31 Q4, "Where did my
// money go?". Amounts and shares arrive computed (categoryBreakdown, M4-B02):
// shares are basis points allocated by largest remainder, so the legend's
// percentages sum to exactly 100.00%. This only draws and links.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';

import type {
  BreakdownSlice,
  CategoryBreakdown as Breakdown,
} from '@/lib/core/aggregates/breakdown';
import { formatMoney } from '@/lib/utils/format-money';
import { formatShareBps } from '@/lib/utils/format-share';

import { ChartContainer } from './chart-container';
import { chartColors } from './chart-theme';
import { useReducedMotion } from './use-reduced-motion';

const UNCATEGORISED = 'Uncategorised';

function nameOf(slice: BreakdownSlice): string {
  return slice.kind === 'category' ? slice.category.name : UNCATEGORISED;
}

/** The transactions list filtered to the slice's category and period. */
function hrefOf(slice: BreakdownSlice): string | null {
  // The list filters by category id only; uncategorised has no filter yet.
  return slice.kind === 'category'
    ? `/transactions?category=${slice.category.id}&range=this-month`
    : null;
}

export function CategoryBreakdown({
  breakdown,
  currency,
  periodLabel,
}: {
  breakdown: Breakdown;
  currency: string;
  /** "This month": what the summary sentence names. */
  periodLabel: string;
}) {
  const router = useRouter();
  const reduceMotion = useReducedMotion();
  const { slices, totalMinor } = breakdown;

  if (slices.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-6 text-muted-foreground">
        No spending recorded {periodLabel.toLowerCase()} yet. Your wallet is
        enjoying the quiet. When you add an expense, you’ll see where it went.
      </p>
    );
  }

  const money = (minor: number) => formatMoney(minor, currency);
  const data = slices.map((slice) => ({
    key: slice.kind === 'category' ? slice.category.id : 'uncategorised',
    name: nameOf(slice),
    amount: slice.amountMinor,
    share: formatShareBps(slice.shareBps),
    fill: slice.kind === 'category' ? slice.category.color : chartColors.axis,
    href: hrefOf(slice),
  }));
  const [largest] = data;
  const summary =
    `Spending by category, ${periodLabel.toLowerCase()}: ${money(totalMinor)} in total` +
    (largest ? `; the largest is ${largest.name}, ${largest.share}` : '');

  return (
    <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)] md:items-start lg:grid-cols-1">
      <ChartContainer
        label={summary}
        className="mx-auto aspect-square w-full max-w-56"
        table={
          <table className="w-full text-sm">
            <caption className="sr-only">{summary}</caption>
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th scope="col" className="py-2 pr-4 font-medium">
                  Category
                </th>
                <th scope="col" className="py-2 pr-4 text-right font-medium">
                  Amount
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  Share
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {data.map((row) => (
                <tr key={row.key} className="border-b last:border-0">
                  <th scope="row" className="py-2 pr-4 text-left font-normal">
                    {row.name}
                  </th>
                  <td className="py-2 pr-4 text-right">{money(row.amount)}</td>
                  <td className="py-2 text-right">{row.share}</td>
                </tr>
              ))}
            </tbody>
            <tfoot className="tabular-nums font-medium">
              <tr>
                <th scope="row" className="py-2 pr-4 text-left">
                  Total
                </th>
                <td className="py-2 pr-4 text-right">{money(totalMinor)}</td>
                <td className="py-2 text-right">{formatShareBps(10_000)}</td>
              </tr>
            </tfoot>
          </table>
        }
      >
        <ResponsiveContainer width="100%" height="100%">
          <PieChart accessibilityLayer={false}>
            <Pie
              data={data}
              dataKey="amount"
              nameKey="name"
              innerRadius="58%"
              outerRadius="100%"
              paddingAngle={data.length > 1 ? 1 : 0}
              stroke="var(--color-card)"
              isAnimationActive={!reduceMotion}
              // A pointer shortcut only: the legend's links are the
              // keyboard and screen-reader path to the same place.
              onClick={(_, index) => {
                const href = data[index]?.href;
                if (href) router.push(href);
              }}
              className="cursor-pointer"
            />
            <Tooltip
              formatter={(value, name) => [money(Number(value)), String(name)]}
              contentStyle={{
                background: 'var(--color-popover)',
                color: 'var(--color-popover-foreground)',
                border: '1px solid var(--color-border)',
                borderRadius: 8,
              }}
            />
          </PieChart>
        </ResponsiveContainer>
      </ChartContainer>

      <ul aria-label="Categories" className="flex flex-col divide-y">
        {data.map((row) => {
          const content = (
            <>
              {/* Sized by its content: the figures drop to a second line
                  only when the name does not fit beside them. */}
              <span className="flex max-w-full min-w-0 flex-auto items-center gap-3">
                <span
                  aria-hidden
                  className="size-3 shrink-0 rounded-full"
                  style={{ background: row.fill }}
                />
                <span className="truncate">{row.name}</span>
              </span>
              <span className="ml-auto flex shrink-0 gap-3 tabular-nums">
                <span>{money(row.amount)}</span>
                <span className="w-16 text-right text-muted-foreground">
                  {row.share}
                </span>
              </span>
            </>
          );
          return (
            <li key={row.key}>
              {row.href ? (
                <Link
                  href={row.href}
                  className="flex min-h-11 flex-wrap items-center gap-x-3 rounded-md px-1 hover:bg-muted"
                >
                  {content}
                  <span className="sr-only">, view these transactions</span>
                </Link>
              ) : (
                <div className="flex min-h-11 flex-wrap items-center gap-x-3 px-1">
                  {content}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
