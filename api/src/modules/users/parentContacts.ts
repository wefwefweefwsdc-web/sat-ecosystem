/**
 * The list a counsellor works from after a sitting.
 *
 * One row per pupil: the guardian's number, and the link to that pupil's most recent mock sat
 * under a sitting code. The platform sends nothing — a member of staff copies the number and
 * the link into an SMS from the centre's own phone. That is deliberate: there is no SMS
 * provider anywhere in this codebase, and a table a person acts on needs no delivery receipts,
 * no opt-out list and no bounce handling.
 *
 * What it is NOT: a marketing list. It is keyed on a finished sitting, so a pupil appears only
 * once they have a score worth sending, and it carries no address a broadcast could use.
 */
import { sql } from "drizzle-orm";
import type { ParentContactRow } from "@sat/contracts";
import { db } from "../../db/client";
import { iso } from "../../lib/serialize";
import { issueShareToken, shareUrl } from "../attempts/service";

interface Row {
  user_id: number;
  full_name: string | null;
  email: string;
  phone: string | null;
  parent_phone: string;
  attempt_id: number;
  test_title: string;
  completed_at: string | Date | null;
  total_score: number | null;
  share_token: string | null;
  share_revoked_at: string | Date | null;
  share_expires_at: string | Date | null;
}

/**
 * `DISTINCT ON (a.user_id)` with a matching leading ORDER BY is postgres saying "the first row
 * of each pupil's group", and the group is ordered newest sitting first — so this is the latest
 * coded mock per pupil in one pass, with no window function and no second query.
 *
 * The join to `mock_session_participants` is what makes it *coded*: a seat actually filled
 * under a code a school handed out, which is the same definition the share link itself uses
 * (`wasMockSitting`). A test merely flagged `is_mock` does not qualify. `status <> 'removed'`
 * drops a pupil an admin has struck off the roster — a `no_show` seat cannot reach here anyway,
 * because it has no finished attempt bound to it.
 *
 * `total_score IS NOT NULL` keeps out a row that finished without scoring; there is nothing to
 * tell a parent about it.
 */
const QUERY = sql`
  SELECT DISTINCT ON (a.user_id)
    u.id                AS user_id,
    u.full_name         AS full_name,
    u.email             AS email,
    u.phone             AS phone,
    u.parent_phone      AS parent_phone,
    a.id                AS attempt_id,
    t.title             AS test_title,
    a.completed_at      AS completed_at,
    a.total_score       AS total_score,
    a.share_token       AS share_token,
    a.share_revoked_at  AS share_revoked_at,
    a.share_expires_at  AS share_expires_at
  FROM test_attempts a
  JOIN users u ON u.id = a.user_id
  JOIN tests t ON t.id = a.test_id
  JOIN mock_session_participants p
    ON p.attempt_id = a.id AND p.status <> 'removed'
  WHERE u.parent_phone IS NOT NULL
    AND btrim(u.parent_phone) <> ''
    AND a.status = 'COMPLETED'
    AND a.total_score IS NOT NULL
  ORDER BY a.user_id, a.completed_at DESC NULLS LAST, a.id DESC
`;

export async function parentContacts(): Promise<ParentContactRow[]> {
  const rows = (await db.execute(QUERY)) as unknown as Row[];

  const out: ParentContactRow[] = [];
  for (const row of rows) {
    // A pupil who has never opened their own results page has no token yet, and the counsellor
    // should not have to ask them to. Minting here is the same idempotent claim the results
    // page makes — the unique index settles a race — and a failure drops this one link rather
    // than the whole table, because a list of twenty numbers is still worth having.
    let token = row.share_token;
    if (!token && !row.share_revoked_at) {
      try {
        token = await issueShareToken(row.attempt_id);
      } catch (error) {
        console.error("parent-contacts: share token mint failed for attempt", row.attempt_id, error);
      }
    }

    const expiresAt = row.share_expires_at ? new Date(row.share_expires_at).getTime() : null;
    const state: ParentContactRow["share_state"] = row.share_revoked_at
      ? "revoked"
      : !token || (expiresAt !== null && expiresAt <= Date.now())
        ? "expired"
        : "live";

    out.push({
      user_id: row.user_id,
      full_name: row.full_name,
      email: row.email,
      phone: row.phone,
      parent_phone: row.parent_phone,
      attempt_id: row.attempt_id,
      test_title: row.test_title,
      completed_at: iso(row.completed_at),
      total_score: row.total_score,
      share_url: state === "live" && token ? shareUrl(token) : null,
      share_state: state,
    });
  }

  // Newest sitting first, so the morning's cohort is at the top of the page it is sent from.
  out.sort((a, b) => (b.completed_at ?? "").localeCompare(a.completed_at ?? ""));
  return out;
}
