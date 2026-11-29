/**
 * Tashkent wall time, for the admin forms and tables that deal in promo-code windows.
 *
 * An admin in Tashkent means Tashkent when they type "23:59", wherever their laptop's clock
 * happens to be set, and the server reports its months in Tashkent too — so these never consult
 * the browser's own zone.
 *
 * Uzbekistan has kept UTC+5 all year since 1992 (no DST), so the conversions are a fixed offset
 * rather than a round trip through `Intl`; only the human-readable formatting goes through it.
 */

export const TASHKENT_TZ = 'Asia/Tashkent';
export const TASHKENT_OFFSET = '+05:00';

const OFFSET_MS = 5 * 3_600_000;
const DAY_MS = 86_400_000;

function toMs(value: string | number | Date): number {
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.getTime();
  return Date.parse(value);
}

/**
 * An instant as the value a `datetime-local` input holds in Tashkent: `YYYY-MM-DDTHH:mm`.
 * `2026-10-24T18:59:00Z` → `2026-10-24T23:59`. Empty for null or an unparseable value, which is
 * also what an empty input holds.
 */
export function toTashkentLocal(iso: string | null | undefined): string {
  if (!iso) return '';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '';
  return new Date(ms + OFFSET_MS).toISOString().slice(0, 16);
}

/**
 * A `datetime-local` value read as Tashkent wall time, with the offset spelled out so the server
 * stores the instant that was meant: `2026-10-24T23:59` → `2026-10-24T23:59:00+05:00`. Seconds
 * are kept if the input had them. Null for an empty or malformed value — the form sends that as
 * "no date".
 */
export function fromTashkentLocal(local: string | null | undefined): string | null {
  if (!local) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/.exec(local.trim());
  if (!m) return null;
  return m[1] + 'T' + m[2] + ':' + m[3] + ':' + (m[4] ?? '00') + TASHKENT_OFFSET;
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: TASHKENT_TZ,
});

const DATE_TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
  timeZone: TASHKENT_TZ,
});

/**
 * `24 Oct 2026, 23:59` in Tashkent (or `24 Oct 2026` with `time: false`). A dash for null or an
 * unparseable value, so a table cell never has to test first.
 */
export function formatTashkent(
  iso: string | null | undefined,
  opts: { time?: boolean } = {},
): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return '—';
  return (opts.time === false ? DATE_FORMAT : DATE_TIME_FORMAT).format(ms);
}

/** The Tashkent calendar day an instant falls on, as a day number since the epoch. */
function tashkentDay(ms: number): number {
  return Math.floor((ms + OFFSET_MS) / DAY_MS);
}

/**
 * Whole Tashkent calendar days from today to the day `iso` falls on: 0 when it ends today, 1
 * tomorrow, negative once the date is behind us. Calendar days rather than 24-hour blocks, so a
 * code that ends at 23:59 thirty days from now says 30 all day long. Null for no end date.
 *
 * It says nothing about the hour: a code that ended at 09:00 today is still 0. Whether it has
 * ended is `isPast`.
 */
export function daysLeft(
  iso: string | null | undefined,
  now: string | number | Date = Date.now(),
): number | null {
  if (!iso) return null;
  const end = Date.parse(iso);
  if (Number.isNaN(end)) return null;
  return tashkentDay(end) - tashkentDay(toMs(now));
}

/** Has this instant already passed? False for null — no end date never ends. */
export function isPast(
  iso: string | null | undefined,
  now: string | number | Date = Date.now(),
): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  return !Number.isNaN(ms) && ms <= toMs(now);
}

/** Now, as a `datetime-local` value in Tashkent — for an input's `min`. */
export function nowTashkentLocal(now: string | number | Date = Date.now()): string {
  return new Date(toMs(now) + OFFSET_MS).toISOString().slice(0, 16);
}

/** A new code's end date: thirty days from today, at 23:59 Tashkent, as a `datetime-local` value. */
export function defaultEndLocal(now: string | number | Date = Date.now()): string {
  const day = new Date(toMs(now) + OFFSET_MS + 30 * DAY_MS).toISOString().slice(0, 10);
  return day + 'T23:59';
}

/** Today's Tashkent calendar date, `YYYY-MM-DD` — what a `date` input holds. */
export function todayTashkentDate(now: string | number | Date = Date.now()): string {
  return new Date(toMs(now) + OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * A `YYYY-MM-DD` date moved by whole calendar months, held to the last day of a shorter month:
 * 31 Jan + 1 → 28 Feb (29 in a leap year), 30 Nov + 3 → 28 Feb. Negative `months` go back.
 * Empty for a malformed date, which is also what an empty input holds.
 */
export function addMonthsDate(date: string, months: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return '';
  const year = Number(m[1]);
  const month = Number(m[2]) - 1 + months;
  const day = Number(m[3]);
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

/** A `YYYY-MM-DD` date moved by whole days. Empty for a malformed date. */
export function addDaysDate(date: string, days: number): string {
  const ms = Date.parse(date + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(ms)) return '';
  return new Date(ms + days * DAY_MS).toISOString().slice(0, 10);
}

/** Whole days from one `YYYY-MM-DD` date to another; null if either is malformed. */
export function daysBetweenDates(from: string, to: string): number | null {
  const a = Date.parse(from + 'T00:00:00Z');
  const b = Date.parse(to + 'T00:00:00Z');
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / DAY_MS);
}
