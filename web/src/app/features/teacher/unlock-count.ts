/**
 * The number typed into an "Open up to" counter: whole digits only, clamped to `[min, max]`.
 * `null` for anything that is not a number, so the box goes back to the saved value.
 */
export function parseUnlockCount(raw: string, min: number, max: number | null | undefined): number | null {
  const text = raw.trim();
  if (!/^\d{1,6}$/.test(text)) return null;
  let n = Number(text);
  if (max != null) n = Math.min(n, max);
  return Math.max(min, n);
}

/** Classes for the typeable counter box, shared by the group and per-pupil counters. */
export const UNLOCK_COUNT_INPUT =
  'rounded border bg-background text-center font-mono text-sm font-semibold tabular-nums ' +
  'focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 disabled:opacity-40';
