/**
 * IANA time zone validation, shared by every schema that accepts a zone.
 *
 * Not `Intl.supportedValuesOf('timeZone')`: that list is ICU's canonical set,
 * which differs between runtimes (Node 22 lists `Asia/Calcutta` but not
 * `Asia/Kolkata`, and omits `UTC`), so a browser and the server would
 * disagree. Not `Intl.DateTimeFormat` alone either: it accepts offsets such as
 * `+08:00`, and an offset is not a zone — it does not survive DST or a
 * legislative change (docs/architecture/data-model.md#profiles).
 */

/** An IANA name: letters first, `/`-separated segments, no offset prefix. */
const IANA_SHAPE = /^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/;

/** `GMT+8`, `UTC-05`: offsets dressed as names. `Etc/GMT+8` is a real zone. */
const OFFSET_NAME = /^(?:GMT|UTC)[+-]\d/i;

/**
 * The canonical spelling of an IANA zone (`asia/manila` → `Asia/Manila`), or
 * `null` when the value is not a zone this runtime knows.
 */
export function canonicalTimeZone(value: string): string | null {
  if (!IANA_SHAPE.test(value) || OFFSET_NAME.test(value)) return null;
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: value,
    }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

/** The profiles.timezone column default. */
export const DEFAULT_TIME_ZONE = 'Asia/Manila';

/**
 * A stored zone, ready to work out the user's today: unchanged when this
 * runtime's ICU knows it, else the column default.
 *
 * The database admits names in pg_timezone_names (profiles_timezone_known),
 * and that list is not ICU's: the trigger refuses `Factory`, the one name
 * Node 22's ICU rejects, but the database's tzdata can be newer than the
 * runtime's ICU. A zone ICU throws on would fail every page that works out the
 * user's today, Settings included, so the user could not even fix it. It is
 * unusable, so it reads as the default, as profiles_timezone_known's migration
 * did with such rows; Settings then shows the default, and saving it stores
 * the default. A known zone is returned as stored, not canonicalised, so
 * Settings shows what the user saved.
 */
export function usableTimeZone(stored: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: stored });
    return stored;
  } catch {
    return DEFAULT_TIME_ZONE;
  }
}

/**
 * Modern IANA names that older ICU data (Node 22's included) leaves out of
 * Intl.supportedValuesOf, listing only the legacy alias — yet accepts.
 * Checked against Node 22.22 in M1-F05's code review.
 */
const MODERN_NAMES = [
  'UTC',
  'Asia/Kolkata',
  'Asia/Kathmandu',
  'Asia/Yangon',
  'Asia/Ho_Chi_Minh',
  'Europe/Kyiv',
  'America/Nuuk',
  'Pacific/Kanton',
  'America/Argentina/Buenos_Aires',
] as const;

/**
 * Suggestions for a timezone picker: the saved zone first, then UTC and the
 * modern names above, then everything this runtime lists. Only names the
 * schema accepts, each once.
 */
export function timeZoneOptions(saved: string): string[] {
  const candidates = [
    saved,
    ...MODERN_NAMES,
    ...Intl.supportedValuesOf('timeZone'),
  ];
  return Array.from(new Set(candidates)).filter(
    (zone) => canonicalTimeZone(zone) !== null,
  );
}
