/**
 * The promo-code shapes, hand-copied from `packages/contracts/src/promoCodes.ts` as every type on
 * this side is: `web/` does not import the contracts package. Field order follows the contract,
 * which is the key order on the wire, so a diff against it stays readable.
 *
 * Only what a screen reads is here. The server-side schemas' defaults and transforms are noted
 * where the web has to reproduce them, never re-implemented.
 */

// ---------------------------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------------------------

/**
 * What a code gives. Not a column: the server reads it off the row.
 *   - `trial`   — free access for `duration_days`, no payment involved.
 *   - `fixed`   — `discount_amount_som` off the price; stored with `discount_percent = 0`.
 *   - `percent` — every other discount, including every code made before the other two existed.
 */
export type PromoDiscountType = 'percent' | 'fixed' | 'trial';

/** The paid plan a code may be spent on. `basic` is sold as Standard, `premium` as Pro. */
export type PromoScope = 'all' | 'basic' | 'premium';

/**
 * Who may spend an admin code: anyone (`public`), one pupil (`user`), the active members of one
 * teacher group (`group`), or every pupil in an active class of one head counselor (`centre`).
 * A code whose target has been deleted matches nobody — it never falls open to `public`.
 */
export type PromoTargetType = 'public' | 'user' | 'group' | 'centre';

/**
 * An admin code's state, most final first — a code that is both expired and switched off is
 * `expired`, because switching it back on would not revive it.
 */
export type PromoCodeStatus = 'expired' | 'exhausted' | 'inactive' | 'scheduled' | 'active';

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

/**
 * The body of POST /promo-codes. Every field past `max_uses` is new and has a server default
 * (`percent`, per-pupil 1, `all`, `public`), so a body of `{discount_percent}` alone still makes
 * the single-use public percentage code it always did. An empty or absent `code` is generated.
 *
 * The two dates take any offset; the form sends Tashkent wall time as `…+05:00`.
 */
export interface PromoCodeCreateBody {
  code?: string | null;
  description?: string | null;
  /** Required when `discount_type` is `percent`, ignored otherwise. 1..100. */
  discount_percent?: number | null;
  expires_at?: string | null;
  /** How many pupils may spend it. Null or absent: single-use. 1..100,000. */
  max_uses?: number | null;
  discount_type?: PromoDiscountType;
  /** So'm off, for a `fixed` code. 1..10,000,000, and below the cheapest plan in scope. */
  discount_amount_som?: number | null;
  /** Days of free access, for a `trial` code. 1..90. */
  duration_days?: number | null;
  /** Not spendable before this. Null means at once. */
  starts_at?: string | null;
  /** How many times one pupil may spend it. 1..100, never above `max_uses`; 1 on a trial code. */
  per_user_limit?: number;
  scope?: PromoScope;
  target_type?: PromoTargetType;
  /** A user, teacher group or head counselor id, by `target_type`. Ignored for `public`. */
  target_id?: number | null;
}

/**
 * The body of PATCH /promo-codes/:id. An absent key keeps what the code has; an explicit null
 * clears it. The server compares values rather than keys, so the form may resend a field that is
 * locked once the code is in use, provided it is unchanged.
 */
export interface PromoCodeUpdateBody {
  /** Upper-cased and trimmed by the server; an empty string is refused. */
  code?: string;
  description?: string | null;
  discount_type?: PromoDiscountType;
  discount_percent?: number | null;
  discount_amount_som?: number | null;
  duration_days?: number | null;
  starts_at?: string | null;
  expires_at?: string | null;
  max_uses?: number | null;
  per_user_limit?: number;
  scope?: PromoScope;
  target_type?: PromoTargetType;
  target_id?: number | null;
}

/** The body of PATCH /promo-codes/:id/toggle. No `is_active` flips the switch; one sets it. */
export interface PromoCodeToggleBody {
  is_active?: boolean;
}

/** The body of PUT /promo-codes/rules. All of them, every time — a PUT never half-applies. */
export interface PromoRulesUpdateBody {
  mock_trial_enabled: boolean;
  post_trial_enabled: boolean;
  /** 1..100. */
  post_trial_percent: number;
  entry_trial_enabled: boolean;
  /**
   * Rule 2's shared code, by its text. Sent only by the code box: left out, it stays as it was;
   * null or empty goes back to personal codes.
   */
  post_trial_code?: string | null;
}

/**
 * The body of POST /promo-codes/validate. Without `tier` a fixed or trial code answers invalid,
 * because a client that cannot name the plan cannot price one either.
 */
export interface ValidatePromoBody {
  code: string;
  tier?: 'basic' | 'premium' | null;
}

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

/** `PromoCodeResponse`. The fields after `created_at` are new; nothing above them moved. */
export interface PromoCodeResponse {
  id: number;
  code: string;
  description: string | null;
  /** 0 on a fixed code, 100 on a trial code; `discount_type` is what says which. */
  discount_percent: number;
  expires_at: string | null;
  /** The admin's on/off switch. */
  is_active: boolean;
  /** Who spent it — the most recent redeemer once a capped code has been spent more than once. */
  used_by_user_id: number | null;
  used_at: string | null;
  /** The cap, or null for the original single-use behaviour. */
  max_uses: number | null;
  /**
   * Spends so far. Only meaningful against `max_uses`: on an uncapped code it is 0 or 1 and
   * `used_by_user_id` is what the server's guard actually reads.
   */
  used_count: number;
  created_at: string;
  discount_type: PromoDiscountType;
  /** So'm off, for a `fixed` code; null otherwise. */
  discount_amount_som: number | null;
  /** Days of free access, for a `trial` code. */
  duration_days: number | null;
  starts_at: string | null;
  per_user_limit: number;
  scope: PromoScope;
  target_type: PromoTargetType;
  /** The id in whichever target column `target_type` names; null for public, or once deleted. */
  target_id: number | null;
}

/**
 * One admin code (`owner_user_id IS NULL`) as the admin screens show it. Every write route —
 * create, edit, toggle — answers with this, so the screen can put the answer straight into its
 * list without a reload.
 */
export interface AdminPromoCode extends PromoCodeResponse {
  /**
   * The target's name (a pupil's name or email, a group's name, a counselor's name or email).
   * Null for `public`, and null once the target has been deleted — then the code matches nobody.
   */
  target_name: string | null;
  status: PromoCodeStatus;
  /**
   * Someone has spent it, or an order carries it. Once true its name, type, value, plan and
   * audience are locked and it cannot be deleted, only switched off.
   */
  in_use: boolean;
}

/** One spend of one code, for the details dialog. */
export interface PromoCodeRedemptionRow {
  id: number;
  user_id: number | null;
  full_name: string | null;
  email: string | null;
  redeemed_at: string;
  /** When a cancelled payment gave the use back. The row stays, so the history does too. */
  released_at: string | null;
  order_id: number | null;
  order_status: string | null;
  amount_tiyin: number | null;
  discount_tiyin: number | null;
  /** Lower case: `basic` / `premium`. */
  plan: string | null;
}

/** GET /promo-codes/:id. */
export interface PromoCodeDetail extends AdminPromoCode {
  /** Newest first, capped at 200; `redemption_total` is the real count. */
  redemptions: PromoCodeRedemptionRow[];
  redemption_total: number;
}

/**
 * GET and PUT /promo-codes/rules. Off is not "nobody": the testers the `trial-promo` preview
 * feature names always get both. On is every pupil, from the next request.
 */
export interface PromoRules {
  /** A finished mock sitting earns a free-week code. */
  mock_trial_enabled: boolean;
  /** A pupil whose free week has run out is offered `post_trial_percent` off a paid plan. */
  post_trial_enabled: boolean;
  /**
   * Applies to offers minted from now on, and raises unspent offers already made the next time
   * they are read. Lowering it never takes an offer back.
   */
  post_trial_percent: number;
  /** One code from the Codes tab that every pupil is shown instead of a personal one, or null. */
  post_trial_code: string | null;
  post_trial_code_id: number | null;
  /** What Standard costs with Rule 2's offer, in so'm: the shared code's price, or the percent's. */
  post_trial_price_uzs: number;
  /** How long the free week a mock sitting earns lasts. Fixed; here so the screen can say it. */
  trial_days: number;
  /** Every pupil, new or old, gets `entry_trial_hours` of Standard the first time they open the platform. */
  entry_trial_enabled: boolean;
  entry_trial_hours: number;
  updated_by_user_id: number | null;
  updated_at: string | null;
}

/**
 * POST /promo-codes/validate. Always a 200; an unusable code is `valid: false` with one shared
 * message, except a code scoped to the other plan, which says so. The four fields after
 * `message` are new and null on an invalid answer.
 */
export interface ValidatePromoResponse {
  valid: boolean;
  discount_percent: number;
  message: string;
  discount_type: PromoDiscountType | null;
  discount_amount_som: number | null;
  duration_days: number | null;
  scope: PromoScope | null;
}

/** One promo code that was actually spent, and what happened to the pupil afterwards. */
export interface PromoRedemption {
  promo_code_id: number;
  code: string;
  discount_percent: number;
  used_at: string | null;
  user_id: number;
  full_name: string | null;
  email: string;
  /**
   * The paid order that carries this code. Null is not a bug: a Payme cancellation moves the
   * order out of 'paid' while leaving `promo_code_id` pointing here.
   */
  amount_tiyin: number | null;
  discount_tiyin: number | null;
  days: number | null;
  plan: string | null;
  /** Any later paid order by the same pupil. */
  paid_again: boolean;
  /** A later paid order that landed at or after the promo order's own days ran out. */
  renewed_after_expiry: boolean;
  next_paid_at: string | null;
}

/** Counted per pupil, against their most recent promo order. */
export interface PromoRetention {
  redeemed_users: number;
  paid_again: number;
  paid_again_after_expiry: number;
  /** Holding a live paid subscription right now, whatever they did in between. */
  still_paying: number;
  /** Mean days between the promo period ending and the next payment; null if nobody returned. */
  avg_gap_days: number | null;
}

/** The free-week codes mock sittings mint. An admin's own trial code is not counted here. */
export interface PromoTrialStats {
  minted: number;
  activated: number;
  expired_unused: number;
  activated_users: number;
  paid_after: number;
  paid_after_it_ended: number;
  /** Trials whose free days have not run out yet, so their verdict is still pending. */
  still_running: number;
}

/** One admin code's results, for the analytics leaderboard. */
export interface PromoTopCode {
  id: number;
  code: string;
  discount_type: PromoDiscountType;
  discount_percent: number;
  discount_amount_som: number | null;
  duration_days: number | null;
  /** Live spends: a use a cancelled payment gave back is not counted. */
  uses: number;
  paid_orders: number;
  revenue_tiyin: number;
  /** What the pupils did not pay — "money saved" from their side of the counter. */
  discount_tiyin: number;
}

/** GET /promo-codes/stats. */
export interface PromoCodeStats {
  generated_at: string;
  /** Admin codes only. `active` is spendable right now. */
  codes: { total: number; used: number; active: number; expired: number };
  money: { paid_orders: number; revenue_tiyin: number; discount_tiyin: number };
  /**
   * Twelve calendar months (`YYYY-MM`) in Tashkent time, oldest first, a quiet month a zero
   * rather than a gap. `used` counts live spends of admin codes.
   */
  monthly: { month: string; created: number; used: number; revenue_tiyin: number }[];
  /** Newest first, capped. `redemption_total` is the real count. */
  redemptions: PromoRedemption[];
  redemption_total: number;
  retention: PromoRetention;
  trial: PromoTrialStats;
  /** Up to ten admin codes, most used first, then most paid orders. */
  top_codes: PromoTopCode[];
  /** Of every paid Payme order, how many carried a code. `share_percent` to one decimal. */
  payme: { paid_orders: number; promo_orders: number; share_percent: number };
}

/**
 * One free-week code a mock sitting minted. The two dates are different things:
 *   - `expires_at` is the *claim deadline* — how long the pupil has to press Activate;
 *   - `access_ends_at` is when the claimed week runs out, null until it is claimed.
 */
export interface AdminTrialCode {
  id: number;
  code: string;
  user_id: number | null;
  full_name: string | null;
  email: string | null;
  /** When the mock sitting minted it. */
  created_at: string;
  /** The claim deadline, NOT the end of access. */
  expires_at: string | null;
  /** When the pupil pressed Activate, or null. */
  used_at: string | null;
  duration_days: number | null;
  /** `used_at + duration_days`, computed by the server so two screens cannot disagree. */
  access_ends_at: string | null;
  status: 'unclaimed' | 'running' | 'ended' | 'lapsed';
  /** When the reminder email about this code went out; a pupil is emailed about one code, once. */
  reminded_at: string | null;
}

/** One pupil's personal post-trial discount code. At most one per pupil, ever. */
export interface AdminPersonalOffer {
  id: number;
  code: string;
  user_id: number | null;
  full_name: string | null;
  email: string | null;
  discount_percent: number;
  created_at: string;
  expires_at: string | null;
  used_at: string | null;
  /** A paid order actually carries this code. False while it is only marked used. */
  paid: boolean;
  status: 'unused' | 'used' | 'expired';
}

/** GET /promo-codes/trials. Each list is capped and carries its own true count. */
export interface AdminTrialList {
  trials: AdminTrialCode[];
  trial_total: number;
  offers: AdminPersonalOffer[];
  offer_total: number;
}

// ---------------------------------------------------------------------------------------------
// The cross-field rules, as `promoCodeViolations` (./promo-codes.service) reads them
// ---------------------------------------------------------------------------------------------

/** The fields the cross-field rules read. Every one optional, so a partial form fits too. */
export interface PromoCodeFields {
  discount_type?: PromoDiscountType;
  discount_percent?: number | null;
  discount_amount_som?: number | null;
  duration_days?: number | null;
  starts_at?: string | null;
  expires_at?: string | null;
  max_uses?: number | null;
  per_user_limit?: number;
  target_type?: PromoTargetType;
  target_id?: number | null;
}

export interface PromoCodeViolation {
  field: keyof PromoCodeFields;
  /** Said to a person; the edit route answers with the same sentence as a 400. */
  message: string;
  /** A value the chosen type or audience needs and nobody gave. */
  missing: boolean;
}

// ---------------------------------------------------------------------------------------------
// Free-week reminder emails
// ---------------------------------------------------------------------------------------------

/**
 * GET /promo-codes/trial-reminders. Counted per pupil, not per code; `eligible` and the three
 * `excluded` buckets add up to `pupils_total`.
 */
export interface TrialReminderSummary {
  /** The server can send mail. False means Send and Send test answer 503. */
  configured: boolean;
  pupils_total: number;
  eligible: number;
  /** Of `eligible`, whose code has already lapsed and will be reopened. */
  lapsed: number;
  excluded: {
    already_emailed: number;
    paying: number;
    unsubscribed: number;
    no_inbox: number;
  };
  claim_days: number;
  sent_total: number;
  activated_after: number;
  last_sent_at: string | null;
}

/** POST /promo-codes/trial-reminders/send. The screen calls again with the cursor until done. */
export interface TrialReminderSendBody {
  limit: number;
  after_user_id: number;
}

export interface TrialReminderFailure {
  user_id: number;
  email: string;
  reason: string;
}

export interface TrialReminderSendResponse {
  sent: number;
  skipped: number;
  failed: TrialReminderFailure[];
  next_after_user_id: number;
  remaining: number;
  /** `rate_limited` is worth retrying in a few seconds; `quota` and `provider` are not. */
  stopped: 'rate_limited' | 'quota' | 'provider' | null;
  stopped_message: string | null;
}

/** GET /promo-codes/trial-reminders/preview: the email with the admin's name and a sample code. */
export interface TrialReminderPreview {
  subject: string;
  html: string;
  text: string;
}

/** POST /promo-codes/trial-reminders/test. */
export interface TrialReminderTestResponse {
  to: string;
  message: string;
}

/** POST /promo-codes/trial-reminders/send-to: the real email to up to 20 named pupils. */
export interface TrialReminderSendToResult {
  email: string;
  /** Null when no account has this email. */
  user_id: number | null;
  status: 'sent' | 'not_sent' | 'failed';
  /** Why not, or the provider's words. Null when sent. */
  reason: string | null;
}

export interface TrialReminderSendToResponse {
  results: TrialReminderSendToResult[];
}

// ---------------------------------------------------------------------------------------------
// The discount email ("95% chegirma sizga berildi")
// ---------------------------------------------------------------------------------------------

/**
 * GET /promo-codes/offer-emails. `eligible` and the four `excluded` buckets add up to
 * `pupils_total`. Send, send-to, preview and test answer the TrialReminder* shapes.
 */
export interface OfferEmailSummary {
  configured: boolean;
  /** Rule 2. Off means the send routes refuse: the email promises what Rule 2 mints. */
  offer_enabled: boolean;
  percent: number;
  /** Rule 2's shared code, which the email prints, or null when each pupil gets their own. */
  code: string | null;
  price_full_uzs: number;
  price_offer_uzs: number;
  entry_trial_enabled: boolean;
  entry_trial_hours: number;
  pupils_total: number;
  eligible: number;
  excluded: {
    already_emailed: number;
    paying: number;
    offer_used: number;
    unsubscribed: number;
    no_inbox: number;
  };
  sent_total: number;
  /** Of `sent_total`, who spent their discount after the email. */
  bought_after: number;
  last_sent_at: string | null;
}
