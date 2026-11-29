/**
 * The website's two plan prices, in so'm. They live on the CRM's product rows with a `tier`
 * (crm_products), so the head manager changing Standard or Pro in the CRM changes what the landing
 * page shows and what Payme charges. `TIER_PRICES` in the contracts is only the fallback for a
 * database that has not run the migration that seeds those rows.
 *
 * Read through a short cache: every checkout and every pricing page asks, and the answer changes
 * a few times a year. A write in the CRM drops the cache at once, so this process never charges an
 * old price after the edit; the TTL bounds how long any other reader can lag.
 */
import { sql } from "drizzle-orm";
import { TIER_PRICES, type PlanPrices } from "@sat/contracts";
import { db } from "../db/client";

const TTL_MS = 15_000;

let cached: PlanPrices = { ...TIER_PRICES };
let loadedAt = 0;
let inflight: Promise<PlanPrices> | null = null;

async function load(): Promise<PlanPrices> {
  const found = (await db.execute(
    sql`SELECT tier, price_uzs::text AS price FROM crm_products WHERE tier IS NOT NULL`,
  )) as unknown as { tier: string; price: string }[];
  const next: PlanPrices = { ...TIER_PRICES };
  for (const r of found) {
    const price = Number(r.price);
    if ((r.tier === "basic" || r.tier === "premium") && Number.isSafeInteger(price) && price > 0) next[r.tier] = price;
  }
  return next;
}

/** The live prices. A failed read keeps serving the last good answer rather than failing a checkout. */
export async function tierPrices(): Promise<PlanPrices> {
  if (Date.now() - loadedAt < TTL_MS) return cached;
  inflight ??= load()
    .then((p) => {
      cached = p;
      loadedAt = Date.now();
      return p;
    })
    .catch((err: unknown) => {
      const name = err instanceof Error ? err.constructor.name : typeof err;
      console.error(`[tierPrices] read failed (${name}); serving the last known prices`);
      return cached;
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
}

/**
 * The last prices read, for the few synchronous helpers (promo-code bounds, the offer's percent).
 * Every request path that needs them has already awaited `tierPrices()` or runs right after one.
 */
export function tierPricesCached(): PlanPrices {
  return cached;
}

/** After a CRM edit: the next read goes to the database. */
export function invalidateTierPrices(): void {
  loadedAt = 0;
}
