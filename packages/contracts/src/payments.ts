/**
 * Port of the Pydantic models in backend/app/api/v1/endpoints/payments.py.
 *
 * Only two of the three routes have a schema at all. `GET /payments/status` and the Payme
 * webhook are both declared `-> dict`, so what reaches the wire is the dict literal itself —
 * its keys in the order they are spelled. Neither carries a datetime, so there is no
 * `isoformat()`-versus-`Z` question here; the shapes are written out as interfaces so the web
 * client has something to hold, not because a serializer is involved.
 */
import { z } from "zod";
import { SubscriptionPlan } from "./common";

/**
 * `CreatePaymentRequest`. `tier` is the full `SubscriptionPlan` enum, so `"free"` passes
 * validation and is rejected a line later by the handler with a 400 — a 422 would be the
 * wrong answer, because `free` *is* a plan, it just is not one you can buy.
 */
export const CreatePaymentRequest = z.object({
  tier: SubscriptionPlan,
  promo_code: z.string().nullable().optional(),
});
export type CreatePaymentRequest = z.infer<typeof CreatePaymentRequest>;

/**
 * `CreatePaymentResponse`. `amount_som` is what the user will actually be charged — the
 * discounted figure, not the tier's list price — because the handler recomputes it from the
 * tiyin total after the promo code has been applied.
 */
export interface CreatePaymentResponse {
  redirect_url: string;
  order_id: number;
  amount_som: number;
}

/**
 * The 200 body of `GET /payments/status`. No auth, and deliberately no credentials: it says
 * only whether a merchant id and key are both configured, and which Payme host the checkout
 * links point at. That second flag is the only way to confirm from outside that a deploy went
 * live instead of staying on the sandbox.
 */
export interface PaymentStatusOut {
  payme_available: boolean;
  /** Rahmat (Multicard): every card and wallet. True once its merchant variables are all set. */
  multicard_available: boolean;
  test_mode: boolean;
  /** The free hours a new account is given, while that rule is On; null while it is Off. */
  entry_trial_hours: number | null;
}

/** The named tiers, in so'm. FREE is absent on purpose: it is not for sale. */
export const TIER_PRICES = {
  basic: 359_000, // "Standard"
  premium: 1_399_000, // "Pro"
} as const;

/** Every purchase is a one-time month — pay once, get 30 days, renew by hand. */
export const SUBSCRIPTION_DAYS = 30;

/*
 * ─── Pay first, register after ────────────────────────────────────────────────────────────
 *
 * The landing page sells a plan to a visitor with no account. The order is placed with no user
 * behind it and a claim code is handed back; after Payme the visitor registers (or signs in)
 * with that code and the paid month lands on the account. The code is the only thing that ties
 * a payment to a person, so it is shown before the redirect, kept in the browser, and put in the
 * address Payme sends them back to.
 */

/** `POST /payments/guest-checkout`. No promo code: those are personal and need an account. */
export const GuestCheckoutRequest = z.object({
  tier: z.enum(["basic", "premium"]),
  full_name: z.string().trim().min(1).max(255),
  phone: z.string().trim().min(7).max(50),
  /** A public, capped discount code. Personal and single-use codes need an account. */
  promo_code: z.string().max(64).nullable().optional(),
});
export type GuestCheckoutRequest = z.infer<typeof GuestCheckoutRequest>;

/**
 * `POST /payments/guest/promo` - /promo-codes/validate for a visitor with no account. Answered
 * with the same `ValidatePromoResponse`; only a public, capped discount code is ever valid.
 */
export const GuestPromoRequest = z.object({
  code: z.string().max(64),
  tier: z.enum(["basic", "premium"]),
});
export type GuestPromoRequest = z.infer<typeof GuestPromoRequest>;

export interface GuestCheckoutResponse extends CreatePaymentResponse {
  /** `XXXX-XXXX-XXXX`. Shown once; the server keeps only its hash. */
  claim_code: string;
}

/**
 * `GET /payments/guest/:code`. `claimed` means an account already holds the month, so the
 * code is spent; `cancelled` means Payme took the payment back, or it was never made.
 */
export interface GuestOrderStatus {
  status: "pending" | "paid" | "claimed" | "cancelled";
  tier: "basic" | "premium";
  days: number;
  amount_som: number;
  guest_name: string | null;
  guest_phone: string | null;
}
