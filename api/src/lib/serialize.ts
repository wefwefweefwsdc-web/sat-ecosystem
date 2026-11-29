/**
 * Pydantic v2 renders tz-aware UTC datetimes as `2026-09-12T08:41:35.123456Z`
 * (microseconds kept, trailing `.000000` dropped, `Z` for UTC). postgres.js hands us the
 * raw text `2026-09-12 08:41:35.123456+00`, so we can reproduce Pydantic's output exactly
 * without going through a millisecond-precision Date.
 */
const PG_TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:([+-]\d{2})(?::?(\d{2}))?|Z)?$/;

export function iso(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : pydanticFromDate(value);

  const m = PG_TIMESTAMP.exec(value.trim());
  if (!m) {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : pydanticFromDate(d);
  }
  const [, date, time, fracRaw, offH, offM] = m;
  const frac = fracRaw ? fracRaw.padEnd(6, "0") : "";
  const isUtc = !offH || (Number(offH) === 0 && (!offM || Number(offM) === 0));
  if (isUtc) return `${date}T${time}${frac && Number(frac) !== 0 ? "." + frac : ""}Z`;

  // Non-UTC session timezone: shift to UTC through Date (millisecond precision) and keep the micros.
  const d = new Date(`${date}T${time}${offH}:${offM ?? "00"}`);
  const micros = frac ? frac.slice(3) : "000";
  return pydanticFromDate(d).replace(/(\.\d{3})?Z$/, (_, ms: string | undefined) => {
    const millis = ms ? ms.slice(1) : "000";
    const full = millis + micros;
    return Number(full) === 0 ? "Z" : `.${full}Z`;
  });
}

function pydanticFromDate(d: Date): string {
  const s = d.toISOString(); // 2026-09-12T08:41:35.123Z
  return s.endsWith(".000Z") ? s.slice(0, -5) + "Z" : s.slice(0, -1) + "000Z";
}

/** Python's random.choices(ascii_uppercase + digits, k=8) — see models/user.py */
export function generatePersonalCode(): string {
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
  const buf = new Uint8Array(8);
  crypto.getRandomValues(buf);
  let out = "";
  for (const b of buf) out += chars[b % chars.length];
  return out;
}

/** Drop `undefined` keys so a PATCH only touches the fields the client sent (Pydantic exclude_unset). */
export function definedOnly<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(obj)) if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  return out;
}

/**
 * `TypeEngine.compare_values` is `x == y`, and Python's `==` on dicts ignores key order —
 * which matters because Postgres hands a jsonb column back with its keys reordered, so a PATCH
 * resending the options it has just read must still count as "unchanged".
 */
export function sameValue(a: unknown, b: unknown): boolean {
  const x = a ?? null;
  const y = b ?? null;
  if (x === y) return true;
  if (x === null || y === null || typeof x !== "object" || typeof y !== "object") return false;
  if (Array.isArray(x) !== Array.isArray(y)) return false;
  if (Array.isArray(x) && Array.isArray(y)) {
    return x.length === y.length && x.every((v, i) => sameValue(v, y[i]));
  }
  const left = x as Record<string, unknown>;
  const right = y as Record<string, unknown>;
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every(
    (k) => Object.prototype.hasOwnProperty.call(right, k) && sameValue(left[k], right[k]),
  );
}

/**
 * `_collect_update_commands`: of the attributes the PATCH assigned, only the ones that actually
 * differ from the loaded row reach the UPDATE. An empty result means no statement at all — and
 * so no `updated_at` bump either, which is why every caller guards on the key count.
 */
export function changedOnly(
  patch: Record<string, unknown>,
  row: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!sameValue(value, row[key])) out[key] = value;
  }
  return out;
}

/**
 * Python's own `datetime.isoformat()`, which is what a route returning a bare dict emits —
 * a `+00:00` offset where Pydantic's serializer would have written `Z`. Anything the
 * timestamp parser cannot read is passed through unchanged, so a non-null input always
 * produces a non-null string.
 */
export function pyIsoformat(value: Date | string): string;
export function pyIsoformat(value: Date | string | null | undefined): string | null;
export function pyIsoformat(value: Date | string | null | undefined): string | null {
  if (value == null) return null;
  const text = iso(value);
  return text ? text.replace(/Z$/, "+00:00") : String(value);
}
