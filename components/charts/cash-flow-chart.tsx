'use client';

// Income vs expenses over the selected range (M4-F02). The series arrives
// computed by lib/core (cashFlowSeries, M4-B02) — buckets and range totals —
// and this only draws it. No aggregation happens here.

import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import type { CashFlowSeries } from '@/lib/core/aggregates/cashflow';
import { formatBucketLabel } from '@/lib/utils/format-date';
import { formatMoney, formatMoneyAxis } from '@/lib/utils/format-money';

import { ChartContainer } from './chart-container';
import { chartColors } from './chart-theme';
import { useReducedMotion } from './use-reduced-motion';

export function CashFlowChart({
  series,
  currency,
  rangeLabel,
}: {
  series: CashFlowSeries;
  currency: string;
  /** "This month", "Last 3 months"…: what the summary sentence names. */
  rangeLabel: string;
}) {
  const reduceMotion = useReducedMotion();
  const { totals } = series;

  if (totals.incomeMinor === 0 && totals.expensesMinor === 0) {
    return (
      <p className="rounded-lg border border-dashed p-6 text-muted-foreground">
        No income or expenses recorded for {rangeLabel.toLowerCase()} yet. Once
        you add some, you’ll see money coming in against money going out.
      </p>
    );
  }

  const data = series.buckets.map((bucket) => ({
    label: formatBucketLabel(bucket.start, bucket.end, series.granularity),
    income: bucket.incomeMinor,
    expenses: bucket.expensesMinor,
    net: bucket.netMinor,
  }));
  const money = (minor: number) => formatMoney(minor, currency);
  const summary =
    `Cash flow, ${rangeLabel.toLowerCase()}: income ${money(totals.incomeMinor)}, ` +
    `expenses ${money(totals.expensesMinor)}`;

  return (
    <ChartContainer
      label={summary}
      className="h-64"
      table={
        <table className="w-full text-sm">
          <caption className="sr-only">{summary}</caption>
          <thead>
            <tr className="border-b text-left text-muted-foreground">
              <th scope="col" className="py-2 pr-4 font-medium">
                Period
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                Income
              </th>
              <th scope="col" className="py-2 pr-4 text-right font-medium">
                Expenses
              </th>
              <th scope="col" className="py-2 text-right font-medium">
                Net
              </th>
            </tr>
          </thead>
          <tbody className="tabular-nums">
            {data.map((row) => (
              <tr key={row.label} className="border-b last:border-0">
                <th scope="row" className="py-2 pr-4 text-left font-normal">
                  {row.label}
                </th>
                <td className="py-2 pr-4 text-right">{money(row.income)}</td>
                <td className="py-2 pr-4 text-right">{money(row.expenses)}</td>
                <td className="py-2 text-right">{money(row.net)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot className="tabular-nums font-medium">
            <tr>
              <th scope="row" className="py-2 pr-4 text-left">
                Total
              </th>
              <td className="py-2 pr-4 text-right">
                {money(totals.incomeMinor)}
              </td>
              <td className="py-2 pr-4 text-right">
                {money(totals.expensesMinor)}
              </td>
              <td className="py-2 text-right">{money(totals.netMinor)}</td>
            </tr>
          </tfoot>
        </table>
      }
    >
      {/* The chart is one image (the container's role="img"); its numbers
          are the table. accessibilityLayer off, so the SVG adds no tab stop
          or role of its own inside the image. */}
      <ResponsiveContainer width="100%" height="100%">
        <BarChart
          data={data}
          accessibilityLayer={false}
          margin={{ left: 0, right: 8 }}
        >
          <CartesianGrid vertical={false} stroke={chartColors.grid} />
          <XAxis
            dataKey="label"
            tick={{ fill: chartColors.axis, fontSize: 12 }}
            tickLine={false}
            axisLine={false}
            minTickGap={16}
          />
          <YAxis
            tickFormatter={(minor: number) => formatMoneyAxis(minor, currency)}
            tick={{ fill: chartColors.axis, fontSize: 12 }}
            tickLine={false}
            axisLine={false}
            width={56}
          />
          <Tooltip
            formatter={(value, name) => [
              money(Number(value)),
              name === 'income' ? 'Income' : 'Expenses',
            ]}
            contentStyle={{
              background: 'var(--color-popover)',
              color: 'var(--color-popover-foreground)',
              border: '1px solid var(--color-border)',
              borderRadius: 8,
            }}
            cursor={{ fill: 'var(--color-muted)' }}
          />
          <Bar
            dataKey="income"
            name="income"
            fill={chartColors.income}
            radius={[4, 4, 0, 0]}
            isAnimationActive={!reduceMotion}
          />
          <Bar
            dataKey="expenses"
            name="expenses"
            fill={chartColors.expense}
            radius={[4, 4, 0, 0]}
            isAnimationActive={!reduceMotion}
          />
        </BarChart>
      </ResponsiveContainer>
    </ChartContainer>
  );
}
