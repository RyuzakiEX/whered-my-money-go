// The user's "today": the calendar date it is in their profile timezone now
// (docs/domain/recurrence.md#the-timezone-rule). Never the server's date, and
// never UTC's: at 01:00 in Manila it is still yesterday in UTC.
//
// The clock is read here, at the edge, and the date handed inward. lib/core
// never reads a clock; it is given `today`.

const formatters = new Map<string, Intl.DateTimeFormat>();

/** `YYYY-MM-DD` in `timeZone` at `now` (default: this moment). */
export function todayIn(timeZone: string, now: Date = new Date()): string {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    // en-CA formats a date as YYYY-MM-DD; formatToParts keeps it from
    // depending on that, in case a runtime's locale data differs.
    formatter = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    formatters.set(timeZone, formatter);
  }
  const parts = formatter.formatToParts(now);
  const part = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? '';
  return `${part('year')}-${part('month')}-${part('day')}`;
}
