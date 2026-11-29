/**
 * `POST /payments/revenuecat` — the App Store / Google Play subscription path.
 *
 * The mobile app sells one plan, Standard (`BASIC`), through RevenueCat. RevenueCat validates
 * the store receipt and calls this webhook on every purchase, renewal, refund and expiry. The
 * app logs every pupil in to RevenueCat as their own user id (`String(user.id)`), so
 * `app_user_id` is the key into `users`. A purchase writes the very same `subscriptions` row
 * Payme writes, which is the whole point: whatever was bought in the app shows up on the
 * website, and a month bought on the website unlocks the app.
 *
 * Rules:
 * - The `Authorization` header must equal REVENUECAT_WEBHOOK_AUTH (set in the RevenueCat
 *   dashboard). Unset means every call is refused, never accepted.
 * - A grant never shortens access the pupil already has: when the row is active and runs at
 *   least as long as the store period, it is left alone (a Pro month bought on the website is
 *   not turned into Standard).
 * - A refund or an expiry only touches a row the store itself granted — the same
 *   `original_transaction_id` — so it can never cancel a month paid through Payme.
 * - Sandbox events grant like real ones: Apple's reviewers buy with sandbox accounts in the
 *   production build, and a review that cannot unlock anything is a rejection.
 * - Anything this route does not act on still answers 200; RevenueCat retries every non-2xx.
 */
import { timingSafeEqual } from "node:crypto";
import { Hono } from "hono";
import { eq } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { unauthorized } from "../../lib/errors";
import type { AuthEnv } from "../../middleware/auth";

const { subscriptions, users } = schema;

/** Events that mean "the pupil has paid access until expiration_at_ms". */
const GRANTS = new Set([
  "INITIAL_PURCHASE",
  "RENEWAL",
  "UNCANCELLATION",
  "PRODUCT_CHANGE",
  "SUBSCRIPTION_EXTENDED",
  "TEMPORARY_ENTITLEMENT_GRANT",
  "REFUND_REVERSED",
  "NON_RENEWING_PURCHASE",
]);

export interface RevenueCatEvent {
  type?: string;
  id?: string;
  app_user_id?: string;
  original_app_user_id?: string;
  aliases?: string[];
  store?: string;
  environment?: string;
  expiration_at_ms?: number | null;
  original_transaction_id?: string | null;
  transaction_id?: string | null;
  cancel_reason?: string | null;
}

function authorized(header: string | undefined): boolean {
  const expected = process.env.REVENUECAT_WEBHOOK_AUTH ?? "";
  if (!expected || !header) return false;
  const a = Buffer.from(header);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Our user id from the event: the app logs in with the numeric id, anonymous ids are skipped. */
export function userIdOf(event: RevenueCatEvent): number | null {
  const candidates = [event.app_user_id, event.original_app_user_id, ...(event.aliases ?? [])];
  for (const id of candidates) {
    if (id && /^\d{1,10}$/.test(id)) return Number(id);
  }
  return null;
}

function providerOf(store: string | undefined): string {
  if (store === "APP_STORE" || store === "MAC_APP_STORE") return "app_store";
  if (store === "PLAY_STORE") return "play_store";
  return (store ?? "store").toLowerCase().slice(0, 50);
}

const STORE_PROVIDERS = new Set(["app_store", "play_store"]);

/** What the event does to the user's subscription row; exported for the tests. */
export async function applyRevenueCatEvent(event: RevenueCatEvent, now = new Date()): Promise<string> {
  const type = event.type ?? "";
  const userId = userIdOf(event);
  if (!userId) return "ignored: no user id";

  const user = await db.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return "ignored: unknown user";

  const sub = await db.query.subscriptions.findFirst({ where: eq(subscriptions.user_id, userId) });
  const nowIso = now.toISOString();
  const reference = event.original_transaction_id ?? event.transaction_id ?? null;
  const storeExpiry = typeof event.expiration_at_ms === "number" ? new Date(event.expiration_at_ms) : null;

  if (GRANTS.has(type)) {
    // A non-renewing purchase has no expiry; treat it as the website's one month.
    const expires = storeExpiry ?? new Date(now.getTime() + 30 * 86_400_000);
    if (expires.getTime() <= now.getTime()) return "ignored: already expired";

    if (sub) {
      const current = sub.expires_at ? new Date(sub.expires_at) : null;
      const activePaid = sub.status === "ACTIVE" && sub.plan !== "FREE" && (!current || current >= expires);
      if (activePaid) return "kept: existing access runs longer";
      await db
        .update(subscriptions)
        .set({
          plan: "BASIC",
          status: "ACTIVE",
          starts_at: nowIso,
          expires_at: expires.toISOString(),
          payment_provider: providerOf(event.store),
          payment_reference: reference,
          updated_at: nowIso,
        })
        .where(eq(subscriptions.id, sub.id));
    } else {
      await db.insert(subscriptions).values({
        user_id: userId,
        plan: "BASIC",
        status: "ACTIVE",
        starts_at: nowIso,
        expires_at: expires.toISOString(),
        payment_provider: providerOf(event.store),
        payment_reference: reference,
        created_at: nowIso,
        updated_at: nowIso,
      });
    }
    return "granted";
  }

  // Refund (CANCELLATION for customer support) or the period running out: cut access back to
  // the store's date, but only on a row this same store subscription granted.
  const isRefund = type === "CANCELLATION" && event.cancel_reason === "CUSTOMER_SUPPORT";
  if (type === "EXPIRATION" || isRefund) {
    if (!sub || !STORE_PROVIDERS.has(sub.payment_provider ?? "") || !reference) return "ignored: not a store row";
    if (sub.payment_reference !== reference) return "ignored: different purchase";
    const cutoff = isRefund ? now : (storeExpiry ?? now);
    const current = sub.expires_at ? new Date(sub.expires_at) : null;
    if (current && current <= cutoff) return "ignored: already ended";
    await db
      .update(subscriptions)
      .set({
        expires_at: cutoff.toISOString(),
        status: cutoff <= now ? "EXPIRED" : sub.status,
        updated_at: nowIso,
      })
      .where(eq(subscriptions.id, sub.id));
    return isRefund ? "refunded" : "expired";
  }

  // CANCELLATION (auto-renew turned off), BILLING_ISSUE, TRANSFER, TEST, …: access runs to the
  // date already stored, so there is nothing to write.
  return `ignored: ${type || "no type"}`;
}

export const revenueCatRoutes = new Hono<AuthEnv>().post("/revenuecat", async (c) => {
  if (!authorized(c.req.header("authorization"))) throw unauthorized("Invalid webhook authorization");

  let body: { event?: RevenueCatEvent };
  try {
    body = await c.req.json();
  } catch {
    return c.json({ ok: true, result: "ignored: bad body" });
  }
  const event = body?.event ?? {};
  const result = await applyRevenueCatEvent(event);
  console.log(
    `[revenuecat] ${event.type ?? "?"} ${event.environment ?? ""} user=${event.app_user_id ?? "?"} → ${result}`,
  );
  return c.json({ ok: true, result });
});
