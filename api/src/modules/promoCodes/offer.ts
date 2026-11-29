/**
 * The half-price code a pupil is offered once their free week has run out.
 *
 * The shape is deliberately the trial minter's, one file over in `attempts/service.ts`, because
 * the two problems are the same problem: mint at most one row per owner, from a call site that
 * may run twice, without a transaction and without a read-then-write. Both lean on a partial
 * unique index and an `ON CONFLICT DO NOTHING` that is re-read when it inserts nothing. Here the
 * index is `uq_promo_codes_owner_discount` (`db/migrations.ts`) — one `kind='discount'` row per
 * `owner_user_id`, for ever.
 *
 * Two things this is NOT:
 *
 *   - It is not scheduled. There is no scheduler anywhere in this codebase — nothing fires when
 *     a subscription lapses, and expiry is a WHERE predicate evaluated at read time in half a
 *     dozen places. So the offer is minted lazily, the first time somebody asks whether it
 *     exists, exactly as the trial code is minted by a read of the results page.
 *   - It is not a trial code with a different number on it. `kind` is `'discount'`, so it is
 *     spendable at checkout and nowhere else, and it carries no `duration_days`: it buys a
 *     cheaper plan, not free days.
 *
 * The code IS personal, and that is load-bearing rather than cosmetic. `owner_user_id` is only
 * a real restriction because every path that judges a code checks it — `/validate`, the checkout
 * in `payments/routes.ts` and `/activate-trial` all ask `checkEligibility` in ./eligibility, which
 * refuses an owned code to anybody but its owner. Minting these without that check would turn
 * every code into a bearer token for whoever read it over a shoulder.
 */
import { and, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { type PostTrialOffer } from "@sat/contracts";
import { tierPricesCached } from "../../lib/tierPrices";
import { db, schema } from "../../db/client";
import { iso } from "../../lib/serialize";
import { TRIAL_DURATION_DAYS } from "../attempts/service";
import { checkEligibility, priceWithPromo, reclaimableUses } from "./eligibility";

/** The entry trial's length, in ms. Kept here, not imported from ./rules, which imports this file. */
const ENTRY_TRIAL_MS = 24 * 60 * 60 * 1000;

const { promo_codes } = schema;

const DAY_MS = 24 * 60 * 60 * 1000;

/** How much the offer takes off when the admin has not said otherwise — the seeded
 * `promo_settings.post_trial_percent`, and what an older caller that names no percent gets. */
export const POST_TRIAL_DISCOUNT = 50;

/** How long the pupil has to use it, from the moment it is minted. */
export const POST_TRIAL_OFFER_DAYS = 30;

/** No I/O/0/1 — the same alphabet the trial codes use, and for the same reason: these get read
 * off a screen and typed into a box on a phone. */
const OFFER_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** `SAT50-XXXXXX`, or `SAT30-` at 30%. A distinct prefix from `TRIAL-7D-`, so an admin reading a
 * list of codes can tell at a glance which family a row belongs to without looking at `kind`. */
function generateOfferCode(percent: number): string {
  const buf = new Uint8Array(6);
  crypto.getRandomValues(buf);
  let out = "";
  for (const b of buf) out += OFFER_ALPHABET[b % OFFER_ALPHABET.length];
  return `SAT${percent}-${out}`;
}

/** What Standard costs with this code, in so'm, and the percent that comes to, rounded down. */
export function standardPriceWith(row: { discount_percent: number; discount_amount_tiyin: number | null }): {
  price_uzs: number;
  percent: number;
} {
  const listTiyin = tierPricesCached().basic * 100;
  const { discountTiyin, chargedTiyin } = priceWithPromo({ kind: "discount", ...row }, listTiyin);
  return { price_uzs: Math.trunc(chargedTiyin / 100), percent: Math.floor((discountTiyin * 100) / listTiyin) };
}

const OFFER_COLUMNS = {
  code: promo_codes.code,
  discount_percent: promo_codes.discount_percent,
  discount_amount_tiyin: promo_codes.discount_amount_tiyin,
  expires_at: promo_codes.expires_at,
  used_at: promo_codes.used_at,
};

function toOffer(
  row: {
    code: string;
    discount_percent: number;
    discount_amount_tiyin: number | null;
    expires_at: string | null;
    used_at: string | null;
  },
  personal = true,
): PostTrialOffer {
  const { price_uzs, percent } = standardPriceWith(row);
  return {
    code: row.code,
    discount_percent: percent,
    price_uzs,
    personal,
    // A personal row always carries a deadline; the fallback keeps that promise honest for one
    // whose column was somehow cleared. A shared code may have none.
    expires_at: personal
      ? (iso(row.expires_at) ?? iso(new Date(Date.now() + POST_TRIAL_OFFER_DAYS * DAY_MS).toISOString())!)
      : iso(row.expires_at),
    used_at: iso(row.used_at),
  };
}

/**
 * Rule 2's shared code, as this pupil's offer, or null when they cannot spend it: switched off,
 * out of date, used up, already paid with by them as often as it allows, or not aimed at them.
 * The same `checkEligibility` the checkout runs, on Standard and as a preview, so the card never
 * offers a code the checkout would refuse, nor hides one they only walked away from at Payme.
 * Nothing is minted: the admin made the row on the Codes tab.
 */
export async function sharedOffer(codeId: number, userId: number, now: string): Promise<PostTrialOffer | null> {
  const [row] = await db.select().from(promo_codes).where(eq(promo_codes.id, codeId)).limit(1);
  if (!row || row.owner_user_id !== null) return null;
  const verdict = await checkEligibility(db, row, userId, { now, kind: "discount", tier: "basic", preview: true });
  if (!verdict.ok) return null;
  // `used_at` on a shared row is whoever spent it last, not this pupil.
  return toOffer({ ...row, used_at: null }, false);
}

/**
 * Has this pupil's free week - or their 24-hour entry trial - finished?
 *
 * Read off `users.trial_redeemed_at`, which is the row `auth.ts` already fetched, so this costs
 * no query. The week is measured from when they *claimed* it rather than from what the
 * subscription says, on purpose: the subscription is one row per pupil rewritten in place, so a
 * pupil who bought a plan on top of their trial has a row that no longer remembers the week at
 * all. The stamp does.
 */
export function postTrialOfferDue(
  user: { trial_redeemed_at: string | null; entry_trial_at?: string | null },
  now: string,
): boolean {
  const nowMs = new Date(now).getTime();
  const entered = iso(user.entry_trial_at ?? null);
  if (entered && new Date(entered).getTime() + ENTRY_TRIAL_MS <= nowMs) return true;
  const redeemed = iso(user.trial_redeemed_at);
  if (!redeemed) return false;
  return new Date(redeemed).getTime() + TRIAL_DURATION_DAYS * DAY_MS <= nowMs;
}

/**
 * The pupil's personal discount code, or null. A pure read; it never mints.
 *
 * `used_at` is when it was spent, which is when its order was placed. An order the pupil walked
 * away from at Payme does not count: their next checkout cancels it and takes the use back (see
 * `reclaimableOrders`), so until they pay, the card shows the code as unused.
 */
export async function personalOffer(userId: number, now: string): Promise<PostTrialOffer | null> {
  const [row] = await db
    .select({ ...OFFER_COLUMNS, id: promo_codes.id })
    .from(promo_codes)
    .where(and(eq(promo_codes.owner_user_id, userId), eq(promo_codes.kind, "discount")))
    .limit(1);
  if (!row) return null;
  if (row.used_at !== null && (await reclaimableUses(db, row.id, userId, now)).all > 0)
    return toOffer({ ...row, used_at: null });
  return toOffer(row);
}

/**
 * The pupil's personal discount code, minting it if they do not have one yet.
 *
 * Five tries, the same loop and the same reasoning as `issueTrialPromo`: a no-op insert is
 * ambiguous — either this pupil already has a code, or the six-character suffix collided with an
 * unrelated one — so each round re-reads by owner to tell the two apart, and only a genuine
 * collision is worth another draw.
 *
 * Callers treat a null as "no offer today", never as an error. Nothing this returns is worth
 * failing a page load over.
 *
 * `percent` only ever moves an offer up. A pupil who already holds an unspent, switched-on offer
 * at a lower percent has it raised to this one and given a fresh POST_TRIAL_OFFER_DAYS - the
 * 95% campaign is "everybody gets 95%", including the pupils offered 50% last month. An offer at
 * the same or a higher percent is left exactly as it is, so lowering the setting never takes
 * anything back, and a spent or switched-off one is never touched.
 */
export async function issuePostTrialOffer(
  userId: number,
  now: string,
  percent: number = POST_TRIAL_DISCOUNT,
): Promise<PostTrialOffer | null> {
  const existing = await personalOffer(userId, now);
  if (existing) {
    if (existing.discount_percent >= percent || existing.used_at !== null) return existing;
    const renewed = new Date(new Date(now).getTime() + POST_TRIAL_OFFER_DAYS * DAY_MS).toISOString();
    const [raised] = await db
      .update(promo_codes)
      .set({
        discount_percent: percent,
        description: `Bepul kirishdan keyin ${percent}% chegirma`,
        // Standard only, like every offer minted below: the campaign sells Standard at 95% off,
        // and the same percent off Pro would sell it for a twentieth of its price.
        scope: "basic",
        // Never shorter than it was: GREATEST keeps a later deadline an admin may have set.
        expires_at: sql`GREATEST(COALESCE(${promo_codes.expires_at}, ${renewed}::timestamptz), ${renewed}::timestamptz)`,
        updated_at: now,
      })
      .where(
        and(
          eq(promo_codes.owner_user_id, userId),
          eq(promo_codes.kind, "discount"),
          eq(promo_codes.is_active, true),
          isNull(promo_codes.used_at),
          isNull(promo_codes.used_by_user_id),
          lt(promo_codes.discount_percent, percent),
        ),
      )
      .returning(OFFER_COLUMNS);
    return raised ? toOffer(raised) : existing;
  }

  const expiresAt = new Date(new Date(now).getTime() + POST_TRIAL_OFFER_DAYS * DAY_MS).toISOString();

  for (let i = 0; i < 5; i += 1) {
    const [row] = await db
      .insert(promo_codes)
      .values({
        code: generateOfferCode(percent),
        description: `Bepul haftadan keyin ${percent}% chegirma`,
        discount_percent: percent,
        // Standard only. A post-trial offer used to fit any plan; at the 95% the setting now
        // allows, the same code on Pro would sell it for a twentieth of its price.
        scope: "basic",
        expires_at: expiresAt,
        is_active: true,
        // A discount, so the checkout path spends it unchanged. `duration_days` stays null: this
        // buys a cheaper plan, it does not hand out days.
        kind: "discount",
        owner_user_id: userId,
        // The pupil earned it; there is no admin behind it, the same as a trial code.
        created_by_user_id: userId,
        created_at: now,
        updated_at: now,
      })
      .onConflictDoNothing()
      .returning(OFFER_COLUMNS);
    if (row) return toOffer(row);

    const raced = await personalOffer(userId, now);
    if (raced) return raced;
  }
  return null;
}

/**
 * The clause that makes a personal code personal, as SQL: unowned, or owned by this caller.
 *
 * No spend path uses it any more. /validate, the checkout and /activate-trial all judge the row
 * with `checkEligibility` in ./eligibility, whose owner check is this clause written in JS — the
 * checkout and /activate-trial after locking the row, because an audience and a per-pupil limit
 * are more than one statement's WHERE can judge soundly under a race. This stays as the SQL form
 * of the rule; if the two ever disagree, `checkEligibility` is the one that decides.
 *
 * Before personal codes existed `owner_user_id` was null on every discount row and nothing read
 * it, which was correct then and became a hole the moment this file started minting owned ones.
 */
export function spendableBy(userId: number) {
  return or(isNull(promo_codes.owner_user_id), eq(promo_codes.owner_user_id, userId));
}

/**
 * The clause that says a code has not been used up, as SQL. Two shapes, because there are two
 * kinds of code in one table and only one of them counts.
 *
 *   - `max_uses IS NULL` — everything that predates the cap, and everything the cap does not
 *     apply to: a free week, a personal half-price offer, every discount code made before the
 *     box existed. Single-use, guarded exactly as it always was, by `used_by_user_id IS NULL`.
 *     That predicate is left untouched on purpose: it is what holds the once-per-pupil caps
 *     together, and loosening it here would loosen them too.
 *   - `max_uses IS NOT NULL` — a code an admin capped. `used_count < max_uses` is the guard,
 *     and it is only sound when it is judged while the row is held — under the checkout's
 *     `SELECT … FOR UPDATE`, or inside the one statement that increments the counter. Read it
 *     unlocked and then write, and five pupils tapping together all read 4 and all get in.
 *
 * Like `spendableBy` above, no spend path uses this any more: the uses-left test in
 * `checkEligibility` (./eligibility) is the same rule in JS, run on the locked row, and it is the
 * one that decides. This stays as that rule's SQL spelling for a reader that needs one.
 */
export function hasUsesLeft() {
  return or(
    and(isNull(promo_codes.max_uses), isNull(promo_codes.used_by_user_id)),
    and(isNotNull(promo_codes.max_uses), lt(promo_codes.used_count, promo_codes.max_uses)),
  );
}
