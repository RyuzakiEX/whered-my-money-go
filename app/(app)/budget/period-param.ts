// The budget page's month lives in the URL (`?period=2026-11`), so it survives
// a reload and can be shared (docs/architecture/state-and-caching.md).

// Years 2000–2099, the budget schema's range (BUDGET_MESSAGES.periodInvalid):
// `?period=0000-01` would otherwise reach Postgres, which has no year 0.
const PERIOD = /^(20\d{2})-(0[1-9]|1[0-2])$/;

/**
 * `?period=YYYY-MM` as the 1st of that month, or undefined, meaning the
 * user's current month, for anything else. Read leniently, as the
 * dashboard's `?range=` is: a mistyped URL shows this month, not an error.
 */
export function parsePeriodParam(
  value: string | string[] | undefined,
): string | undefined {
  if (typeof value !== 'string' || !PERIOD.test(value)) return undefined;
  return `${value}-01`;
}

/** The URL for a period: `/budget?period=2026-11`. */
export function periodHref(periodStart: string): string {
  return `/budget?period=${periodStart.slice(0, 7)}`;
}
