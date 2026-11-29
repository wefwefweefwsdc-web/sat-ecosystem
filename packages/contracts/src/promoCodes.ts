/**
 * Port of the Pydantic models declared inline in backend/app/api/v1/endpoints/promo_codes.py.
 *
 * All four routes carry a `response_model`, so every datetime here is Pydantic's own
 * serialisation — a trailing `Z`, never the `+00:00` that a bare-dict route would emit. The
 * interfaces record the field order, because that is the key order the JSON comes out in.
 *
 * `PromoCodeResponse` omits `updated_at` and `created_by_user_id`: both are on the ORM row,
 * neither is declared on the model, so neither ever reaches a client.
 *
 * Everything past the Python's four routes — fixed and trial codes, targeting, plan scope, the
 * start date, the per-pupil limit, editing, the on/off switch and the automatic rules — is new
 * to this API. Those fields are appended after the Python's, never interleaved, so a client
 * that reads the old shape by position or by name still finds what it always found.
 */
import { z } from "zod";
import { PyBool } from "./common";
import { pyDatetime, pyDatetimeUnset } from "./datetime";

// ---------------------------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------------------------

/**
 * What a code gives. Not a column: it is read off the row, so no two places can disagree.
 *   - `trial`   — `kind = 'trial'`: free access for `duration_days`, no payment involved.
 *   - `fixed`   — a discount with `discount_amount_tiyin` set: that many so'm off the price.
 *                 Stored with `discount_percent = 0`, so a reader that knows only percentages
 *                 applies nothing rather than something wrong.
 *   - `percent` — every other discount, including every code made before this existed.
 */
export const PromoDiscountType = z.enum(["percent", "fixed", "trial"]);
export type PromoDiscountType = z.infer<typeof PromoDiscountType>;

/** The paid plan a code may be spent on. `basic` is sold as Standard, `premium` as Pro. */
export const PromoScope = z.enum(["all", "basic", "premium"]);
export type PromoScope = z.infer<typeof PromoScope>;

/**
 * Who may spend an admin code.
 *   - `public` — anyone signed in.
 *   - `user`   — one pupil.
 *   - `group`  — every pupil with an active enrollment in one teacher group that is itself
 *                active and not archived.
 *   - `centre` — every pupil in any active class of one head counselor: a learning centre.
 * The target's id lives in a column of its own per kind, each `ON DELETE SET NULL`, and a code
 * whose target has gone matches nobody — it never falls open to `public`.
 */
export const PromoTargetType = z.enum(["public", "user", "group", "centre"]);
export type PromoTargetType = z.infer<typeof PromoTargetType>;

/**
 * An admin code's state, most final first — a code that is both expired and switched off is
 * `expired`, because switching it back on would not revive it.
 */
export type PromoCodeStatus = "expired" | "exhausted" | "inactive" | "scheduled" | "active";

// ---------------------------------------------------------------------------------------------
// The rules a code's fields have to satisfy together
// ---------------------------------------------------------------------------------------------

/** The fields the cross-field rules read. Every one optional, so a partial edit fits too. */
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
  /** Said to a person — the PATCH route answers with it as a 400. */
  message: string;
  /** A value the chosen type or audience needs and nobody gave; a create reports "Field required". */
  missing: boolean;
}

/**
 * Every way a set of promo-code fields can be inconsistent with itself.
 *
 * One function for both writes. A create runs it on the body inside the schema, so a mistake is
 * a 422 in FastAPI's shape; an edit cannot, because the body is only the part that changes, so
 * the route runs it again on the row merged with the edit and answers with a 400.
 */
export function promoCodeViolations(v: PromoCodeFields): PromoCodeViolation[] {
  const out: PromoCodeViolation[] = [];
  const type = v.discount_type ?? "percent";
  if (type === "percent" && v.discount_percent == null) {
    out.push({ field: "discount_percent", message: "A percentage discount needs discount_percent", missing: true });
  }
  if (type === "fixed" && v.discount_amount_som == null) {
    out.push({ field: "discount_amount_som", message: "A fixed discount needs discount_amount_som", missing: true });
  }
  if (type === "trial" && v.duration_days == null) {
    out.push({ field: "duration_days", message: "A free-trial code needs duration_days", missing: true });
  }
  if ((v.target_type ?? "public") !== "public" && v.target_id == null) {
    out.push({ field: "target_id", message: "Choose who this code is for", missing: true });
  }
  const perUser = v.per_user_limit ?? 1;
  if (type === "trial" && perUser > 1) {
    // The free week is once per pupil for life, whichever code pays for it.
    out.push({ field: "per_user_limit", message: "A free-trial code can be used once per pupil", missing: false });
  } else if (perUser > (v.max_uses ?? 1)) {
    out.push({
      field: "per_user_limit",
      message: "The per-pupil limit cannot be higher than the total number of uses",
      missing: false,
    });
  }
  if (v.starts_at && v.expires_at && Date.parse(v.starts_at) >= Date.parse(v.expires_at)) {
    out.push({ field: "starts_at", message: "The start date must be before the end date", missing: false });
  }
  return out;
}

function reportViolations(v: PromoCodeFields, ctx: z.RefinementCtx): void {
  for (const problem of promoCodeViolations(v)) {
    if (problem.missing) {
      ctx.addIssue({
        code: "custom",
        message: "Field required",
        path: [problem.field],
        params: { pydantic: "missing" },
      });
    } else {
      ctx.addIssue({ code: "custom", message: problem.message, path: [problem.field] });
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

/**
 * `PromoCodeCreate`. The `code` validator is `v.strip().upper() if v else None`, in Pydantic's
 * default "after" mode — so `max_length=64` is measured on the RAW string, before the strip.
 * `.max(64)` therefore has to come before `.transform()`: a 66-character value with two
 * trailing spaces is a 422 on the Python side, not an accepted-and-trimmed 64.
 *
 * The falsy short-circuit is why `""` becomes `null` while `"   "` becomes `""` — and an empty
 * string is itself falsy at the call site, so both end up auto-generated. Reproduced, not
 * smoothed over.
 *
 * The model is not `extra="forbid"`, so unknown keys are ignored rather than rejected.
 *
 * Everything after `max_uses` is new. Each new field has a default that reproduces the old
 * code, so the Python's body — `{discount_percent, expires_at}` and nothing else — still makes a
 * public, all-plans, single-use percentage code, and a missing `discount_percent` is still the
 * same "Field required" 422 it always was.
 */
export const PromoCodeCreate = z
  .object({
    code: z
      .string()
      .max(64)
      .nullable()
      .optional()
      .transform((v) => (v ? v.trim().toUpperCase() : null)),
    description: z.string().max(255).nullable().optional(),
    /** Required when `discount_type` is `percent`, ignored otherwise. */
    discount_percent: z.number().int().min(1).max(100).nullable().optional(),
    expires_at: pyDatetime(),
    /**
     * How many pupils may spend this code. The one field here the Python never had.
     *
     * Optional and nullable, and both mean the same thing: no cap was asked for, so the code is
     * single-use exactly as every code before it was. Only a number changes the spend path.
     *
     * The floor is 1 rather than 0 because a code nobody may use is not a code, and the ceiling
     * is arbitrary — it is there so a slipped keystroke in a number box cannot mint something
     * effectively unlimited without anyone noticing.
     */
    max_uses: z.number().int().min(1).max(100_000).nullable().optional(),
    discount_type: PromoDiscountType.default("percent"),
    /** So'm off, for a `fixed` code. Stored in tiyin; must be below the cheapest plan it can buy. */
    discount_amount_som: z.number().int().min(1).max(10_000_000).nullable().optional(),
    /** Days of free access, for a `trial` code. */
    duration_days: z.number().int().min(1).max(90).nullable().optional(),
    /** Not spendable before this. Null means at once. */
    starts_at: pyDatetime(),
    /** How many times one pupil may spend it. Never more than `max_uses`. */
    per_user_limit: z.number().int().min(1).max(100).default(1),
    scope: PromoScope.default("all"),
    target_type: PromoTargetType.default("public"),
    /** A user, teacher group or head counselor id, by `target_type`. Ignored for `public`. */
    target_id: z.number().int().nullable().optional(),
  })
  .superRefine(reportViolations);
export type PromoCodeCreate = z.infer<typeof PromoCodeCreate>;

/**
 * The body of PATCH /promo-codes/:id. Admin only, and new.
 *
 * Every key optional and an absent key means "leave it alone"; for the two dates and the
 * nullable numbers an explicit `null` means "clear it". The web sends its whole form, so the
 * route compares values rather than keys: resending a locked field unchanged is not a change.
 *
 * The cross-field rules cannot run here — half of the fields they read may be on the row
 * rather than in the body — so the route runs `promoCodeViolations` on the merged result.
 */
export const PromoCodeUpdate = z
  .object({
    code: z
      .string()
      .max(64)
      .optional()
      .transform((v) => (v === undefined ? undefined : v.trim().toUpperCase())),
    description: z.string().max(255).nullable().optional(),
    discount_type: PromoDiscountType.optional(),
    discount_percent: z.number().int().min(1).max(100).nullable().optional(),
    discount_amount_som: z.number().int().min(1).max(10_000_000).nullable().optional(),
    duration_days: z.number().int().min(1).max(90).nullable().optional(),
    starts_at: pyDatetimeUnset(),
    expires_at: pyDatetimeUnset(),
    max_uses: z.number().int().min(1).max(100_000).nullable().optional(),
    per_user_limit: z.number().int().min(1).max(100).optional(),
    scope: PromoScope.optional(),
    target_type: PromoTargetType.optional(),
    target_id: z.number().int().nullable().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.code === "") ctx.addIssue({ code: "custom", message: "The code cannot be empty", path: ["code"] });
  });
export type PromoCodeUpdate = z.infer<typeof PromoCodeUpdate>;

/**
 * The body of PATCH /promo-codes/:id/toggle. Admin only. Optional as a whole: with no body, or
 * no `is_active`, the switch flips; with one, it is set — so a double-click cannot undo itself.
 */
export const PromoCodeToggle = z.object({
  is_active: PyBool.optional(),
});
export type PromoCodeToggle = z.infer<typeof PromoCodeToggle>;

/**
 * The body of PUT /promo-codes/rules. Admin only. Both switches and the percent, every time:
 * the screen always holds all three, and a PUT that half-applied would be worse than a 422.
 */
export const PromoRulesUpdate = z.object({
  mock_trial_enabled: PyBool,
  post_trial_enabled: PyBool,
  post_trial_percent: z.number().int().min(1).max(100),
  // Optional, unlike the three above: a screen deployed before this switch existed sends only
  // those, and a missing value keeps whatever is stored rather than turning the day off.
  entry_trial_enabled: PyBool.optional(),
  // Rule 2's shared code, by its text. Optional for the same reason: missing keeps what is set.
  // Null or empty clears it, and Rule 2 goes back to minting a personal code at the percent.
  post_trial_code: z.string().trim().max(64).nullable().optional(),
});
export type PromoRulesUpdate = z.infer<typeof PromoRulesUpdate>;

/**
 * The body of POST /promo-codes/end-trial. Admin only.
 *
 * One pupil, named by id rather than by email: the caller is the Testers screen, which already
 * holds the row it is acting on, and `POST /users/grant-subscription` only takes an email
 * because it is typed into a box by hand — this one never is.
 */
export const EndTrialRequest = z.object({
  user_id: z.number().int(),
});
export type EndTrialRequest = z.infer<typeof EndTrialRequest>;

/**
 * `ValidatePromoRequest` — a bare required string; the handler, not the model, trims and
 * upper-cases it.
 *
 * `tier` is new and optional: the plan the pupil is looking at. Without it a fixed or trial code
 * answers invalid, because a client too old to send it is too old to price one either — it
 * would show a percentage it cannot compute. A code scoped to the other plan says so.
 */
export const ValidatePromoRequest = z.object({
  code: z.string(),
  tier: z.enum(["basic", "premium"]).nullable().optional(),
});
export type ValidatePromoRequest = z.infer<typeof ValidatePromoRequest>;

/**
 * The body of POST /promo-codes/activate-trial. Same shape as ValidatePromoRequest and
 * deliberately not the same schema: this one redeems, and a route that changes what a pupil
 * is entitled to should not share a validator with one that only looks.
 */
export const ActivateTrialRequest = z.object({
  code: z.string(),
});
export type ActivateTrialRequest = z.infer<typeof ActivateTrialRequest>;

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

/** `PromoCodeResponse` — declaration order is the key order on the wire. */
export interface PromoCodeResponse {
  id: number;
  code: string;
  description: string | null;
  /**
   * 1..100, enforced by the schema only — the column carries no CHECK constraint. 0 on a fixed
   * code, 100 on a trial code; `discount_type` is what says which.
   */
  discount_percent: number;
  expires_at: string | null;
  /** The admin's on/off switch, PATCH /promo-codes/:id/toggle. */
  is_active: boolean;
  /** Who spent it — the most recent redeemer once a capped code has been spent more than once. */
  used_by_user_id: number | null;
  used_at: string | null;
  /** The cap, or null for the original single-use behaviour. */
  max_uses: number | null;
  /**
   * How many spends have happened. Only meaningful against `max_uses`: on an uncapped code it
   * is 0 or 1 and the `used_by_user_id IS NULL` guard is what actually decides.
   */
  used_count: number;
  created_at: string;
  // ---- new: nothing above this line moved --------------------------------------------------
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
 * One admin code as the admin screens show it: the row, plus what the table needs to render it
 * without a second request. Every write route answers with this too, so the screen can put the
 * answer straight into its list.
 *
 * "Admin code" means `owner_user_id IS NULL` — the codes a person made. The free-week codes a
 * mock sitting mints and the half-price offers that follow one each belong to a pupil, and live
 * on GET /promo-codes/trials instead.
 */
export interface AdminPromoCode extends PromoCodeResponse {
  /**
   * Who the target is, for a person to read: a pupil's name (or email), a group's name, a head
   * counselor's name. Null for `public`, and null when the target has been deleted — which the
   * screen shows as such, because such a code now matches nobody.
   */
  target_name: string | null;
  status: PromoCodeStatus;
  /**
   * Someone has spent it, or an order carries it. Once true, what the code *is* — its name,
   * type, value, plan and audience — can no longer be edited and the code cannot be deleted,
   * only switched off: a pupil already paid on the strength of those.
   */
  in_use: boolean;
}

/** One spend of one code, for the admin details dialog. */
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
  plan: string | null;
}

/** The answer to GET /promo-codes/:id. Admin only. */
export interface PromoCodeDetail extends AdminPromoCode {
  /** Newest first, capped; `redemption_total` is the real count. */
  redemptions: PromoCodeRedemptionRow[];
  redemption_total: number;
}

/**
 * The two automatic rules, GET and PUT /promo-codes/rules. Admin only.
 *
 * Off is not "nobody": the testers the `trial-promo` preview feature names always get both, so
 * the flow can be tried in production before anyone else sees it. On is every pupil, from the
 * next request — there is no deploy between flipping a switch and it taking effect.
 */
export interface PromoRules {
  /** A finished mock sitting earns a free-week code. */
  mock_trial_enabled: boolean;
  /** A pupil whose free week has run out is offered `post_trial_percent` off a paid plan. */
  post_trial_enabled: boolean;
  /** The percent a personal offer is minted at, when no shared code is set. */
  post_trial_percent: number;
  /**
   * The shared code Rule 2 offers every pupil instead of minting a personal one, or null. An
   * ordinary code from the Codes tab, so its amount, deadline and limits are set there.
   */
  post_trial_code: string | null;
  post_trial_code_id: number | null;
  /** What Standard costs under Rule 2, in so'm: with the shared code, or at the percent. */
  post_trial_price_uzs: number;
  /** How long the free week a mock sitting earns lasts. Fixed; here so the screen can say it. */
  trial_days: number;
  /** Every pupil is given `entry_trial_hours` of Standard the first time they open the platform. */
  entry_trial_enabled: boolean;
  /** Fixed; here so the screen can say it. */
  entry_trial_hours: number;
  updated_by_user_id: number | null;
  updated_at: string | null;
}

/**
 * `ValidatePromoResponse`. Always delivered with a 200 — an unusable code is `valid: false`,
 * not a 4xx — and every failure shares one message so the endpoint cannot be used to
 * enumerate codes. The one exception is a code that would work on the other plan, which says
 * so: by then the caller has already proved they hold a good code.
 *
 * The four fields after `message` are new and null on an invalid answer.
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
   * The paid order that carries this code. Null is possible and is not a bug: a code is marked
   * used the moment it is spent, and a Payme cancellation moves the order out of 'paid' while
   * leaving `promo_code_id` pointing here.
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

/**
 * Did the discount buy a customer, or only a cheap month?
 *
 * Every count is over *pupils*, not codes, and each pupil is counted once against their most
 * recent promo order. `paid_again_after_expiry` is the strict reading of the question and the
 * one worth watching: a second payment that lands before the discounted period is even over is
 * a top-up, not a renewal.
 */
export interface PromoRetention {
  redeemed_users: number;
  paid_again: number;
  paid_again_after_expiry: number;
  /** Holding a live paid subscription right now, whatever they did in between. */
  still_paying: number;
  /** Mean days between the promo period ending and the next payment; null if nobody returned. */
  avg_gap_days: number | null;
}

/**
 * The free-week codes mock sittings mint, one per pupil. They stay out of the codes list — one is
 * minted per sitting, so they would bury the hand-made ones (an admin's own trial code is in the
 * list, and is not counted here) — but they are where the retention question is most
 * interesting, because the pupil paid nothing the first time.
 */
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

/** One admin code's results, for the analytics tab's leaderboard. */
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

/** The answer to GET /promo-codes/stats. Admin only. */
export interface PromoCodeStats {
  generated_at: string;
  /** Admin codes only — see `AdminPromoCode`. `active` is spendable right now. */
  codes: { total: number; used: number; active: number; expired: number };
  money: { paid_orders: number; revenue_tiyin: number; discount_tiyin: number };
  /**
   * Twelve calendar months in Tashkent time, oldest first, backfilled so a quiet month is a
   * zero not a gap. `used` counts live spends of admin codes.
   */
  monthly: { month: string; created: number; used: number; revenue_tiyin: number }[];
  /** Newest first, capped. `redemption_total` is the real count so the UI can say so. */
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
 * The answer to POST /promo-codes/activate-trial.
 *
 * Unlike `/validate` this one does use status codes: it is authenticated, it names the caller
 * in its WHERE clause, and a code that is not theirs is not a code they could have enumerated
 * — so a 400 leaks nothing here, and a silent 200 would leave the banner unable to say what
 * went wrong. Every rejection still shares one message.
 *
 * `plan` and `expires_at` are read back from the subscription after the grant rather than
 * computed, because a pupil who already held a longer or higher subscription keeps it: the
 * trial extends, it never demotes.
 */
export interface ActivateTrialResponse {
  activated: boolean;
  plan: string;
  expires_at: string | null;
  message: string;
}

// ---------------------------------------------------------------------------------------------
// The half-price offer that follows the free week
// ---------------------------------------------------------------------------------------------

/**
 * The pupil's own discount code, from GET /promo-codes/my-offer. Null when they have not
 * finished a free week yet, or when the feature is not theirs to see.
 *
 * `owner_user_id` is not on the wire and does not need to be: the route only ever answers with
 * the caller's own code. What matters about ownership is on the *server* side of both spend
 * paths — /validate and the checkout claim each match owner_user_id against the caller, which
 * is the only thing stopping a personal code from being a bearer token.
 */
export interface PostTrialOffer {
  code: string;
  /** Rounded down, for a shared code that takes a fixed amount off: 9,900 of 359,000 is 97. */
  discount_percent: number;
  /** What Standard costs with it, in so'm. */
  price_uzs: number;
  /** False for Rule 2's shared code, which every pupil is shown; true for one minted for this pupil. */
  personal: boolean;
  /** The deadline for using it. Null only for a shared code its admin gave no end date. */
  expires_at: string | null;
  /** When it was spent at checkout, or null while it is still good. */
  used_at: string | null;
}

/**
 * One free-week code a mock sitting minted, for the admin table. The codes list shows only the
 * codes a person made, so these would otherwise only ever be counted, never seen.
 *
 * The two dates are different things and the table has to label them as such, because reading
 * one as the other is the obvious mistake:
 *   - `expires_at` is the *claim deadline* — how long the pupil has to press Activate.
 *   - `access_ends_at` is when the week they claimed runs out, and is null until they claim.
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
  /** `used_at + duration_days`, computed here so two clients cannot disagree about it. */
  access_ends_at: string | null;
  /**
   * `unclaimed` — still good, nobody has pressed Activate.
   * `running` — claimed, and the free days have not run out.
   * `ended` — claimed, and they have.
   * `lapsed` — never claimed, and the deadline has passed.
   */
  status: "unclaimed" | "running" | "ended" | "lapsed";
  /**
   * When the free-week reminder email about *this* code was accepted by the mail provider, or
   * null. A pupil is emailed once, about their newest unclaimed code, so at most one of their
   * codes ever carries a date here.
   */
  reminded_at: string | null;
}

/**
 * One personal half-price code, for the admin table. There is at most one per pupil for ever —
 * `uq_promo_codes_owner_discount` is a partial unique index on `owner_user_id`, and it is also
 * the idempotency key the minter inserts blind against.
 */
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
  status: "unused" | "used" | "expired";
}

/**
 * The answer to GET /promo-codes/trials. Admin only.
 *
 * Both families in one payload because they are one story told twice — a pupil earns a week,
 * spends it, and is offered half off what comes next — and because the Testers screen needs
 * both to say what state an account is in.
 *
 * Each list is capped and each carries its own true count, the same shape /stats already uses
 * for `redemptions` / `redemption_total`, so the table can say it is showing part of a list
 * rather than quietly ending.
 */
export interface AdminTrialList {
  trials: AdminTrialCode[];
  trial_total: number;
  offers: AdminPersonalOffer[];
  offer_total: number;
}

/**
 * The answer to POST /promo-codes/end-trial. Admin only.
 *
 * Deliberately a report rather than a bare 204. Ending a trial is three separate facts and any
 * of them can independently be "no": the subscription may not have been trial-funded, the offer
 * may already have existed, and the pupil may never have taken a week at all. A screen that
 * says "done" without saying which of those happened is a screen nobody can test against.
 */
export interface EndTrialResponse {
  user_id: number;
  email: string;
  full_name: string | null;
  /** Backdated so the half-price offer is immediately due. Never null in a success. */
  trial_redeemed_at: string;
  /**
   * False when the pupil's subscription was funded by a real payment or an admin grant. The
   * free week is ended either way — but a purchase is never cut short to end one.
   */
  subscription_ended: boolean;
  /** The half-price code, minted now if it did not already exist. Null only if minting failed. */
  offer: PostTrialOffer | null;
}

// ---------------------------------------------------------------------------------------------
// Free-week reminder emails
// ---------------------------------------------------------------------------------------------

/**
 * The answer to GET /promo-codes/trial-reminders. Admin only.
 *
 * Counted per pupil, not per code: a pupil who sat three mocks holds three codes but gets one
 * email, about the newest. Every pupil who still holds an unclaimed free-week code and has never
 * had a free week is in exactly one of `eligible` and the three `excluded` buckets, so the four
 * add up to `pupils_total`.
 */
export interface TrialReminderSummary {
  /** Whether this server can send mail at all. False means Send answers 503. */
  configured: boolean;
  /** Pupils with an unclaimed code who never had a free week. */
  pupils_total: number;
  /** Those the next Send would email. */
  eligible: number;
  /** Of `eligible`, whose code has already lapsed. Sending reopens it for `claim_days`. */
  lapsed: number;
  excluded: {
    /** Already sent this email. It goes to each pupil once, ever. */
    already_emailed: number;
    /** A paid plan is running, so a free week is not what to offer them. */
    paying: number;
    /** Asked for no more bulk email, from an email's unsubscribe link or button. */
    unsubscribed: number;
    /** A login the account generator made: there is no inbox behind it. */
    no_inbox: number;
  };
  /** Every emailed code is left claimable for at least this many days after the send. */
  claim_days: number;
  /** Reminders the mail provider accepted, ever. */
  sent_total: number;
  /** Of those pupils, how many have activated their free week since. */
  activated_after: number;
  last_sent_at: string | null;
}

/**
 * The body of POST /promo-codes/trial-reminders/send. Admin only.
 *
 * One call mails at most `limit` pupils, in user-id order, starting after `after_user_id`, and
 * the screen keeps calling with the `next_after_user_id` it is handed until `remaining` is 0. A
 * run is a sequence of short requests rather than one long one, so a closed tab or a deploy
 * stops it cleanly between pupils, and the cursor is what keeps a run from retrying, again and
 * again, an address that has just failed.
 */
export const TrialReminderSendRequest = z.object({
  limit: z.number().int().min(1).max(50).default(20),
  after_user_id: z.number().int().min(0).default(0),
});
export type TrialReminderSendRequest = z.infer<typeof TrialReminderSendRequest>;

/**
 * The body of POST /promo-codes/trial-reminders/send-to. Admin only.
 *
 * The real email to up to 20 named pupils, to check the whole path before the big send. Same
 * rules as the big send except that any role is allowed, and the same once-ever rule.
 */
export const TrialReminderSendToRequest = z.object({
  emails: z.array(z.string().max(255)).min(1).max(20),
});
export type TrialReminderSendToRequest = z.infer<typeof TrialReminderSendToRequest>;

/** One address's answer, in the order they were given (duplicates and blanks dropped). */
export interface TrialReminderSendToResult {
  email: string;
  /** Null when no account has this email. */
  user_id: number | null;
  status: "sent" | "not_sent" | "failed";
  /** Why it was not sent, or the provider's words when it failed. Null when sent. */
  reason: string | null;
}

/** The answer to POST /promo-codes/trial-reminders/send-to. */
export interface TrialReminderSendToResponse {
  results: TrialReminderSendToResult[];
}

/** One pupil the provider refused this call, released so a later run tries them again. */
export interface TrialReminderFailure {
  user_id: number;
  email: string;
  reason: string;
}

/** The answer to POST /promo-codes/trial-reminders/send. */
export interface TrialReminderSendResponse {
  /** Accepted by the mail provider. */
  sent: number;
  /** Claimed by another admin's run, or no longer eligible by the time their turn came. */
  skipped: number;
  failed: TrialReminderFailure[];
  /** Pass back as `after_user_id` to carry on. */
  next_after_user_id: number;
  /** Eligible pupils still after the cursor. */
  remaining: number;
  /**
   * Why this call stopped before `limit`, or null.
   *   - `rate_limited` — the provider asked to slow down; carrying on in a few seconds is fine.
   *   - `quota` — the plan's daily or monthly allowance is spent; carry on tomorrow.
   *   - `provider` — the provider refused the account itself (key, sender domain) or kept failing.
   */
  stopped: "rate_limited" | "quota" | "provider" | null;
  /** The provider's own words for `stopped`, or null. */
  stopped_message: string | null;
}

/** GET /promo-codes/trial-reminders/preview: the email as a pupil would get it, with sample data. */
export interface TrialReminderPreview {
  subject: string;
  html: string;
  text: string;
}

/** POST /promo-codes/trial-reminders/test: the sample went to the admin's own address. */
export interface TrialReminderTestResponse {
  to: string;
  message: string;
}

// ---------------------------------------------------------------------------------------------
// The discount email ("95% chegirma sizga berildi")
// ---------------------------------------------------------------------------------------------
//
// Sent, test-sent and previewed exactly as the free-week reminder is, so the request and answer
// shapes above are reused as they stand: TrialReminderSendRequest / SendResponse for the big
// send, TrialReminderSendToRequest / SendToResponse for named pupils, TrialReminderPreview and
// TrialReminderTestResponse. Only the summary differs.

/**
 * The answer to GET /promo-codes/offer-emails. Admin only.
 *
 * Every active pupil is in exactly one of `eligible` and the three `excluded` buckets, so the
 * four add up to `pupils_total`.
 */
export interface OfferEmailSummary {
  /** Whether this server can send mail at all. False means Send answers 503. */
  configured: boolean;
  /** Rule 2 must be On: the email promises the discount, and Rule 2 is what mints it. */
  offer_enabled: boolean;
  /** Rule 2's percent, which the email states (rounded down, for a shared fixed-amount code). */
  percent: number;
  /** Rule 2's shared code, which the email prints, or null when each pupil gets their own. */
  code: string | null;
  /** Standard's price, and what it comes to at `percent` off, in so'm. */
  price_full_uzs: number;
  price_offer_uzs: number;
  /** Whether the email may also promise the free day: the entry-trial switch is On. */
  entry_trial_enabled: boolean;
  entry_trial_hours: number;
  /** Active pupils. */
  pupils_total: number;
  /** Those the next Send would email. */
  eligible: number;
  excluded: {
    /** Already sent this email. It goes to each pupil once, ever. */
    already_emailed: number;
    /** A paid plan (or an admin's grant) is running. */
    paying: number;
    /** Already spent a personal discount; there is never a second one to offer. */
    offer_used: number;
    /** Asked for no more bulk email, from an email's unsubscribe link or button. */
    unsubscribed: number;
    /** A login the account generator made: there is no inbox behind it. */
    no_inbox: number;
  };
  /** Emails the mail provider accepted, ever. */
  sent_total: number;
  /** Of those pupils, how many have since bought with their discount. */
  bought_after: number;
  last_sent_at: string | null;
}
