/**
 * Whether a student is in the middle of a test or a homework, so the AI chat can stay out of
 * it. The web already turns Domla into a bug-report form on those pages; this is the same rule
 * held by the server, so a second tab or the phone app cannot be used to ask for the answers.
 *
 * "Open" has a time limit on both sides, so a sitting the student walked away from does not
 * switch the chat off for good: a test counts for four hours from its start (a full digital SAT
 * is about two and a quarter, with the break), a homework for the sixty minutes its start
 * response promises.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../../db/client";

const { test_attempts, homework_attempts } = schema;

export const TEST_OPEN_HOURS = 4;
export const HOMEWORK_OPEN_MINUTES = 60;

export const PAUSED_REPLY =
  "Domla's chat is paused while you have a test or homework open, so it can't help with " +
  "questions or answers. Finish and submit it, and chat comes back. Found a bug? Use Report a " +
  "bug: that goes to our team, not to an AI.";

export async function openSitting(userId: number): Promise<"test" | "homework" | null> {
  const [test] = await db
    .select({ id: test_attempts.id })
    .from(test_attempts)
    .where(
      and(
        eq(test_attempts.user_id, userId),
        eq(test_attempts.status, "IN_PROGRESS"),
        sql`${test_attempts.started_at} > now() - make_interval(hours => ${TEST_OPEN_HOURS})`,
      ),
    )
    .limit(1);
  if (test) return "test";
  const [homework] = await db
    .select({ id: homework_attempts.id })
    .from(homework_attempts)
    .where(
      and(
        eq(homework_attempts.user_id, userId),
        isNull(homework_attempts.completed_at),
        sql`${homework_attempts.started_at} > now() - make_interval(mins => ${HOMEWORK_OPEN_MINUTES})`,
      ),
    )
    .limit(1);
  return homework ? "homework" : null;
}

/**
 * Students only: staff open tests to check them. A failed lookup lets the chat through rather
 * than taking Domla down with it.
 */
export async function chatPaused(role: string, userId: number): Promise<boolean> {
  if (role !== "student") return false;
  try {
    return (await openSitting(userId)) !== null;
  } catch {
    return false;
  }
}
