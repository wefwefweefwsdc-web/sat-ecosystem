/**
 * The ledger: one `promo_redemptions` row per spend, and the counters on `promo_codes` kept in
 * step with it.
 *
 * Both halves are written together, always inside the caller's transaction and always after it
 * has locked the code row, so the counter and the ledger cannot drift apart under a race. The
 * counter is what `max_uses` is compared with; the ledger is what `per_user_limit` is counted
 * from, and what the admin details dialog lists.
 *
 * A cancelled payment gives its use back by stamping `released_at`, never by deleting the row,
 * so the history of who tried the code survives the refund.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { schema } from "../../db/client";
import type { Executor } from "./eligibility";

const { promo_codes, promo_redemptions } = schema;

/**
 * Spend one use: a ledger row, then the counter and the "most recently used by" columns. A
 * landing-page guest has no user yet (`userId` null); the claim fills the ledger row in later.
 * Only a capped code is ever spent that way, so `used_by_user_id` is not the guard there.
 */
export async function recordRedemption(
  tx: Executor,
  v: { promoId: number; userId: number | null; orderId: number | null; now: string },
): Promise<void> {
  await tx.insert(promo_redemptions).values({
    promo_code_id: v.promoId,
    user_id: v.userId,
    order_id: v.orderId,
    redeemed_at: v.now,
  });
  await tx
    .update(promo_codes)
    .set({
      used_count: sql`${promo_codes.used_count} + 1`,
      // On an uncapped code this is the single-use guarantee; on a capped one, the latest spender.
      ...(v.userId === null ? {} : { used_by_user_id: v.userId }),
      used_at: v.now,
      updated_at: v.now,
    })
    .where(eq(promo_codes.id, v.promoId));
}

/**
 * Give back the use a cancelled order spent. Returns whether a use was given back.
 *
 *   1. The order's live ledger row is stamped released.
 *   2. A row that exists but was already released means this order gave its use back before —
 *      a second cancel, or one the migration heal got to first. Nothing more to do.
 *   3. No row at all is an order placed before the ledger existed. Its use was only ever on the
 *      counter, so the counter is where it is given back.
 *
 * `GREATEST` keeps the counter from going below zero whatever happened to it in between.
 */
export async function releaseForOrder(tx: Executor, orderId: number, promoId: number, now: string): Promise<boolean> {
  const stamped = await tx
    .update(promo_redemptions)
    .set({ released_at: now })
    .where(and(eq(promo_redemptions.order_id, orderId), isNull(promo_redemptions.released_at)))
    .returning({ id: promo_redemptions.id });
  if (stamped.length === 0) {
    const [prior] = await tx
      .select({ id: promo_redemptions.id })
      .from(promo_redemptions)
      .where(eq(promo_redemptions.order_id, orderId))
      .limit(1);
    if (prior) return false;
  }
  await tx
    .update(promo_codes)
    .set({
      used_by_user_id: null,
      used_at: null,
      used_count: sql`GREATEST(${promo_codes.used_count} - 1, 0)`,
      updated_at: now,
    })
    .where(eq(promo_codes.id, promoId));
  return true;
}
