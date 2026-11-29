/**
 * Deleting a user row, and the two references Postgres will not clear on its own.
 *
 * Every foreign key pointing at `users.id` but one carries ON DELETE CASCADE or SET NULL, so the
 * row takes its attempts, answers, enrolments, refresh tokens, orders and subscription with it.
 * Walk the whole cascade tree below `users` and exactly two strict references are left:
 *
 * - `promo_codes.used_by_user_id` — no referential action, so Postgres refuses the parent rather
 *   than guess what to do with a code the account spent;
 * - `payment_orders.promo_code_id` — also no action, and reached through the cascade: the codes
 *   the pupil *owns* go with them. A plain `DELETE FROM users` gets past this one, because its
 *   check fires only after the cascade has taken the pupil's orders as well. Deleting the owned
 *   codes in a statement of their own, ahead of the orders, is what it refuses — hence the order
 *   of the statements below.
 *
 * The first is a live defect, not a hypothesis: `DELETE /users/:user_id` has been raising 23503 —
 * which `onError` has no case for, so it surfaces as a plain-text 500 — for any pupil still named
 * in a code's `used_by_user_id`: whoever redeemed a single-use code, or spent a capped one last,
 * unless a cancelled order has since given that use back.
 *
 * `promo_codes.created_by_user_id` used to be a third. A migration made it nullable and gave it
 * ON DELETE SET NULL: it reads as a dependency and is really an audit note — who typed this code
 * into being — so when that account is gone the honest value is nobody. Before that it refused
 * even the codes minted *for* the pupil (owner and creator both), because its check fired ahead of
 * the owner cascade. Which is why the transaction below settles each reference in its own statement
 * rather than trusting the order Postgres happens to fire its triggers in.
 */
import { and, asc, eq, isNotNull, isNull, sql } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { releaseForOrder } from "../promoCodes/redemptions";

const { payment_orders, promo_codes, users } = schema;

export interface DeleteAccountOptions {
  /**
   * Who asked. `"self"` is the pupil's own DELETE /users/me, and it narrows what the
   * `manual_sales_forget_user` trigger may forget to the sales linked to the account (see its
   * migration): the contact details a pupil signs up with are nobody's to vouch for, and on a
   * delete they can run at will they would let them erase a stranger's name from the ledger.
   * `"admin"` is a member of staff, who can see whose account it is, and matches in full.
   */
  origin: "self" | "admin";
}

/**
 * Hard-delete `userId`, first giving back what their unpaid checkouts hold and detaching the promo
 * codes that account spent.
 *
 * Callers must decide for themselves whether this user may be deleted; this does no authorisation
 * and no existence check.
 */
export async function deleteUserAccount(userId: number, opts: DeleteAccountOptions): Promise<void> {
  const now = new Date().toISOString();

  await db.transaction(async (tx) => {
    // First, so the trigger that fires on the last statement sees it. Local to this
    // transaction: the pooled connection forgets it at COMMIT or ROLLBACK.
    if (opts.origin === "self") await tx.execute(sql`SELECT set_config('sat.delete_origin', 'self', true)`);

    // Every order the pupil has, locked before any code is touched: the checkout's stale sweep and
    // Payme's CancelTransaction both lock an order before its code, so taking them the same way
    // round cannot deadlock with either (and the sweep skips rows locked here).
    const orders = await tx
      .select({ id: payment_orders.id, status: payment_orders.status, promo_code_id: payment_orders.promo_code_id })
      .from(payment_orders)
      .where(eq(payment_orders.user_id, userId))
      .orderBy(asc(payment_orders.id))
      .for("update");

    // An unpaid checkout spent its use when it was made, and nobody will ever pay it now: give the
    // use back, exactly as a cancel would, so the code is not left a little more spent than it is.
    // A paid order keeps its use — that spend happened — and a cancelled one gave it back already.
    for (const o of orders) {
      if (o.status === "pending" && o.promo_code_id !== null) await releaseForOrder(tx, o.id, o.promo_code_id, now);
    }

    // The orders go before the codes the pupil owns. They would cascade with the account anyway,
    // but one that spent the half-price offer — paid or cancelled, a cancel releases the code and
    // keeps the pointer — still references it, and no one else's order can (`checkEligibility()`
    // refuses a code owned by somebody else, and the checkout is the only writer of
    // `payment_orders.promo_code_id`), so once these are gone nothing holds the codes below.
    await tx.delete(payment_orders).where(eq(payment_orders.user_id, userId));

    // A spend has to outlive the spender. Clearing the name alone would hand the discount back to
    // whoever next types the string, which turns "delete my account" into a way to mint free
    // codes — so the row has to keep saying "used" while no longer saying by whom.
    //
    // Which column records that differs by kind. `checkEligibility()` in promoCodes/eligibility.ts
    // decides for the checkout and /activate-trial (and previews for /validate): an uncapped code is
    // spent while `used_by_user_id` is set, a capped one once `used_count` reaches `max_uses`. So a
    // capped code keeps its tally when the name is cleared, and any remaining uses stay available
    // to the other pupils holding it — retiring it here would punish them for someone else's
    // deletion. The pupil's rows in `promo_redemptions` stay too, with their name and order nulled
    // by SET NULL.
    await tx
      .update(promo_codes)
      .set({ used_by_user_id: null, updated_at: now })
      .where(and(eq(promo_codes.used_by_user_id, userId), isNotNull(promo_codes.max_uses)));

    // An uncapped code keeps a `used_count` (`recordRedemption` bumps it on every spend) but
    // eligibility never consults it: `used_by_user_id` is its only guard. So it is rewritten into the capped spelling of
    // the state it is already in — one use, one spent — and `checkEligibility()` refuses it on the
    // `used_count < max_uses` arm instead. /promo-codes/stats still counts it under "used".
    // Switching it off instead would drop it out of "used" and "active" both, and a code already
    // past its `expires_at` would then be counted as expired and never used.
    await tx
      .update(promo_codes)
      .set({ used_by_user_id: null, max_uses: 1, used_count: 1, updated_at: now })
      .where(and(eq(promo_codes.used_by_user_id, userId), isNull(promo_codes.max_uses)));

    // Codes minted *for* this pupil go with them — the free week, the half-price follow-up. The
    // cascade on `owner_user_id` would do this, but saying it here makes the intent legible beside
    // the two statements above that deliberately do the opposite.
    await tx.delete(promo_codes).where(eq(promo_codes.owner_user_id, userId));

    await tx.delete(users).where(eq(users.id, userId)); // the cascades do the rest
  });
}
