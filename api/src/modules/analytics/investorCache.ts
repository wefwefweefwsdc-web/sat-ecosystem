/**
 * A fifteen-minute memo for the investor endpoints, keyed by endpoint and period.
 *
 * The numbers scan most of the database, so they are computed once and served from memory. A
 * fresh entry is answered as is. A stale one is still answered at once - an investor never waits
 * on a recompute - and refreshed behind the answer, once however many requests arrive meanwhile. A
 * miss waits, and every request that arrives during that wait shares the one computation. A
 * failed refresh keeps the old value and is retried by the next request; a failed first load is
 * not remembered at all.
 *
 * Per process, like the rate limiter: with one replica that is the whole truth. The value carries
 * its own `generated_at`, so whoever reads it can see how old it is.
 */
const TTL_MS = 15 * 60_000;

interface Entry<T> {
  hasValue: boolean;
  value: T | undefined;
  /** When the current value finished computing, by `now()`. */
  at: number;
  inflight: Promise<T> | undefined;
}

const entries = new Map<string, Entry<unknown>>();

function start<T>(entry: Entry<T>, load: () => Promise<T>, now: () => number): Promise<T> {
  const p = load().then(
    (value) => {
      entry.value = value;
      entry.hasValue = true;
      entry.at = now();
      entry.inflight = undefined;
      return value;
    },
    (err: unknown) => {
      entry.inflight = undefined;
      throw err;
    },
  );
  entry.inflight = p;
  return p;
}

export function investorCached<T>(
  key: string,
  load: () => Promise<T>,
  now: () => number = Date.now,
): Promise<T> {
  const existing = entries.get(key) as Entry<T> | undefined;
  if (existing?.hasValue) {
    if (now() - existing.at >= TTL_MS && !existing.inflight) {
      start(existing, load, now).catch((err: unknown) =>
        console.error(`[investor] background refresh of ${key} failed:`, err),
      );
    }
    return Promise.resolve(existing.value as T);
  }
  if (existing?.inflight) return existing.inflight;

  const entry: Entry<T> = { hasValue: false, value: undefined, at: 0, inflight: undefined };
  entries.set(key, entry as Entry<unknown>);
  return start(entry, load, now).catch((err: unknown) => {
    if (entries.get(key) === entry && !entry.hasValue) entries.delete(key);
    throw err;
  });
}

/** Tests, and nothing else: forget every cached value. */
export function clearInvestorCache(): void {
  entries.clear();
}
