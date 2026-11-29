/**
 * Pay first, register after.
 *
 * The landing page sells a plan to a visitor who has no account. Their order goes in with no
 * user and a claim code; the code is what later ties the paid month to an account, when they
 * register with it or, already having one, claim it while signed in. Payme's own callback never
 * needs to know: PerformTransaction marks the order paid and, finding no user, leaves the
 * subscription alone until somebody claims it.
 *
 * The code is twelve characters from an alphabet with no 0/O or 1/I, so it can be read off a
 * screen and typed into a phone - 60 bits, far past guessing at the API's 60 requests a minute.
 * Only its SHA-256 is stored, like a refresh token: a leaked table hands out no months.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { badRequest, notFound } from "../../lib/errors";
import { sha256Hex } from "../../lib/hash";
import type { Executor } from "../promoCodes/eligibility";

const { payment_orders, promo_redemptions, subscriptions } = schema;

const DAY_MS = 86_400_000;
const ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ"; // 32 symbols, so `byte & 31` is unbiased

export type GuestOrder = typeof payment_orders.$inferSelect;

/** `K7QM-2XHP-9RTA`. */
export function generateClaimCode(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => ALPHABET[b & 31]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4, 8)}-${chars.slice(8)}`;
}

/** Case, spaces and hyphens are the user's business; the hash is taken over what is left. */
export function claimHash(code: string): string {
  return sha256Hex(code.toUpperCase().replace(/[^0-9A-Z]/g, ""));
}

export type GuestState = "pending" | "paid" | "claimed" | "cancelled";

export function guestState(order: GuestOrder): GuestState {
  if (order.user_id !== null) return "claimed";
  if (order.status === "paid") return "paid";
  if (order.status === "cancelled") return "cancelled";
  return "pending";
}

const REFUSALS: Record<Exclude<GuestState, "paid">, string> = {
  pending: "To'lov hali tasdiqlanmagan. Payme sahifasida to'lovni yakunlang.",
  claimed: "Bu to'lov kodi allaqachon ishlatilgan.",
  cancelled: "Bu to'lov bekor qilingan.",
};
export const UNKNOWN_CODE = "To'lov kodi topilmadi";

/** The guest order a code names, unlocked. Null when it names none. */
export async function guestOrderByCode(code: string): Promise<GuestOrder | null> {
  const [row] = await db
    .select()
    .from(payment_orders)
    .where(eq(payment_orders.claim_token_hash, claimHash(code)));
  return row ?? null;
}

/**
 * The paid, unclaimed guest order a code names, locked for the rest of `tx`, or a 400 that says
 * why not. Locked because CancelTransaction locks the same row before it refunds: a claim and a
 * refund for one order queue behind each other, and the refund then rolls back the days the
 * claim granted (it reads `user_id` after the lock), instead of the claim granting a month whose
 * money has just been returned.
 */
export async function lockClaimable(tx: Executor, code: string): Promise<GuestOrder> {
  const [order] = await tx
    .select()
    .from(payment_orders)
    .where(eq(payment_orders.claim_token_hash, claimHash(code)))
    .for("update");
  return assertClaimable(order ?? null);
}

/** The order itself when a code can be claimed, otherwise a 400 that says why not. */
export function assertClaimable(order: GuestOrder | null): GuestOrder {
  if (!order) throw badRequest(UNKNOWN_CODE);
  const state = guestState(order);
  if (state !== "paid") throw badRequest(REFUSALS[state]);
  return order;
}

/**
 * Stamp the order as this user's. Only ever after lockClaimable, inside the same `tx`. A promo
 * code the guest spent becomes theirs too, so its per-pupil limit counts it from now on.
 */
export async function markClaimed(tx: Executor, orderId: number, userId: number, now: string) {
  await tx
    .update(payment_orders)
    .set({ user_id: userId, claimed_at: now, updated_at: now })
    .where(eq(payment_orders.id, orderId));
  await tx
    .update(promo_redemptions)
    .set({ user_id: userId })
    .where(and(eq(promo_redemptions.order_id, orderId), isNull(promo_redemptions.user_id)));
}

/**
 * Put a claimed order's month on an existing account - what PerformTransaction does for a
 * signed-in buyer, stacked from the current expiry when that is still ahead. A user with no
 * subscription row gets one: every account path makes one, but claiming is not the place to
 * find out otherwise.
 */
export async function grantToExisting(tx: Executor, order: GuestOrder, userId: number, now: Date) {
  const nowIso = now.toISOString();
  const [sub] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.user_id, userId))
    .for("update");
  const fields = {
    plan: order.plan,
    status: "ACTIVE" as const,
    starts_at: nowIso,
    payment_reference: order.payme_transaction_id,
    payment_provider: "payme",
    updated_at: nowIso,
  };
  if (!sub) {
    await tx.insert(subscriptions).values({
      user_id: userId,
      ...fields,
      expires_at: new Date(now.getTime() + order.days * DAY_MS).toISOString(),
      created_at: nowIso,
    });
    return;
  }
  const current = sub.expires_at ? new Date(sub.expires_at) : null;
  const base = current && current > now ? current : now;
  await tx
    .update(subscriptions)
    .set({ ...fields, expires_at: new Date(base.getTime() + order.days * DAY_MS).toISOString() })
    .where(eq(subscriptions.id, sub.id));
}

/** For a status lookup that names nothing. */
export const unknownCode = () => notFound(UNKNOWN_CODE);
