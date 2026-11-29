import { Injectable, inject, signal } from '@angular/core';
import { Observable } from 'rxjs';
import { ApiClient } from '../api/api-client';

/** Port of frontend/src/services/payment.ts — Payme checkout and promo codes. */

export interface CreatePaymentResponse {
  redirect_url: string;
  order_id: number;
  amount_som: number;
}

export interface PaymentStatus {
  payme_available: boolean;
  /** Rahmat (Multicard): Click, Uzum, Visa, Humo/Uzcard and the other wallets. */
  multicard_available?: boolean;
  test_mode?: boolean;
  /** The free hours a new account gets while that rule is On; null while it is Off. */
  entry_trial_hours?: number | null;
}

export type SubscriptionTier = 'basic' | 'premium';

/** What the pages show until `GET /payments/prices` answers, and if it never does. */
const DEFAULT_TIER_PRICES: Readonly<Record<SubscriptionTier, number>> = {
  basic: 359_000,
  premium: 1_399_000,
};

const livePrices = signal<Readonly<Record<SubscriptionTier, number>>>(DEFAULT_TIER_PRICES);
let pricesAsked = false;

/**
 * Monthly price in so'm, as the CRM's head manager set it. Each read goes through a signal, so a
 * `computed` or a template that reads `TIER_PRICES.basic` updates when the live prices arrive.
 * Kept here so the modal and the landing page cannot drift. Call `PaymentService.loadPrices()`
 * from a page that shows them.
 */
export const TIER_PRICES: Readonly<Record<SubscriptionTier, number>> = {
  get basic() {
    return livePrices().basic;
  },
  get premium() {
    return livePrices().premium;
  },
};

function isPrice(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
}

export const TIER_LABELS: Record<SubscriptionTier, string> = {
  basic: 'Standard',
  premium: 'Pro',
};

/** Pre-fills the Telegram message so the admin knows which plan is being asked about. */
export function telegramAdminUrl(tier: SubscriptionTier, price: number): string {
  const msg = encodeURIComponent(
    `Salom! ${TIER_LABELS[tier]} reja (${price.toLocaleString('uz-UZ')} so'm/oy) ni sotib olmoqchiman.`,
  );
  return `https://t.me/satislomxonadmin?text=${msg}`;
}

/**
 * The answer to "may I use this code on this plan". An unusable code is `valid: false` with a
 * 200, never an error, and the four fields after `message` are null on it.
 */
export interface ValidatePromoResponse {
  valid: boolean;
  /** 0 for a fixed amount and 100 for free days: what a client that predates them multiplies by. */
  discount_percent: number;
  message: string;
  discount_type: 'percent' | 'fixed' | 'trial' | null;
  /** So'm off, on a fixed code only. */
  discount_amount_som: number | null;
  /** Free days, on a trial code only. */
  duration_days: number | null;
  /** The plan a discount is good for; on a trial code, the plan the days grant. */
  scope: 'all' | SubscriptionTier | null;
}

/** Payme will not accept a zero-amount transaction, so every discount bottoms out at 1 so'm. */
const MIN_CHARGE_TIYIN = 100;

/**
 * What a validated discount leaves to pay on a list price, in so'm.
 *
 * The checkout's own arithmetic (priceWithPromo, api/src/modules/promoCodes/eligibility.ts),
 * done in tiyin like the server does it, so the price on the button is the price Payme bills:
 * a percentage truncates, a fixed amount is capped at the price, and the charge floors at
 * 1 so'm. Anything that is not a valid discount (no answer, an invalid one, free days) leaves
 * the price alone. Whether the code's scope covers the plan is the caller's question.
 */
export function applyPromo(
  listSom: number,
  promo: Pick<
    ValidatePromoResponse,
    'valid' | 'discount_type' | 'discount_percent' | 'discount_amount_som'
  > | null,
): number {
  if (!promo?.valid || promo.discount_type === 'trial') return listSom;
  const listTiyin = Math.round(listSom * 100);
  const discountTiyin =
    promo.discount_type === 'fixed'
      ? Math.min(Math.round((promo.discount_amount_som ?? 0) * 100), listTiyin)
      : Math.trunc((listTiyin * promo.discount_percent) / 100);
  return Math.max(listTiyin - discountTiyin, MIN_CHARGE_TIYIN) / 100;
}

/**
 * The half-price code a pupil is given once their free week has run out.
 *
 * It is minted the first time somebody asks for it rather than pushed when the week ends,
 * because nothing in the platform fires when a subscription lapses — there is no scheduler, and
 * expiry is a date that gets compared against the present whenever anybody looks. So the asking
 * is the event.
 */
export interface PostTrialOffer {
  code: string;
  /** Rounded down: 9,900 of 359,000 is 97. */
  discount_percent: number;
  /** What Standard costs with it, in so'm. */
  price_uzs: number;
  /** One pupil's own code, or Rule 2's shared one that everybody is shown. */
  personal: boolean;
  /** The deadline for using it; a shared code may have none. */
  expires_at: string | null;
  /** When it was spent at checkout, or null while it is still good. */
  used_at: string | null;
}

export interface ActivateTrialResponse {
  activated: boolean;
  plan: string;
  expires_at: string | null;
  message: string;
}

@Injectable({ providedIn: 'root' })
export class PaymentService {
  private readonly api = inject(ApiClient);

  /** Once per page load: the live prices into TIER_PRICES. A failure keeps the defaults and lets the next page ask again. */
  loadPrices(): void {
    if (pricesAsked) return;
    pricesAsked = true;
    this.api.get<Partial<Record<SubscriptionTier, unknown>>>('/payments/prices').subscribe({
      next: (p) => {
        if (isPrice(p.basic) && isPrice(p.premium)) livePrices.set({ basic: p.basic, premium: p.premium });
      },
      error: () => {
        pricesAsked = false;
      },
    });
  }

  /** After the CRM changes a price: the pages in this tab show the new one at once. */
  setLivePrices(prices: Readonly<Record<SubscriptionTier, number>>): void {
    livePrices.set({ ...prices });
  }

  getStatus(): Observable<PaymentStatus> {
    return this.api.get<PaymentStatus>('/payments/status');
  }

  createPayment(tier: SubscriptionTier, promoCode?: string): Observable<CreatePaymentResponse> {
    return this.api.post<CreatePaymentResponse>('/payments/create', {
      tier,
      ...(promoCode ? { promo_code: promoCode } : {}),
    });
  }

  /** The same checkout through Rahmat (Multicard); `redirect_url` is its hosted payment page. */
  createMulticardPayment(
    tier: SubscriptionTier,
    promoCode?: string,
  ): Observable<CreatePaymentResponse> {
    return this.api.post<CreatePaymentResponse>('/payments/multicard/create', {
      tier,
      ...(promoCode ? { promo_code: promoCode } : {}),
    });
  }

  /**
   * The tier is the plan the pupil is looking at. Without it the server answers a fixed or
   * trial code as invalid, and a code scoped to the other plan says so.
   */
  validatePromo(code: string, tier: SubscriptionTier): Observable<ValidatePromoResponse> {
    return this.api.post<ValidatePromoResponse>('/promo-codes/validate', { code, tier });
  }

  /**
   * This pupil's own half-price code, or null.
   *
   * Null is the ordinary answer, not an error: they never took a free week, or are still inside
   * one. A new offer is minted for testers always and for everyone else only while the
   * post-trial rule is On; one already made is still returned after the rule goes Off.
   */
  getMyOffer(): Observable<PostTrialOffer | null> {
    return this.api.get<PostTrialOffer | null>('/promo-codes/my-offer');
  }

  /**
   * Spend a trial code: the week a mock sitting earned, or an admin's trial code. It never goes
   * through checkout: Payme cannot bill zero, so a 100% code would still charge the 1 so'm floor.
   */
  activateTrial(code: string): Observable<ActivateTrialResponse> {
    return this.api.post<ActivateTrialResponse>('/promo-codes/activate-trial', { code });
  }
}
