/**
 * The 24-hour entry trial (Begzod: "new and old users get a 24h free trial the moment they enter
 * the platform"): ENTRY_TRIAL_HOURS of Standard, once per pupil, granted the first time they open
 * the platform with the switch on.
 *
 * "Open the platform" is the client's who-am-I read: GET /auth/me in the app, GET /users/me on the
 * website. Each client calls its own on start-up and after every login, so between them they are
 * the one request every signed-in pupil makes, old account or new. There is no scheduler in
 * this codebase, so the grant is lazy, exactly as the mock week's code and the post-trial offer
 * are: the first read after the switch goes on is the event.
 *
 * Who gets it: an active student who has never had the day (`users.entry_trial_at` is the
 * once-per-pupil cap) and has no access running. A pupil with live access of any kind - a paid
 * plan, the mock week, an admin's trial code - is skipped *without* being stamped: the day would
 * either shorten what they have or be swallowed by it, so it waits until their access lapses.
 *
 * What it is not: it does not touch `trial_redeemed_at`. The day and the mock week are separate
 * gifts; a pupil who spent the week still gets the day, and the day does not spend the week.
 *
 * Its end is what Rule 2 waits for (./offer `postTrialOfferDue`): when the day runs out the pupil
 * is offered `post_trial_percent` off.
 *
 * Never throws. A free day is not worth failing a sign-in over.
 */
import { and, eq, isNull, lte, ne, or, sql } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { iso } from "../../lib/serialize";
import { TRIAL_PLAN } from "../attempts/service";
import { ENTRY_TRIAL_HOURS, entryTrialAllowed } from "./rules";

const { subscriptions, users } = schema;

type User = typeof users.$inferSelect;
type RequestLike = Parameters<typeof entryTrialAllowed>[0];

/** Thrown inside the transaction to roll the stamp back when the subscription could not be written. */
class AccessArrived extends Error {}

/** Give this pupil the day if they are due it. True when it was granted by this call. */
export async function grantEntryTrial(c: RequestLike, user: User, now: string): Promise<boolean> {
  // The common answers cost no query: `user` is the row auth.ts already read, and the rules are
  // cached for thirty seconds.
  if (user.entry_trial_at !== null || user.role !== "STUDENT" || !user.is_active) return false;
  try {
    if (!(await entryTrialAllowed(c))) return false;

    const current = await db.query.subscriptions.findFirst({ where: eq(subscriptions.user_id, user.id) });
    // Through iso(): `expires_at` is mode:'string', in Postgres's own spelling, and compared as a
    // raw string with an ISO `now` it diverges at the separator.
    const live =
      current != null &&
      current.status === "ACTIVE" &&
      current.plan !== "FREE" &&
      (current.expires_at === null || iso(current.expires_at)! > now);
    if (live) return false;

    const expiresAt = new Date(new Date(now).getTime() + ENTRY_TRIAL_HOURS * 3_600_000).toISOString();

    // READ COMMITTED, stated: the stamp is a conditional UPDATE, and under REPEATABLE READ the
    // loser of two simultaneous /me calls would raise 40001 instead of matching nothing.
    return await db.transaction(
      async (tx) => {
        // The cap first. Two tabs opening at once produce one day between them.
        const [slot] = await tx
          .update(users)
          .set({ entry_trial_at: now, updated_at: now })
          .where(and(eq(users.id, user.id), isNull(users.entry_trial_at)))
          .returning({ id: users.id });
        if (!slot) return false;

        const values = {
          plan: TRIAL_PLAN,
          status: "ACTIVE" as const,
          starts_at: now,
          expires_at: expiresAt,
          payment_provider: "trial",
          payment_reference: "entry_trial",
          updated_at: now,
        };
        // Only over a row with no live access in it. The read above was outside this transaction,
        // so a Payme perform could have landed since; the WHERE is what keeps this from ever
        // writing over time somebody paid for. A row it refuses rolls the stamp back too, so the
        // day waits for that access to lapse like any other.
        const [row] = await tx
          .insert(subscriptions)
          .values({ user_id: user.id, created_at: now, ...values })
          .onConflictDoUpdate({
            target: subscriptions.user_id,
            set: values,
            setWhere: or(
              ne(subscriptions.status, "ACTIVE"),
              eq(subscriptions.plan, "FREE"),
              lte(subscriptions.expires_at, sql`${now}::timestamptz`),
            ),
          })
          .returning({ id: subscriptions.id });
        if (!row) throw new AccessArrived();
        return true;
      },
      { isolationLevel: "read committed" },
    );
  } catch (err) {
    if (err instanceof AccessArrived) return false;
    console.error(`[entry-trial] grant failed for user ${user.id}: ${err instanceof Error ? err.message : String(err)}`);
    return false;
  }
}
