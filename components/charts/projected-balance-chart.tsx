'use client';

// The timeline's balance line (M8-F03). The points arrive computed by lib/core
// (balanceSeries), the first one below zero already marked; this draws them.

import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceDot,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { fromDayNumber } from '@/lib/core/dates/calendar-date';
import type { BalancePoint } from '@/lib/core/timeline';
import { formatCalendarDate, formatMonthDay } from '@/lib/utils/format-date';
import { formatMoney, formatMoneyAxis } from '@/lib/utils/format-money';

import { ChartContainer } from './chart-container';
import { chartColors } from './chart-theme';
import { useReducedMotion } from './use-reduced-motion';

const pointName = (point: BalancePoint) =>
  point.kind === 'now' ? 'Now' : formatCalendarDate(point.date);

export function ProjectedBalanceChart({
  points,
  currency,
  filtered,
}: {
  points: readonly BalancePoint[];
  currency: string;
  /** The points leave something out, and the chart has to say so. */
  filtered: boolean;
}) {
  const reduceMotion = useReducedMotion();
  const first = points[0];
  const last = points.at(-1);
  if (!first || !last) return null;

  const title = filtered ? 'Filtered balance' : 'Projected balance';
  const money = (minor: number) => formatMoney(minor, currency);
  const shortfall = points.find((point) => point.isShortfall);
  const summary =
    `${title}: ${money(first.balanceMinor)} now, ` +
    `${money(last.balanceMinor)} on ${formatCalendarDate(last.date)}. ` +
    (shortfall === undefined
      ? 'It stays at or above zero.'
      : shortfall.kind === 'now'
        ? 'It is below zero now.'
        : `It first goes below zero on ${formatCalendarDate(shortfall.date)}.`);

  return (
    <section className="flex flex-col gap-2">
      <h2 className="font-semibold">{title}</h2>
      <ChartContainer
        label={summary}
        className="h-48"
        table={
          <table className="w-full text-sm">
            <caption className="sr-only">{summary}</caption>
            <thead>
              <tr className="border-b text-left text-muted-foreground">
                <th scope="col" className="py-2 pr-4 font-medium">
                  Date
                </th>
                <th scope="col" className="py-2 text-right font-medium">
                  {title}
                </th>
              </tr>
            </thead>
            <tbody className="tabular-nums">
              {points.map((point) => (
                <tr
                  key={`${point.kind}-${point.date}`}
                  className="border-b last:border-0"
                >
                  <th scope="row" className="py-2 pr-4 text-left font-normal">
                    {pointName(point)}
                  </th>
                  <td className="py-2 text-right">
                    {money(point.balanceMinor)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        }
      >
        {/* One image, as in cash-flow-chart.tsx: no tab stop of its own. */}
        <ResponsiveContainer width="100%" height="100%">
          <LineChart
            data={[...points]}
            accessibilityLayer={false}
            margin={{ top: 8, left: 0, right: 12 }}
          >
            <CartesianGrid vertical={false} stroke={chartColors.grid} />
            <XAxis
              dataKey="dayNumber"
              type="number"
              domain={['dataMin', 'dataMax']}
              allowDecimals={false}
              tickFormatter={(day: number) =>
                formatMonthDay(fromDayNumber(day))
              }
              tick={{ fill: chartColors.axis, fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              minTickGap={24}
            />
            <YAxis
              // Round steps of 1, 2 or 5, so no label is a rounded figure.
              domain={['auto', 'auto']}
              niceTicks="snap125"
              tickFormatter={(minor: number) =>
                formatMoneyAxis(minor, currency)
              }
              tick={{ fill: chartColors.axis, fontSize: 12 }}
              tickLine={false}
              axisLine={false}
              width={56}
            />
            <Tooltip
              formatter={(value) => [money(Number(value)), title]}
              labelFormatter={(day) =>
                formatCalendarDate(fromDayNumber(Number(day)))
              }
              contentStyle={{
                background: 'var(--color-popover)',
                color: 'var(--color-popover-foreground)',
                border: '1px solid var(--color-border)',
                borderRadius: 8,
              }}
              itemStyle={{ color: 'var(--color-popover-foreground)' }}
            />
            {/* The line that matters, so the axis always reaches it. */}
            <ReferenceLine
              y={0}
              ifOverflow="extendDomain"
              stroke={chartColors.axis}
              strokeDasharray="4 4"
            />
            {/* A balance holds until the next event, so the line steps. */}
            <Line
              type="stepAfter"
              dataKey="balanceMinor"
              stroke={chartColors.balance}
              strokeWidth={2}
              dot={false}
              isAnimationActive={!reduceMotion}
            />
            {shortfall ? (
              <ReferenceDot
                x={shortfall.dayNumber}
                y={shortfall.balanceMinor}
                r={6}
                fill={chartColors.shortfall}
                stroke="var(--color-background)"
                strokeWidth={2}
              />
            ) : null}
          </LineChart>
        </ResponsiveContainer>
      </ChartContainer>
    </section>
  );
}
