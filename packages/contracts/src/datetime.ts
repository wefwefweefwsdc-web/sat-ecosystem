/**
 * Pydantic's lax `datetime` in Zod form.
 *
 * Several endpoints declare a bare `datetime | None = None` field with no validator, so the
 * field takes everything pydantic-core's lax datetime accepts. Narrowing it would 422 bodies
 * FastAPI stores happily:
 *
 *   null / absent             -> None
 *   "2026-12-01"              -> midnight; a bare date is a valid datetime in lax mode
 *   "2026-12-01T10:00:00"     -> naive, and written to a TIMESTAMPTZ column as if UTC
 *   "...Z" / "...+05:00"      -> aware
 *   a number                  -> a unix timestamp: seconds, or milliseconds past 2e10
 *
 * The transform hands the route a string Postgres can cast with an offset ALWAYS present:
 * a naive input gets `Z` appended, because asyncpg reads a naive value as UTC while Postgres,
 * given the same text, would read it in the session's TimeZone. Without that `Z` a naive
 * value would land at a different instant on the two servers.
 *
 * This lived inline in ./promoCodes until organizations.py needed the same three fields
 * (`due_date`, `start_date`, `end_date`); it is the identical parser, moved, not rewritten.
 */
import { z } from "zod";

const DATETIME_RE =
  /^(\d{4})-(\d{2})-(\d{2})(?:[ Tt](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d+))?)?)?(?:[Zz]|([+-])(\d{2}):?(\d{2})?)?$/;

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

/** speedate's watershed: anything larger in absolute value is milliseconds, not seconds. */
const MS_WATERSHED = 2e10;

type Parsed = { value: string } | { error: string };

function daysInMonth(year: number, month: number): number {
  const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  if (month === 2 && leap) return 29;
  return DAYS_IN_MONTH[month - 1] ?? 31;
}

/**
 * The `error` strings are speedate's own wording, which Pydantic pastes after
 * "Input should be a valid datetime, " and repeats in `ctx.error`. Only the reasons a client
 * can realistically trigger are spelled out; anything else collapses into the year /
 * extra-characters pair, which is where a random non-date string lands anyway.
 */
export function parseDatetime(raw: string): Parsed {
  // speedate measures the length before it looks at a single character, so "abc" is "too
  // short" rather than "invalid character in year".
  if (raw.length < 10) return { error: "input is too short" };
  const m = DATETIME_RE.exec(raw);
  if (!m) {
    return /^\d{4}-\d{2}-\d{2}/.test(raw)
      ? { error: "unexpected extra characters at the end of the input" }
      : { error: "invalid character in year" };
  }
  const [, y = "", mo = "", d = "", hh = "00", mi = "00", ss = "00", frac, sign, offH, offM = "00"] = m;

  const month = Number(mo);
  if (month < 1 || month > 12) return { error: "month value is outside expected range of 1-12" };
  const max = daysInMonth(Number(y), month);
  const day = Number(d);
  if (day < 1 || day > max) return { error: `day value is outside expected range of 1-${max}` };
  if (Number(hh) > 23) return { error: "hour value is outside expected range of 0-23" };
  if (Number(mi) > 59) return { error: "minute value is outside expected range of 0-59" };
  if (Number(ss) > 59) return { error: "second value is outside expected range of 0-59" };

  // Postgres keeps six fractional digits and Python does too; both drop the rest silently.
  const micros = frac ? `.${frac.slice(0, 6)}` : "";
  const offset = sign ? `${sign}${offH}:${offM}` : "Z";
  return { value: `${y}-${mo}-${d}T${hh}:${mi}:${ss}${micros}${offset}` };
}

export function fromTimestamp(n: number): Parsed {
  const ms = Math.abs(n) > MS_WATERSHED ? n : n * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return { error: "input is too large" };
  return { value: d.toISOString() };
}

const datetimeParsing = (error: string) =>
  ({ pydantic: "datetime_parsing", ctx: { error } }) as const;

/**
 * `datetime | None = None`. Built on `z.unknown()` so the superRefine can reproduce
 * pydantic-core's own error codes, and closed with `.default(null)` because Pydantic does not
 * run field validators over a default — without it an absent key would be reported as a
 * missing field, which is the trap the `PyBool` note in ./common warns about.
 */
export function pyDatetime() {
  return pyDatetimeBase().default(null);
}

/**
 * `pyDatetime()` for a PATCH body read with `exclude_unset`: an absent key stays `undefined`, so
 * the route leaves the column alone, while an explicit `null` clears it. The same split as
 * `pyDateUnset()` below.
 */
export function pyDatetimeUnset() {
  return pyDatetimeBase().optional();
}

function pyDatetimeBase() {
  return z
    .unknown()
    .superRefine((value, ctx) => {
      if (value === undefined || value === null) return;
      const parsed =
        typeof value === "string"
          ? parseDatetime(value)
          : typeof value === "number" && Number.isFinite(value)
            ? fromTimestamp(value)
            : null;
      if (parsed === null) {
        ctx.addIssue({
          code: "custom",
          message: "Input should be a valid datetime",
          params: { pydantic: "datetime_type" },
        });
        return;
      }
      if ("error" in parsed) {
        ctx.addIssue({
          code: "custom",
          message: `Input should be a valid datetime, ${parsed.error}`,
          params: datetimeParsing(parsed.error),
        });
      }
    })
    .transform((value): string | null => {
      if (value === undefined || value === null) return null;
      const parsed = typeof value === "number" ? fromTimestamp(value) : parseDatetime(String(value));
      // Unreachable: superRefine has already rejected anything that does not parse.
      return "value" in parsed ? parsed.value : null;
    });
}

// ---------------------------------------------------------------------------------------------
// date
// ---------------------------------------------------------------------------------------------

/**
 * speedate's `Date::parse_bytes`, error wording included. It measures the length first, so a
 * short string is "too short" rather than a complaint about the character it never read, and
 * it checks the two separators independently of the digits around them.
 */
export function parseDate(raw: string): Parsed {
  if (raw.length < 10) return { error: "input is too short" };
  const head = raw.slice(0, 10);
  if (!/^\d{4}$/.test(head.slice(0, 4))) return { error: "invalid character in year" };
  if (head[4] !== "-") return { error: "invalid date separator, expected `-`" };
  if (!/^\d{2}$/.test(head.slice(5, 7))) return { error: "invalid character in month" };
  if (head[7] !== "-") return { error: "invalid date separator, expected `-`" };
  if (!/^\d{2}$/.test(head.slice(8, 10))) return { error: "invalid character in day" };

  const month = Number(head.slice(5, 7));
  if (month < 1 || month > 12) return { error: "month value is outside expected range of 1-12" };
  const max = daysInMonth(Number(head.slice(0, 4)), month);
  const day = Number(head.slice(8, 10));
  if (day < 1 || day > max) return { error: `day value is outside expected range of 1-${max}` };
  if (raw.length > 10) return { error: "unexpected extra characters at the end of the input" };
  return { value: head };
}

/**
 * What pydantic-core's `DateValidator` does after `Date::parse` has failed: in lax mode it
 * re-reads the input as a *datetime* and accepts it only when the clock reads exactly
 * midnight **and** no offset was written — `"2026-12-01T00:00:00"` is the date, while
 * `"2026-12-01T00:00:00Z"` and `"2026-12-01T09:00:00"` are both `date_from_datetime_inexact`.
 * When the datetime parser fails too, the original *date* error is the one reported.
 */
type DateResult = { value: string } | { error: string } | { inexact: true } | { wrongType: true };

function coerceDate(value: unknown): DateResult {
  if (typeof value === "string") {
    const direct = parseDate(value);
    if ("value" in direct) return direct;

    const m = DATETIME_RE.exec(value);
    if (!m || "error" in parseDatetime(value)) return direct;
    const [, y = "", mo = "", d = "", hh = "00", mi = "00", ss = "00", frac, sign] = m;
    const zeroTime =
      hh === "00" && mi === "00" && ss === "00" && (frac === undefined || Number(frac) === 0);
    const hasOffset = sign !== undefined || /[Zz]$/.test(value);
    return zeroTime && !hasOffset ? { value: `${y}-${mo}-${d}` } : { inexact: true };
  }
  // A JSON number reaches the same fallback as a string: it is read as a unix timestamp and
  // then held to the same "must be exactly midnight" rule.
  if (typeof value === "number" && Number.isFinite(value)) {
    const ts = fromTimestamp(value);
    if ("error" in ts) return { wrongType: true };
    return ts.value.endsWith("T00:00:00.000Z")
      ? { value: ts.value.slice(0, 10) }
      : { inexact: true };
  }
  return { wrongType: true };
}

function refineDate(value: unknown, ctx: z.RefinementCtx): void {
  if (value === undefined || value === null) return;
  const result = coerceDate(value);
  if ("value" in result) return;
  if ("error" in result) {
    ctx.addIssue({
      code: "custom",
      message: `Input should be a valid date, ${result.error}`,
      params: { pydantic: "date_parsing", ctx: { error: result.error } },
    });
    return;
  }
  if ("inexact" in result) {
    ctx.addIssue({
      code: "custom",
      message: "Datetimes provided to dates should have zero time - e.g. be exact dates",
      params: { pydantic: "date_from_datetime_inexact" },
    });
    return;
  }
  ctx.addIssue({
    code: "custom",
    message: "Input should be a valid date",
    params: { pydantic: "date_type" },
  });
}

function pyDateBase() {
  return z.unknown().superRefine(refineDate).transform((value): string | null => {
    if (value === undefined || value === null) return null;
    const result = coerceDate(value);
    // Unreachable: superRefine has already rejected anything that does not coerce.
    return "value" in result ? result.value : null;
  });
}

/** `date | None = None` — an absent key is `None`, the same as an explicit `null`. */
export function pyDate() {
  return pyDateBase().default(null);
}

/**
 * The same field inside a model read with `exclude_unset`, where "absent" and "explicitly
 * null" are different answers: absent must stay `undefined` so the PATCH leaves the column
 * alone, while `null` is a write of SQL NULL.
 */
export function pyDateUnset() {
  return pyDateBase().optional();
}
