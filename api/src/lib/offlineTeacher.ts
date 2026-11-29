/**
 * The offline teacher: somebody who teaches a class in the centre's rooms and uses the platform
 * to see what the pupils see. Two things set the account apart from a pupil's, and both live
 * here so the two halves cannot drift apart:
 *
 *  - **Every lesson is open.** `opensEveryLesson` is what the course and book routes ask in place
 *    of "is this an admin?" wherever a pupil would be held back: the 70%-on-the-homework gate
 *    between topics, the paywall past the free first topic, a teacher group's lesson allowance,
 *    and the easy → medium → hard order inside a book unit. Unlike an admin, an offline teacher
 *    still only sees what is published.
 *  - **Pro, for as long as the role lasts.** `syncRoleSubscription` writes a PREMIUM row with no
 *    expiry when an admin gives the role and takes it back when the role is taken away. Every
 *    other Pro check (mock tests, content, the attempts screen, mobile's plan badge) reads
 *    `subscriptions` and nothing else, so a real row is what reaches all of them at once.
 *    `payment_provider = 'staff'` marks it: the sales and investor numbers leave it out, and the
 *    revoke only ever touches a row with that mark, so access somebody actually bought, or an
 *    admin granted by hand afterwards, is never taken away by a role change.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "../db/client";
import type { DbRole } from "./enums";

const { subscriptions } = schema;

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** What marks a subscription row as given by the role rather than sold or granted. */
export const STAFF_PROVIDER = "staff";
const STAFF_REFERENCE = "role:offline_teacher";

/** Admins and offline teachers walk every published lesson with no gate in the way. */
export function opensEveryLesson(role: DbRole): boolean {
  return role === "ADMIN" || role === "OFFLINE_TEACHER";
}

/**
 * Brings the user's subscription in line with a role they have just been given (`to`), coming
 * from `from` (null for a new account). Becoming an offline teacher upserts Pro with no expiry;
 * leaving the role puts a row this role wrote back to Free, and leaves any other row alone.
 */
export async function syncRoleSubscription(
  tx: Tx,
  userId: number,
  from: DbRole | null,
  to: DbRole,
  now: string,
): Promise<void> {
  if (to === "OFFLINE_TEACHER") {
    const values = {
      plan: "PREMIUM" as const,
      status: "ACTIVE" as const,
      starts_at: now,
      expires_at: null,
      payment_provider: STAFF_PROVIDER,
      payment_reference: STAFF_REFERENCE,
      updated_at: now,
    };
    await tx
      .insert(subscriptions)
      .values({ user_id: userId, created_at: now, ...values })
      .onConflictDoUpdate({ target: subscriptions.user_id, set: values });
    return;
  }
  if (from === "OFFLINE_TEACHER") {
    await tx
      .update(subscriptions)
      .set({
        plan: "FREE",
        status: "ACTIVE",
        starts_at: null,
        expires_at: null,
        payment_provider: null,
        payment_reference: null,
        updated_at: now,
      })
      .where(and(eq(subscriptions.user_id, userId), eq(subscriptions.payment_provider, STAFF_PROVIDER)));
  }
}
