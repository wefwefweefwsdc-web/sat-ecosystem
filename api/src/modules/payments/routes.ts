/**
 * Port of backend/app/api/v1/endpoints/payments.py — the Payme.uz money path.
 *
 * Three routes: a public configuration probe, the checkout-URL builder the upgrade page
 * calls, and the JSON-RPC webhook Payme itself calls. The webhook is the part with teeth:
 * Payme's sandbox replays every call and rejects a merchant whose second answer differs from
 * its first by so much as a millisecond, so *idempotency is the contract*, not a nicety.
 *
 * Python behaviours reproduced deliberately rather than "fixed":
 *   - The webhook always answers HTTP 200, even for an auth failure or an unknown method.
 *     JSON-RPC carries its own error channel and Payme reads that, not the status line.
 *   - The envelope key order is `jsonrpc`, `id`, then `result` **or** `error` — and for an
 *     error, `code` then `message`, whose `uz`/`ru`/`en` are all set to the same English
 *     string. Payme does not care, but the parity harness compares whole bodies.
 *   - An auth failure answers with `id: null`, not with the id the caller sent, because
 *     `_error(-32504, …)` is the one call site that omits the request id.
 *   - `state` is hard-coded to 1 on create and 2 on perform. It is never read back from the
 *     row, so a row with an impossible state still reports the state the protocol expects.
 *   - Replays come from the stored columns (`payme_create_time_ms`, `payme_cancel_time_ms`),
 *     never from a fresh clock. That is exactly what Payme's repeat-call test checks.
 *   - `reason` round-trips as null when absent. Coercing it to 0 would be a different value
 *     to Payme, and the pytest suite pins it.
 *   - CancelTransaction after a successful perform is a *refund*: state -2, the 30 granted
 *     days taken back off the subscription, and the promo code released for reuse.
 *   - The -31008 "cancelled" check on CreateTransaction runs **before** the -31099
 *     "already has a transaction" check, so a cancelled order asked to host a different
 *     transaction id is told -31008. Swapping these two changes a sandbox answer.
 *   - The 100-tiyin floor on a discounted order: a 100% promo code still leaves 1 so'm,
 *     because Payme rejects a zero-amount transaction outright.
 *   - The promo code is spent inside one transaction that locks its row first, so two
 *     checkouts racing on the last use of a code cannot both win. (The Python did it with a
 *     single `UPDATE … RETURNING`; the lock replaced it once a code grew rules — a per-pupil
 *     limit, an audience, a plan — that one statement's WHERE cannot evaluate soundly.)
 *   - `_verify_payme_auth` ignores the login half of the Basic credentials entirely and
 *     compares only the key, in constant time. Payme always sends the login "Paycom".
 *   - Only an existing `subscriptions` row is updated. A user with no row gets no
 *     subscription from a successful payment — the account creation path always makes one,
 *     so this is unreachable in practice, and inventing a row here would be a new behaviour.
 *
 * Five places where this port deliberately does NOT reproduce the Python, each recorded in
 * the deviations register:
 *
 *   1. A missing or empty `params.id` is rejected before any query. SQLAlchemy compiles
 *      `payme_transaction_id == None` to `IS NULL`, so in Python a PerformTransaction with
 *      `params: {}` matches an arbitrary *pending* order — one that has no Payme transaction
 *      at all — marks it paid and grants a free 30-day subscription. (With two such orders in
 *      the table it raises MultipleResultsFound and 500s instead, which is why it has gone
 *      unnoticed.) The same hole cancels an arbitrary order at CancelTransaction and leaks an
 *      arbitrary order's state at CheckTransaction. Reproducing that would be shipping a
 *      known free-subscription exploit into new code. Perform/Cancel/Check answer -31003,
 *      the "transaction not found" they already use for an id that matches nothing; Create
 *      answers -32602, following this file's own precedent for a missing required parameter.
 *      Payme never sends these calls without an id, so no sandbox case changes.
 *   2. The same guard closes the second half of that bug: in Python `None == None` is true,
 *      so CreateTransaction with no id took the "idempotent replay" branch on an order that
 *      had no transaction, answered with a fresh clock and `transaction: null`, and wrote
 *      nothing — neither idempotent nor a create.
 *   3. A non-numeric `account.order_id` answers -31050 "Order not found" instead of 500.
 *      `int("abc")` raises, and an unhandled exception on a gateway callback reads to Payme
 *      as a broken merchant; "that order does not exist" is both true and what the protocol
 *      has an error code for.
 *   4. Non-numeric GetStatement bounds answer -32602 rather than 500, for the same reason.
 *   5. CheckPerformTransaction on a cancelled order answers -31008 "Transaction cancelled"
 *      where Python answered `allow: true`. A cancelled order has already given its promo use
 *      back — and, since the checkout's sweep, can be one the pupil walked away from or replaced
 *      with a newer checkout, and somebody else may now hold the code — so telling Payme it may
 *      be paid is telling it something false. -31008 is the code CreateTransaction and
 *      PerformTransaction already give a cancelled order. No sandbox case checks a cancelled
 *      order here.
 */
import { Hono } from "hono";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lte, ne, sql } from "drizzle-orm";
import {
  CreatePaymentRequest,
  GuestCheckoutRequest,
  GuestPromoRequest,
  SUBSCRIPTION_DAYS,
  TIER_PRICES,
  type CreatePaymentResponse,
  type PlanPrices,
  type GuestCheckoutResponse,
  type GuestOrderStatus,
  type PaymentStatusOut,
  type ValidatePromoResponse,
} from "@sat/contracts";
import { settings } from "../../config";
import { db, schema } from "../../db/client";
import {
  checkEligibility,
  checkGuestEligibility,
  discountTypeOf,
  priceWithPromo,
  reclaimableOrders,
  type Eligibility,
  type Executor,
  type PaidTier,
  type PromoRow,
} from "../promoCodes/eligibility";
import { recordRedemption, releaseForOrder } from "../promoCodes/redemptions";
import { ENTRY_TRIAL_HOURS, promoRules } from "../promoCodes/rules";
import { tierPrices } from "../../lib/tierPrices";
import { ApiError, badRequest } from "../../lib/errors";
import { apiPlanToDb, type ApiPlan } from "../../lib/enums";
import { validate } from "../../lib/validation";
import { activeUser, getUser, type AuthEnv } from "../../middleware/auth";
import {
  abandonOrder,
  multicardReady,
  openInvoice,
  parseBody,
  settleCallback,
  settleWebhook,
} from "./multicard";
import {
  claimHash,
  generateClaimCode,
  grantToExisting,
  guestOrderByCode,
  guestState,
  lockClaimable,
  markClaimed,
  unknownCode,
} from "./guest";

const { payment_orders, promo_codes, subscriptions, users } = schema;

export const paymentsRoutes = new Hono<AuthEnv>();

const nowIso = () => new Date().toISOString();
const DAY_MS = 86_400_000;

/** `payment_orders.status` is a plain varchar(20), not an enum column — these are its values. */
const PENDING = "pending";
const PAID = "paid";
const CANCELLED = "cancelled";

/*
 * ─── Telling the staff a plan was bought ──────────────────────────────────────────────────
 *
 * Until now a Payme payment was completely silent: the subscription row was extended and the
 * handler returned. Nobody was told, nothing was written down, and Pro's entire advertised
 * value — "sotib olgandan so'ng siz bilan bog'lanamiz", we contact you and add you to the live
 * classes — depended on a member of staff happening to notice a new row. That is the gap this
 * closes. It is the same bot and the same chat the book orders already go to, so sales staff
 * read new payments where they already read new orders.
 *
 * Read from the environment directly rather than through ../../config, and duplicated from
 * modules/orders/routes.ts rather than shared, for the same reason that module gives: config.ts
 * carries no keys for the books bot. The duplication is deliberate — orders/routes.ts is a
 * byte-level port of the Python and is not worth disturbing to save fifteen lines here.
 */
const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? "";
const TELEGRAM_ORDER_CHAT_ID = process.env.TELEGRAM_ORDER_CHAT_ID ?? "";

/** What the pricing page calls each plan. Staff have never seen the enum names. */
const PLAN_LABELS: Record<string, string> = { BASIC: "Standard", PREMIUM: "Pro" };

/** 139900000 tiyin -> "1 399 000". A non-breaking space, because staff copy these into chat. */
function somFromTiyin(tiyin: number): string {
  return Math.round(tiyin / 100)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
}

/**
 * Announce a paid order. Never throws and never rejects: this runs on Payme's callback, where
 * a Telegram outage must not turn a payment we have already taken into an error. The 10s bound
 * on each send is the one the order bot already uses.
 */
async function notifyPaidOrder(
  order: typeof payment_orders.$inferSelect,
  /** How it was paid, when it was not Payme: "Rahmat (click)". */
  via?: string,
): Promise<void> {
  // `bun test` sets NODE_ENV=test; nothing else in this repo sets it at all. api/.env carries
  // the real bot token, and test/payme.test.ts performs 17 transactions — one of them a 12-way
  // race — so without this line a single local test run would fire that many real messages into
  // the sales staff's chat. Read here rather than at module load so the guard follows the
  // process, not the import. (modules/orders/routes.ts has the same exposure and no test that
  // reaches it; if one is ever written, it needs this line too.)
  if (process.env.NODE_ENV === "test") return;
  if (!(TELEGRAM_BOT_TOKEN && TELEGRAM_ORDER_CHAT_ID)) return;
  try {
    // A landing-page guest has no account yet: what they typed at checkout is all there is.
    const [buyer] =
      order.user_id === null
        ? [{ email: null, full_name: order.guest_name, phone: order.guest_phone }]
        : await db
            .select({ email: users.email, full_name: users.full_name, phone: users.phone })
            .from(users)
            .where(eq(users.id, order.user_id));

    const plan = PLAN_LABELS[order.plan] ?? order.plan;
    const lines = [
      `💳 YANGI TO'LOV (${plan})`,
      "",
      `Reja: ${plan}`,
      `Ism: ${buyer?.full_name || "—"}`,
      `Telefon: ${buyer?.phone || "—"}`,
      `Email: ${buyer?.email ?? (order.user_id === null ? "— (hali ro'yxatdan o'tmagan)" : "—")}`,
      `Muddat: ${order.days} kun`,
      `To'landi: ${somFromTiyin(order.amount_tiyin)} so'm`,
      `Buyurtma: #${order.id}`,
    ];
    if (via) lines.push(`Orqali: ${via}`);
    // Pro is sold on a promise a human has to keep, so the message says what that is rather
    // than leaving whoever reads it to remember which tier carries which obligation.
    if (order.plan === "PREMIUM") {
      lines.push(
        "",
        "➡️ Pro: bog'laning, kitoblarni yuboring va SAT online/offline guruhlariga qo'shing",
      );
    }
    const text = lines.join("\n");

    // The env var may name several chats; pieces that are empty after trimming are dropped.
    const recipients = TELEGRAM_ORDER_CHAT_ID.split(",")
      .map((cid) => cid.trim())
      .filter((cid) => cid);

    for (const cid of recipients) {
      try {
        // No parse_mode, so a name containing * or _ is sent as written and needs no escaping.
        await fetch(`https://api.telegram.org/bot${TELEGRAM_BOT_TOKEN}/sendMessage`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ chat_id: cid, text }),
          signal: AbortSignal.timeout(10_000),
        });
      } catch (e) {
        console.log(`[PAYME] Error sending to ${cid}: ${e}`);
      }
    }
  } catch (e) {
    // A failure to look the buyer up must not reach the caller either.
    console.log(`[PAYME] Could not announce order ${order.id}: ${e}`);
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function paymeUrl(): string {
  return settings.payme_test_mode ? "https://test.paycom.uz" : "https://checkout.paycom.uz";
}

/**
 * `m=<merchant>;ac.order_id=<id>;a=<tiyin>`, base64 with its `=` padding kept — Payme's own
 * documentation shows the padded form and their checkout page rejects the stripped one. The
 * literal `TEST_MERCHANT` stands in when no merchant id is configured, so a developer without
 * credentials still gets a link-shaped answer instead of a crash.
 */
function buildRedirectUrl(orderId: number, amountTiyin: number, returnUrl?: string): string {
  const merchantId = settings.payme_merchant_id || "TEST_MERCHANT";
  // `c=` is where Payme's "back to the shop" button goes. Only a guest order sets it, and only to
  // a path - the payload is split on `;` and `=`, so a query string there would be cut short.
  const back = returnUrl ? `;c=${returnUrl}` : "";
  const payload = `m=${merchantId};ac.order_id=${orderId};a=${amountTiyin}${back}`;
  return `${paymeUrl()}/${Buffer.from(payload, "utf8").toString("base64")}`;
}

/** Constant-time string compare, the `hmac.compare_digest` the Python uses. */
function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  // Buffer lengths differing is itself a leak in any implementation, including Python's.
  if (left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i += 1) diff |= left[i]! ^ right[i]!;
  return diff === 0;
}

/**
 * Payme authenticates with HTTP Basic, but only the password half carries meaning: the login
 * is always the literal "Paycom" and is discarded. The checks run in this order, and the
 * whole thing is wrapped so a malformed header is a plain `false` rather than a 500.
 *
 * The middle branch is a development convenience with a sharp edge: with no key configured,
 * *any* `Basic` header authenticates, provided the deploy is running as `development`. This
 * repo ships `ENVIRONMENT=production`, so it is closed here — but it is why a deploy must
 * never be left on the default environment with the Payme variables unset.
 */
function verifyPaymeAuth(authorization: string | undefined): boolean {
  if (!authorization || !authorization.startsWith("Basic ")) return false;
  if (!settings.payme_key || !settings.payme_merchant_id)
    return settings.environment === "development";
  try {
    const decoded = Buffer.from(authorization.slice(6), "base64").toString("utf8");
    const separator = decoded.indexOf(":");
    if (separator < 0) return false; // Python's split(":", 1) raises here; the try/except eats it
    return safeEqual(decoded.slice(separator + 1), settings.payme_key);
  } catch {
    return false;
  }
}

type JsonRpcId = unknown;

/** `{jsonrpc, id, error: {code, message: {uz, ru, en}}}` — all three languages the same string. */
function rpcError(code: number, message: string, requestId: JsonRpcId = null) {
  return {
    jsonrpc: "2.0",
    id: requestId ?? null,
    error: { code, message: { uz: message, ru: message, en: message } },
  };
}

/** `{jsonrpc, id, result}`. */
function rpcResult(data: Record<string, unknown>, requestId: JsonRpcId) {
  return { jsonrpc: "2.0", id: requestId ?? null, result: data };
}

/**
 * Python's `int(x)` for the values Payme actually sends: a decimal string, possibly with
 * surrounding whitespace or a sign, or a number that is already whole. Anything else is not a
 * number, and the caller turns that into a protocol error instead of an exception.
 */
function toInt(value: unknown): number | null {
  if (typeof value === "number") return Number.isInteger(value) ? value : Math.trunc(value);
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

/**
 * The transaction id a Perform/Cancel/Check names. Payme's protocol types it as a string and
 * the column is a varchar, so anything that is not a non-empty string names no transaction —
 * see deviation 1 in the file header.
 */
function transactionIdOf(params: Record<string, unknown>): string | null {
  const raw = params["id"];
  return typeof raw === "string" && raw !== "" ? raw : null;
}

/** What a landing-page guest's order carries in place of a user. */
type GuestColumns = { claim_token_hash: string; guest_name: string; guest_phone: string };

/**
 * The order row the checkout hands to Payme. Given `tx` when a promo code rides on it, so the
 * order and the use it spends commit together or not at all.
 */
async function placeOrder(
  ex: Executor,
  v: {
    userId: number | null;
    tier: PaidTier;
    amountTiyin: number;
    promoCodeId: number | null;
    discountTiyin: number;
    now: string;
    guest?: GuestColumns;
  },
) {
  const [order] = await ex
    .insert(payment_orders)
    .values({
      ...v.guest,
      user_id: v.userId,
      plan: apiPlanToDb[v.tier],
      days: SUBSCRIPTION_DAYS,
      amount_tiyin: v.amountTiyin,
      status: PENDING,
      promo_code_id: v.promoCodeId,
      discount_tiyin: v.discountTiyin,
      created_at: v.now,
      updated_at: v.now,
    })
    .returning();
  return order!;
}

function checkoutResponse(order: typeof payment_orders.$inferSelect): CreatePaymentResponse {
  return {
    redirect_url: buildRedirectUrl(order.id, order.amount_tiyin),
    order_id: order.id,
    // The discounted total, not the tier's list price.
    amount_som: Math.floor(order.amount_tiyin / 100),
  };
}

/** The one order carrying this transaction id, or undefined. */
async function orderByTransaction(transactionId: string) {
  // `.scalar_one_or_none()` in Python, which would raise on a duplicate. The id comes from
  // Payme and is unique on their side, so the ordering here only makes the impossible case
  // deterministic instead of arbitrary.
  const rows = await db
    .select()
    .from(payment_orders)
    .where(eq(payment_orders.payme_transaction_id, transactionId))
    .orderBy(asc(payment_orders.id))
    .limit(1);
  return rows[0];
}

/**
 * With a promo code, the order and the use it spends are one transaction, and the code's row
 * is locked before anything about it is judged. A code's rules are no longer all columns on
 * its own row — how many uses this pupil already holds is counted in `promo_redemptions`, and
 * whether they are in its audience is a join — and a single `UPDATE … WHERE … RETURNING` cannot
 * test those soundly under a race (the header of ../promoCodes/eligibility.ts says why). The
 * lock serialises every checkout on one code instead, and each counts what the one before it
 * committed.
 *
 * READ COMMITTED on purpose: a checkout that queued on the lock must go on to *see* what the
 * holder committed. REPEATABLE READ would fail it with a serialisation error instead.
 *
 * `eligible` is the judgement: checkEligibility for a pupil, checkGuestEligibility for a guest.
 * Null on any refusal, so the caller answers every one with the same message.
 */
async function placeOrderWithPromo(
  rawCode: string,
  v: { userId: number | null; tier: PaidTier; listTiyin: number; now: string; guest?: GuestColumns },
  eligible: (tx: Executor, row: PromoRow) => Promise<Eligibility>,
) {
  const codeUpper = rawCode.trim().toUpperCase();
  const now = v.now;
  return db.transaction(
    async (tx) => {
      // Which row, without locking it yet: the sweep below has to run before the lock is taken,
      // so that its order-row locks come first, as they do in CancelTransaction.
      const [probe] = await tx
        .select({ id: promo_codes.id })
        .from(promo_codes)
        .where(eq(promo_codes.code, codeUpper));
      if (!probe) return null;

      // Give back the uses unpaid checkouts are sitting on before asking whether one is left:
      // this pupil's own at any age, so a new checkout replaces the one they walked away from and
      // a code is never refused to somebody who has not paid with it, and anybody's abandoned for
      // over half an hour. Never an order Payme holds a transaction for — see reclaimableOrders.
      // Two taps at the same moment still leave one order: the second cannot see the first's
      // uncommitted order to sweep it, so it queues on the code's lock below and the per-pupil
      // count refuses it.
      //
      // The rows are locked first, in id order, skipping any row somebody else already holds. A
      // bare UPDATE locks rows in whatever order its plan visits them, and two checkouts on one
      // code whose plans visit them differently would each hold a row the other wants. Skipping
      // is safe both ways it can happen: a row another checkout is sweeping is being released by
      // that checkout, and a row a CreateTransaction is binding is about to stop being
      // reclaimable. At worst this caller sees the code as a little more spent than it is.
      //
      // Every predicate is repeated in the UPDATE. The same `status` and empty-transaction
      // predicates are what the guarded CreateTransaction below races against — an order is
      // either swept or bound to Payme, never both.
      const reclaimable = reclaimableOrders(probe.id, v.userId, now);
      const unpaid = await tx
        .select({ id: payment_orders.id })
        .from(payment_orders)
        .where(reclaimable)
        .orderBy(asc(payment_orders.id))
        .for("update", { skipLocked: true });
      if (unpaid.length > 0) {
        const swept = await tx
          .update(payment_orders)
          .set({ status: CANCELLED, updated_at: now })
          .where(and(inArray(payment_orders.id, unpaid.map((o) => o.id)), reclaimable))
          .returning({ id: payment_orders.id });
        swept.sort((a, b) => a.id - b.id);
        for (const order of swept) await releaseForOrder(tx, order.id, probe.id, now);
      }

      // The code is re-matched under the lock, not just the id: a rename between the probe and
      // here must not spend a row under a code the pupil never typed.
      const [row] = await tx
        .select()
        .from(promo_codes)
        .where(and(eq(promo_codes.id, probe.id), eq(promo_codes.code, codeUpper)))
        .for("update");
      if (!row) return null;

      // A refusal returns rather than throws, so the sweep above still commits. Those orders
      // were dead whether or not this caller gets the code; rolling their release back would only
      // leave the code looking more spent than it is until the next attempt swept them again.
      const verdict = await eligible(tx, row);
      if (!verdict.ok) return null;

      // Percent or fixed, and floored at 1 so'm either way — Payme refuses a zero-amount
      // transaction, so a 100% code still bills the floor.
      const { discountTiyin, chargedTiyin } = priceWithPromo(row, v.listTiyin);
      const placed = await placeOrder(tx, {
        userId: v.userId,
        tier: v.tier,
        amountTiyin: chargedTiyin,
        promoCodeId: row.id,
        discountTiyin,
        now,
        guest: v.guest,
      });
      await recordRedemption(tx, { promoId: row.id, userId: v.userId, orderId: placed.id, now });
      return placed;
    },
    { isolationLevel: "read committed" },
  );
}

// ─── GET /payments/prices ─────────────────────────────────────────────────────

/**
 * The two plans' prices as the CRM's head manager set them (lib/tierPrices.ts). Public: the
 * landing page shows them to visitors. A minute in any cache is fine - checkout re-reads.
 */
paymentsRoutes.get("/prices", async (c) => {
  const body: PlanPrices = await tierPrices();
  return c.json(body, 200, { "cache-control": "public, max-age=60" });
});

// ─── GET /payments/status ─────────────────────────────────────────────────────

paymentsRoutes.get("/status", async (c) => {
  const body: PaymentStatusOut = {
    payme_available: Boolean(settings.payme_merchant_id && settings.payme_key),
    multicard_available: multicardReady(),
    test_mode: settings.payme_test_mode,
    entry_trial_hours: (await promoRules()).entry_trial_enabled ? ENTRY_TRIAL_HOURS : null,
  };
  return c.json(body);
});

// ─── Guest checkout: pay first, register after ────────────────────────────────

const INVALID_PROMO = "Promo kod yaroqsiz yoki muddati tugagan";

/**
 * `POST /payments/guest/promo` — the pop-up's "Tekshir" for a visitor with no account. The same
 * answer /promo-codes/validate gives, from checkGuestEligibility: only a public, capped discount
 * code passes, and every refusal but the plan reads the same.
 */
paymentsRoutes.post("/guest/promo", validate("json", GuestPromoRequest), async (c) => {
  const { code, tier } = c.req.valid("json");
  const invalid = (message: string = INVALID_PROMO): ValidatePromoResponse => ({
    valid: false,
    discount_percent: 0,
    message,
    discount_type: null,
    discount_amount_som: null,
    duration_days: null,
    scope: null,
  });

  const [row] = await db
    .select()
    .from(promo_codes)
    .where(eq(promo_codes.code, code.trim().toUpperCase()))
    .limit(1);
  if (!row) return c.json(invalid());
  const verdict = await checkGuestEligibility(db, row, null, { now: nowIso(), tier });
  if (!verdict.ok) {
    if (verdict.reason !== "scope") return c.json(invalid());
    return c.json(invalid(`This code only applies to the ${row.scope === "premium" ? "Pro" : "Standard"} plan`));
  }

  const fixed = discountTypeOf(row) === "fixed";
  const som = row.discount_amount_tiyin === null ? null : row.discount_amount_tiyin / 100;
  const res: ValidatePromoResponse = {
    valid: true,
    discount_percent: fixed ? 0 : row.discount_percent,
    message: fixed
      ? `${(som ?? 0).toLocaleString("en-US")} UZS chegirma qo'llaniladi`
      : `${row.discount_percent}% chegirma qo'llaniladi`,
    discount_type: fixed ? "fixed" : "percent",
    discount_amount_som: fixed ? som : null,
    duration_days: null,
    scope: row.scope as ValidatePromoResponse["scope"],
  };
  return c.json(res);
});

/**
 * `POST /payments/guest-checkout` — the landing page's buy button for a visitor with no account.
 * The order goes in with no user and a claim code, which is answered once and kept only as its
 * hash. A promo code rides on it the way it does on /create, judged by checkGuestEligibility;
 * the claim later hands the spent use to the account.
 */
paymentsRoutes.post("/guest-checkout", validate("json", GuestCheckoutRequest), async (c) => {
  if (!(settings.payme_merchant_id && settings.payme_key))
    throw new ApiError(503, "To'lov tizimi vaqtincha ishlamayapti. Keyinroq urinib ko'ring.");

  const body = c.req.valid("json");
  const tier: PaidTier = body.tier;
  const listTiyin = (await tierPrices())[tier] * 100;
  const code = generateClaimCode();
  const now = nowIso();
  const guest: GuestColumns = {
    claim_token_hash: claimHash(code),
    guest_name: body.full_name,
    guest_phone: body.phone,
  };

  const promo = body.promo_code?.trim();
  const order = promo
    ? await placeOrderWithPromo(promo, { userId: null, tier, listTiyin, now, guest }, (tx, row) =>
        checkGuestEligibility(tx, row, body.phone, { now, tier }),
      )
    : await placeOrder(db, { userId: null, tier, amountTiyin: listTiyin, promoCodeId: null, discountTiyin: 0, now, guest });
  if (!order) throw badRequest(INVALID_PROMO);

  const back = `${settings.frontend_url.replace(/\/+$/, "")}/claim/${code}`;
  const res: GuestCheckoutResponse = {
    redirect_url: buildRedirectUrl(order.id, order.amount_tiyin, back),
    order_id: order.id,
    amount_som: Math.floor(order.amount_tiyin / 100),
    claim_code: code,
  };
  return c.json(res);
});

/** `GET /payments/guest/:code` — what the claim page polls while Payme finishes. */
paymentsRoutes.get("/guest/:code", async (c) => {
  const order = await guestOrderByCode(c.req.param("code"));
  if (!order) throw unknownCode();
  const res: GuestOrderStatus = {
    status: guestState(order),
    tier: order.plan === "PREMIUM" ? "premium" : "basic",
    days: order.days,
    amount_som: Math.floor(order.amount_tiyin / 100),
    guest_name: order.guest_name,
    guest_phone: order.guest_phone,
  };
  return c.json(res);
});

/**
 * `POST /payments/guest/:code/claim` — a guest who already had an account, or registered
 * without the code, puts the paid month on the account they are signed in to.
 */
paymentsRoutes.post("/guest/:code/claim", activeUser, async (c) => {
  const me = getUser(c);
  const code = c.req.param("code");
  await db.transaction(
    async (tx) => {
      const order = await lockClaimable(tx, code);
      const now = new Date();
      await markClaimed(tx, order.id, me.id, now.toISOString());
      await grantToExisting(tx, order, me.id, now);
    },
    { isolationLevel: "read committed" },
  );
  return c.json({ ok: true });
});

// ─── POST /payments/create ────────────────────────────────────────────────────

paymentsRoutes.post("/create", activeUser, validate("json", CreatePaymentRequest), async (c) => {
  const me = getUser(c);

  /*
   * First act of the handler, before the promo code is touched. Without it, a deploy that has
   * lost PAYME_MERCHANT_ID still answers with a link — buildRedirectUrl substitutes the
   * literal "TEST_MERCHANT" — and the promo code below is spent on an order no gateway will
   * ever see. The pupil's code would be held by a checkout that cannot succeed — kept from
   * everybody else until the stale sweep gives it back half an hour later, and then only if
   * somebody tries it again. The SPA already hides the button on `payme_available: false`;
   * mobile, curl and a stale cached bundle do not.
   */
  if (!(settings.payme_merchant_id && settings.payme_key))
    throw new ApiError(503, "To'lov tizimi vaqtincha ishlamayapti. Keyinroq urinib ko'ring.");

  const order = await orderForCheckout(me.id, c.req.valid("json"));
  return c.json(checkoutResponse(order));
});

/**
 * The order a signed-in pupil's checkout pays, whichever gateway it goes to: the plan's live
 * price, less the promo code if one is given and this pupil may use it on this plan.
 */
async function orderForCheckout(userId: number, body: CreatePaymentRequest) {
  const tier = body.tier as ApiPlan;
  if (!(tier in TIER_PRICES))
    throw badRequest("tier must be 'basic' (Standard) or 'premium' (Pro)");

  const paidTier = tier as PaidTier;
  const listTiyin = (await tierPrices())[paidTier] * 100;
  const now = nowIso();

  if (!body.promo_code) {
    return placeOrder(db, {
      userId,
      tier: paidTier,
      amountTiyin: listTiyin,
      promoCodeId: null,
      discountTiyin: 0,
      now,
    });
  }

  const order = await placeOrderWithPromo(
    body.promo_code,
    { userId, tier: paidTier, listTiyin, now },
    (tx, row) => checkEligibility(tx, row, userId, { now, kind: "discount", tier: paidTier }),
  );

  // Unknown, switched off, out of its window, not this pupil's, used up, or for the other plan:
  // one answer for all of them, so a code cannot be probed for who it is for or what is left.
  if (!order) throw badRequest(INVALID_PROMO);
  return order;
}

// ─── Rahmat / Multicard (./multicard.ts) ──────────────────────────────────────

/**
 * `/create`, but the pupil is sent to Multicard's checkout — every card and wallet, not only
 * Payme. Same body, same answer, same order row; the 503 comes first for the same reason.
 */
paymentsRoutes.post(
  "/multicard/create",
  activeUser,
  validate("json", CreatePaymentRequest),
  async (c) => {
    if (!multicardReady())
      throw new ApiError(503, "To'lov tizimi vaqtincha ishlamayapti. Keyinroq urinib ko'ring.");

    const order = await orderForCheckout(getUser(c).id, c.req.valid("json"));
    try {
      const { checkout_url } = await openInvoice(order, PLAN_LABELS[order.plan] ?? order.plan);
      const res: CreatePaymentResponse = {
        redirect_url: checkout_url,
        order_id: order.id,
        amount_som: Math.floor(order.amount_tiyin / 100),
      };
      return c.json(res);
    } catch (e) {
      // No invoice, so nothing can pay this order: cancel it and hand its promo use back.
      // A 502, not a 500 — a gateway that is down is not our crash (lib/alerts FAULT_STATUSES).
      console.log(`[MULTICARD] no invoice for order ${order.id}: ${e}`);
      await abandonOrder(order);
      throw new ApiError(
        502,
        "To'lov tizimi javob bermadi. Birozdan so'ng qayta urinib ko'ring yoki boshqa usulda to'lang.",
      );
    }
  },
);

/**
 * Multicard's success callback. Always a 200 with `{success}`: `false` is how a payment for an
 * order that can no longer be paid is handed back to the payer. Unauthenticated by design —
 * the md5 signature over the secret is the authentication (multicard.ts).
 */
paymentsRoutes.post("/multicard/callback", async (c) => {
  const { answer, paidOrder, ps } = await settleCallback(parseBody(await c.req.text()));
  if (paidOrder) void notifyPaidOrder(paidOrder, `Rahmat${ps ? ` (${ps})` : ""}`).catch(() => {});
  return c.json(answer);
});

/** Multicard's status webhooks; only `revert` does anything. A bad signature is a 403. */
paymentsRoutes.post("/multicard/webhook", async (c) => {
  const ok = await settleWebhook(parseBody(await c.req.text()));
  return ok ? c.json({ success: true }) : c.json({ success: false }, 403);
});

// ─── POST /payments/payme ─────────────────────────────────────────────────────

paymentsRoutes.post("/payme", async (c) => {
  if (!verifyPaymeAuth(c.req.header("authorization")))
    return c.json(rpcError(-32504, "Insufficient privilege to perform this method"));

  // A body that is not JSON must answer a JSON-RPC error, not escape into onError — an
  // unhandled throw here answers the byte-exact plain-text `Internal Server Error`, which
  // Payme reads as a broken merchant, and which also composes a Telegram crash alert per
  // occurrence because FAULT_STATUSES is exactly {500}. -32700 is JSON-RPC's own parse error.
  let body: Record<string, unknown>;
  try {
    const parsed = await c.req.json();
    body = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return c.json(rpcError(-32700, "Parse error"));
  }

  const method = typeof body["method"] === "string" ? body["method"] : "";
  const rawParams = body["params"];
  const params: Record<string, unknown> =
    rawParams !== null && typeof rawParams === "object" && !Array.isArray(rawParams)
      ? (rawParams as Record<string, unknown>)
      : {};
  const requestId = body["id"] ?? null;
  const nowMs = Date.now();

  /** `params.account.order_id` as a row id, or null when it names no order. */
  const accountOrderId = (): number | null => {
    const account = params["account"];
    if (account === null || typeof account !== "object" || Array.isArray(account)) return null;
    const raw = (account as Record<string, unknown>)["order_id"];
    // Python's `if not order_id` — 0, "" and null all mean "no order named".
    if (raw === null || raw === undefined || raw === "" || raw === 0 || raw === false) return null;
    return toInt(raw);
  };

  // ── CheckPerformTransaction ─────────────────────────────────────────────────
  if (method === "CheckPerformTransaction") {
    const orderId = accountOrderId();
    const amount = params["amount"];
    if (orderId === null) return c.json(rpcError(-31050, "Order not found", requestId));

    const [order] = await db.select().from(payment_orders).where(eq(payment_orders.id, orderId));
    if (!order) return c.json(rpcError(-31050, "Order not found", requestId));
    if (amount !== order.amount_tiyin) return c.json(rpcError(-31001, "Wrong amount", requestId));
    if (order.status === PAID) return c.json(rpcError(-31050, "Order already paid", requestId));
    // Deviation 5: a cancelled order is not payable, so it must not be told `allow: true`.
    if (order.status === CANCELLED)
      return c.json(rpcError(-31008, "Transaction cancelled", requestId));

    return c.json(rpcResult({ allow: true }, requestId));
  }

  // ── CreateTransaction ───────────────────────────────────────────────────────
  if (method === "CreateTransaction") {
    const orderId = accountOrderId();
    const transactionId = transactionIdOf(params);
    const amount = params["amount"];

    if (orderId === null) return c.json(rpcError(-31050, "Order not found", requestId));
    // Deviation 1/2: no id means no transaction to create. Python answered a fabricated
    // "replay" here and wrote nothing.
    if (transactionId === null) return c.json(rpcError(-32602, "Missing 'id'", requestId));

    const [order] = await db.select().from(payment_orders).where(eq(payment_orders.id, orderId));
    if (!order) return c.json(rpcError(-31050, "Order not found", requestId));
    if (amount !== order.amount_tiyin) return c.json(rpcError(-31001, "Wrong amount", requestId));
    // Ordered before -31099 on purpose: a cancelled order is reported as cancelled even when
    // the caller is asking about a different transaction id.
    if (order.status === CANCELLED)
      return c.json(rpcError(-31008, "Transaction cancelled", requestId));

    if (order.payme_transaction_id && order.payme_transaction_id !== transactionId)
      return c.json(rpcError(-31099, "Order already has an active transaction", requestId));

    // The repeat call Payme's sandbox makes: the answer must be the first one, byte for byte.
    if (order.payme_transaction_id === transactionId)
      return c.json(
        rpcResult(
          {
            create_time: order.payme_create_time_ms || nowMs,
            transaction: transactionId,
            state: 1,
          },
          requestId,
        ),
      );

    /*
     * The checks above ran on a read; this UPDATE repeats the two that matter in its WHERE,
     * because the checkout's sweep can cancel this very order between that read and this
     * write. Tested in JavaScript alone, a sweep landing in the gap would have us tell Payme the
     * transaction was created on an order we had already cancelled, and whose promo use we had
     * already handed to somebody else. Postgres re-evaluates these predicates on the row it
     * locked, so exactly one of the two wins. It settles two overlapping CreateTransactions for
     * one order the same way.
     */
    const [bound] = await db
      .update(payment_orders)
      .set({
        payme_transaction_id: transactionId,
        payme_state: 1,
        payme_create_time_ms: nowMs,
        updated_at: nowIso(),
      })
      .where(
        and(
          eq(payment_orders.id, order.id),
          eq(payment_orders.status, PENDING),
          isNull(payment_orders.payme_transaction_id),
        ),
      )
      .returning({ id: payment_orders.id });

    if (!bound) {
      // Something else wrote the row after we read it. Answer from what it is now, in the same
      // precedence as the checks above: cancelled first, then the idempotent replay, then busy.
      const [settled] = await db
        .select()
        .from(payment_orders)
        .where(eq(payment_orders.id, order.id));
      if (!settled) return c.json(rpcError(-31050, "Order not found", requestId));
      if (settled.status === CANCELLED)
        return c.json(rpcError(-31008, "Transaction cancelled", requestId));
      if (settled.payme_transaction_id === transactionId)
        return c.json(
          rpcResult(
            {
              create_time: settled.payme_create_time_ms || nowMs,
              transaction: transactionId,
              state: 1,
            },
            requestId,
          ),
        );
      return c.json(rpcError(-31099, "Order already has an active transaction", requestId));
    }

    return c.json(
      rpcResult({ create_time: nowMs, transaction: transactionId, state: 1 }, requestId),
    );
  }

  // ── PerformTransaction ──────────────────────────────────────────────────────
  if (method === "PerformTransaction") {
    const transactionId = transactionIdOf(params);
    // Deviation 1: in Python this fell through to `WHERE payme_transaction_id IS NULL` and
    // paid out an arbitrary pending order.
    if (transactionId === null)
      return c.json(rpcError(-31003, "Transaction not found", requestId));

    const order = await orderByTransaction(transactionId);
    if (!order) return c.json(rpcError(-31003, "Transaction not found", requestId));
    if (order.status === CANCELLED)
      return c.json(rpcError(-31008, "Transaction cancelled", requestId));

    let performTime = order.payme_perform_time_ms;

    const now = new Date();
    const nowIsoNow = now.toISOString();

    /*
     * The status predicates live in the UPDATE rather than in an `if` above it, and that is the
     * whole point. Payme retries a callback it did not get an answer to, so two
     * PerformTransaction calls for the same transaction id can genuinely overlap. Read the row,
     * test it in JavaScript, then write — and both callers see `pending`, both mark it paid, and
     * both add thirty days to the same subscription. Postgres evaluates these predicates against
     * the row it has locked, so exactly one of the two gets a row back and the other falls
     * through to the replay branch with the first one's perform_time.
     *
     * `cancelled` is excluded for the same reason `paid` is. The check above ran on a read, and a
     * CancelTransaction can land between that read and this write — it has already given the
     * order's promo use back, and for a refund it has already taken the thirty days off. Claiming
     * that row would mark a cancelled order paid and grant a month nobody is paying for.
     */
    const [claimed] = await db
      .update(payment_orders)
      .set({
        status: PAID,
        payme_state: 2,
        payme_perform_time_ms: nowMs,
        updated_at: nowIsoNow,
      })
      .where(
        and(
          eq(payment_orders.id, order.id),
          ne(payment_orders.status, PAID),
          ne(payment_orders.status, CANCELLED),
        ),
      )
      .returning({ id: payment_orders.id });

    if (claimed) {
      performTime = nowMs;

      // A guest order has nobody to extend yet: the month waits on the order until its claim
      // code is used. (A claim needs `paid`, which only this UPDATE writes, so no claim can have
      // landed between the read above and here.)
      const [sub] =
        order.user_id === null
          ? []
          : await db
              .select()
              .from(subscriptions)
              .where(eq(subscriptions.user_id, order.user_id));
      if (sub) {
        // Extend from the current expiry when it is still in the future, so paying early
        // stacks the month rather than throwing away what is left of the old one.
        const current = sub.expires_at ? new Date(sub.expires_at) : null;
        const base = current && current > now ? current : now;
        await db
          .update(subscriptions)
          .set({
            expires_at: new Date(base.getTime() + order.days * DAY_MS).toISOString(),
            plan: order.plan,
            status: "ACTIVE",
            starts_at: nowIsoNow,
            payment_reference: transactionId,
            payment_provider: "payme",
            updated_at: nowIsoNow,
          })
          .where(eq(subscriptions.id, sub.id));
      }

      /*
       * Inside `claimed`, so a retried callback cannot announce the same payment twice: the
       * loser of the race falls through to the replay branch below and sends nothing.
       *
       * Deliberately not awaited. Payme retries a callback it judges slow, and nothing about
       * telling our own staff should sit between taking somebody's money and answering the
       * gateway that confirms it. The process outlives the response, so the send still goes;
       * the only thing lost is a message caught by a redeploy in the same second, which is a
       * far better failure than a payment the gateway thinks did not land. notifyPaidOrder
       * already swallows everything — the .catch is so a later edit to it cannot turn this
       * into an unhandled rejection.
       */
      void notifyPaidOrder(order).catch(() => {});
    } else {
      // Nothing claimed: this is a replay of a perform that already went through, or the row
      // changed after we read it — another perform won the race while its perform_time still
      // read null, or a cancel landed in between. Payme compares a replayed answer against the
      // first one, so answering with our own clock here would report two different
      // perform_times for one transaction. Read what the row is now.
      const [settled] = await db
        .select({ status: payment_orders.status, perform: payment_orders.payme_perform_time_ms })
        .from(payment_orders)
        .where(eq(payment_orders.id, order.id));
      if (settled?.status === CANCELLED)
        return c.json(rpcError(-31008, "Transaction cancelled", requestId));
      performTime = performTime || (settled?.perform ?? null);
    }

    return c.json(
      rpcResult(
        { perform_time: performTime || nowMs, transaction: transactionId, state: 2 },
        requestId,
      ),
    );
  }

  // ── CancelTransaction ───────────────────────────────────────────────────────
  if (method === "CancelTransaction") {
    const transactionId = transactionIdOf(params);
    // Deviation 1: without this, `params: {}` cancelled an arbitrary pending order.
    if (transactionId === null)
      return c.json(rpcError(-31003, "Transaction not found", requestId));
    const reason = (params["reason"] ?? null) as number | null;

    /*
     * One transaction, and the order row locked before anything is read off it. Payme retries a
     * cancel it had no answer to exactly as it retries a perform, so two CancelTransactions for
     * one id can overlap — and read-then-write lets both see the order uncancelled, both take
     * thirty days back off the subscription, and both give the promo use back. Locked, the second
     * queues on the order, reads the first one's committed row, and takes the replay branch.
     *
     * Locks are taken order → subscription → promo code, and every other path that holds more
     * than one takes them in an order consistent with that: PerformTransaction goes order →
     * subscription, and the checkout's sweep goes (unpaid) order → promo code, taking the code's
     * lock only after it has finished with orders. So no two of them can each hold what the other
     * is waiting for.
     */
    const answer = await db.transaction(
      async (tx) => {
        // orderByTransaction, locked. The ordering only makes the impossible duplicate
        // deterministic, as it does there.
        const [order] = await tx
          .select()
          .from(payment_orders)
          .where(eq(payment_orders.payme_transaction_id, transactionId))
          .orderBy(asc(payment_orders.id))
          .limit(1)
          .for("update");
        if (!order) return rpcError(-31003, "Transaction not found", requestId);

        // Already cancelled: replay the stored answer. Payme rejects a repeat that comes back
        // with a different cancel_time, so this must not touch the clock.
        if (order.payme_state === -1 || order.payme_state === -2)
          return rpcResult(
            {
              cancel_time: order.payme_cancel_time_ms || 0,
              transaction: transactionId,
              state: order.payme_state,
            },
            requestId,
          );

        // Cancelling a payment that already went through is a refund, not an error.
        const cancelledAfterPerform = order.status === PAID;
        const now = new Date();
        const nowIsoNow = now.toISOString();

        // An unclaimed guest order's month is on nobody's account, so there is nothing to take
        // back: cancelling it is what stops the code being claimed. `user_id` is read under the
        // lock, so a claim that got there first is rolled back like any other payment.
        if (cancelledAfterPerform && order.user_id !== null) {
          // Locked too: the rollback is computed from this read, so a second refund for the
          // same pupil landing in between would otherwise be overwritten rather than stacked.
          const [sub] = await tx
            .select()
            .from(subscriptions)
            .where(eq(subscriptions.user_id, order.user_id))
            .for("update");
          const granted = sub?.expires_at ? new Date(sub.expires_at) : null;
          if (sub && granted) {
            // The exact inverse of the extension above: take back the days this order granted.
            const rolledBack = new Date(granted.getTime() - order.days * DAY_MS);
            await tx
              .update(subscriptions)
              .set({
                expires_at: rolledBack.toISOString(),
                ...(rolledBack <= now ? { status: "EXPIRED" as const } : {}),
                updated_at: nowIsoNow,
              })
              .where(eq(subscriptions.id, sub.id));
          }
        }

        const newState = cancelledAfterPerform ? -2 : -1;
        await tx
          .update(payment_orders)
          .set({
            status: CANCELLED,
            payme_state: newState,
            payme_cancel_time_ms: nowMs,
            payme_cancel_reason: reason,
            updated_at: nowIsoNow,
          })
          .where(eq(payment_orders.id, order.id));

        // A cancelled order releases its promo code: the pupil never got what they paid for, so
        // the use they spent is given back — its ledger row stamped released, which is what the
        // per-pupil limit counts, and one taken off the counter, which is what `max_uses` is
        // compared with. releaseForOrder does nothing for an order that already gave its use
        // back, so a cancel that raced the migration's heal cannot hand out a use twice.
        if (order.promo_code_id !== null)
          await releaseForOrder(tx, order.id, order.promo_code_id, nowIsoNow);

        return rpcResult(
          { cancel_time: nowMs, transaction: transactionId, state: newState },
          requestId,
        );
      },
      { isolationLevel: "read committed" },
    );

    return c.json(answer);
  }

  // ── CheckTransaction ────────────────────────────────────────────────────────
  if (method === "CheckTransaction") {
    const transactionId = transactionIdOf(params);
    // Deviation 1: without this, `params: {}` reported an arbitrary pending order's state.
    if (transactionId === null)
      return c.json(rpcError(-31003, "Transaction not found", requestId));

    const order = await orderByTransaction(transactionId);
    if (!order) return c.json(rpcError(-31003, "Transaction not found", requestId));

    return c.json(
      rpcResult(
        {
          create_time:
            order.payme_create_time_ms ||
            (order.created_at ? new Date(order.created_at).getTime() : nowMs),
          perform_time: order.payme_perform_time_ms || 0,
          cancel_time: order.payme_cancel_time_ms || 0,
          transaction: transactionId,
          state: order.payme_state ?? 1,
          reason: order.payme_cancel_reason,
        },
        requestId,
      ),
    );
  }

  // ── GetStatement ────────────────────────────────────────────────────────────
  if (method === "GetStatement") {
    const frm = params["from"];
    const to = params["to"];
    if (frm === null || frm === undefined || to === null || to === undefined)
      return c.json(rpcError(-32602, "Missing 'from' or 'to'", requestId));

    const fromMs = toInt(frm);
    const toMs = toInt(to);
    // Deviation 4: Python's `int()` would raise here and the request would 500.
    if (fromMs === null || toMs === null)
      return c.json(rpcError(-32602, "Missing 'from' or 'to'", requestId));

    const orders = await db
      .select()
      .from(payment_orders)
      .where(
        and(
          isNotNull(payment_orders.payme_transaction_id),
          gte(payment_orders.payme_create_time_ms, fromMs),
          lte(payment_orders.payme_create_time_ms, toMs),
        ),
      )
      .orderBy(asc(payment_orders.payme_create_time_ms));

    return c.json(
      rpcResult(
        {
          transactions: orders.map((o) => ({
            id: o.payme_transaction_id,
            time: o.payme_create_time_ms || 0,
            amount: o.amount_tiyin,
            account: { order_id: String(o.id) },
            create_time: o.payme_create_time_ms || 0,
            perform_time: o.payme_perform_time_ms || 0,
            cancel_time: o.payme_cancel_time_ms || 0,
            transaction: o.payme_transaction_id,
            state: o.payme_state ?? 1,
            reason: o.payme_cancel_reason,
          })),
        },
        requestId,
      ),
    );
  }

  return c.json(rpcError(-32300, `Method not found: ${method}`, requestId));
});

/** A pupil may inspect only their own checkout; access still comes from the verified callback. */
paymentsRoutes.get("/orders/:order_id", activeUser, async c => {
  const raw = c.req.param("order_id");
  if (!/^[1-9][0-9]{0,9}$/.test(raw) || Number(raw) > 2147483647) throw new ApiError(404, "Payment not found");
  const [order] = await db.select({ id: payment_orders.id, status: payment_orders.status, amount_som: sql<number>`${payment_orders.amount_tiyin} / 100` })
    .from(payment_orders).where(and(eq(payment_orders.id, Number(raw)), eq(payment_orders.user_id, getUser(c).id))).limit(1);
  if (!order) throw new ApiError(404, "Payment not found");
  return c.json(order, 200, { "cache-control": "private, no-store" });
});
