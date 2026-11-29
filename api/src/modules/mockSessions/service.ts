/**
 * The queries behind /api/v1/mock-sessions. Route handlers stay thin, per the house rule.
 *
 * Two things here are load-bearing and worth reading before changing anything:
 *
 *  - **The roster is the record.** `mock_session_participants` carries its own copy of the
 *    pupil's name and of the three scores. A pupil may delete their own attempt — which
 *    cascades their answers, module results and score history away with it — and a pupil may
 *    rename themselves afterwards. Neither is allowed to rewrite a report a school has already
 *    printed and filed, so nothing on a report is read through a live join.
 *  - **A seat is claimed with one conditional UPDATE**, never read-then-write. Thirty pupils in
 *    one computer lab press Join within the same second; `WHERE seats_taken < max_participants`
 *    is the whole concurrency control, the same idiom the Payme promo-code redeem uses.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import type {
  MockParticipantRow,
  MockParticipantStatus,
  MockSessionReport,
  MockSessionResponse,
  MockSessionStatus,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { serverError } from "../../lib/errors";
import { generatePersonalCode, iso } from "../../lib/serialize";

const { mock_sessions, mock_session_participants, tests } = schema;

export type SessionRow = typeof mock_sessions.$inferSelect;
export type ParticipantRow = typeof mock_session_participants.$inferSelect;

/** The handle `db.transaction(async (tx) => …)` hands its callback, named without re-deriving it. */
export type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export const nowIso = () => new Date().toISOString();

/** A code is typed off a whiteboard by a nervous sixteen-year-old. Be generous about spacing. */
export function normalizeCode(raw: string): string {
  return raw.replace(/\s+/g, "").toUpperCase();
}

/**
 * Eight characters, the same alphabet the legacy `tests.mock_code` uses, so a printed code looks
 * the same whichever route minted it. Unlike `generate-code` this one *retries on collision*:
 * with 200 schools per test the birthday odds stop being theoretical, and `mock_sessions.code`
 * is UNIQUE, so a clash would otherwise surface as a plain-text 500.
 *
 * Both tables are consulted. The legacy column is still live and its own generator has no
 * retry, so minting a sitting code that already exists as a test's `mock_code` would make
 * `/tests/access-by-code` resolve the wrong thing.
 */
export async function mintCode(attempts = 12): Promise<string> {
  for (let i = 0; i < attempts; i++) {
    const code = generatePersonalCode();
    const [clash] = await db
      .select({ id: mock_sessions.id })
      .from(mock_sessions)
      .where(eq(mock_sessions.code, code))
      .limit(1);
    if (clash) continue;
    const [legacy] = await db
      .select({ id: tests.id })
      .from(tests)
      .where(eq(tests.mock_code, code))
      .limit(1);
    if (!legacy) return code;
  }
  throw serverError("Could not generate unique sitting code");
}

// ---------------------------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------------------------

export type Rollup = { submitted: number; average: number | null };

/**
 * `submitted_count` and `average_total` for a set of sittings in one query, so the exam-day
 * board — which polls every twenty seconds across every sitting of a test — is two round trips
 * rather than two per school.
 *
 * Both are computed from `total_score IS NOT NULL` rather than from `status`, because the score
 * write-back is what actually proves a pupil finished; `status` is advisory and an admin can
 * edit it.
 */
export async function rollupFor(sessionIds: number[]): Promise<Map<number, Rollup>> {
  const out = new Map<number, Rollup>();
  if (sessionIds.length === 0) return out;

  const rows = await db
    .select({
      session_id: mock_session_participants.session_id,
      submitted: sql<number>`count(*) filter (where ${mock_session_participants.total_score} is not null)`,
      average: sql<string | null>`avg(${mock_session_participants.total_score})`,
    })
    .from(mock_session_participants)
    .where(inArray(mock_session_participants.session_id, sessionIds))
    .groupBy(mock_session_participants.session_id);

  for (const r of rows) {
    const raw = r.average === null ? null : Math.round(Number(r.average));
    out.set(r.session_id, {
      submitted: Number(r.submitted),
      average: raw === null || Number.isNaN(raw) ? null : raw,
    });
  }
  return out;
}

export function toSessionResponse(
  row: SessionRow,
  testTitle: string,
  rollup?: Rollup,
): MockSessionResponse {
  return {
    id: row.id,
    test_id: row.test_id,
    test_title: testTitle,
    title: row.title,
    code: row.code,
    max_participants: row.max_participants,
    seats_taken: row.seats_taken,
    seats_left: Math.max(0, row.max_participants - row.seats_taken),
    status: row.status as MockSessionStatus,
    scheduled_for: iso(row.scheduled_for),
    opened_at: iso(row.opened_at),
    closed_at: iso(row.closed_at),
    notes: row.notes,
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at),
    submitted_count: rollup?.submitted ?? 0,
    average_total: rollup?.average ?? null,
  };
}

export function toParticipantRow(p: ParticipantRow): MockParticipantRow {
  return {
    id: p.id,
    user_id: p.user_id,
    display_name: p.display_name,
    attempt_id: p.attempt_id,
    status: p.status as MockParticipantStatus,
    rw_score: p.rw_score,
    math_score: p.math_score,
    total_score: p.total_score,
    joined_at: iso(p.joined_at),
    submitted_at: iso(p.submitted_at),
  };
}

/** One sitting plus its test's title. `null` when the id does not exist. */
export async function findSession(
  sessionId: number,
): Promise<{ row: SessionRow; testTitle: string } | null> {
  const [hit] = await db
    .select({ row: mock_sessions, testTitle: tests.title })
    .from(mock_sessions)
    .innerJoin(tests, eq(tests.id, mock_sessions.test_id))
    .where(eq(mock_sessions.id, sessionId))
    .limit(1);
  return hit ?? null;
}

/** The same lookup by code. Used by both the student resolve and the legacy fall-through. */
export async function findSessionByCode(
  code: string,
): Promise<{ row: SessionRow; testTitle: string } | null> {
  const [hit] = await db
    .select({ row: mock_sessions, testTitle: tests.title })
    .from(mock_sessions)
    .innerJoin(tests, eq(tests.id, mock_sessions.test_id))
    .where(eq(mock_sessions.code, normalizeCode(code)))
    .limit(1);
  return hit ?? null;
}

/**
 * The rosters behind a batch of printed pages, in one pass: one query for every roster row
 * across all of them, one for the roll-ups. A 200-school print is therefore three queries, not
 * six hundred.
 *
 * Ordering is the printed order: highest total first, and everyone who did not sit at the
 * bottom in the order they joined. `NULLS LAST` is spelled out because Postgres's default for
 * `DESC` is `NULLS FIRST`, which would put the absentees at the top of every page.
 */
export async function reportsFor(
  sessions: Array<{ row: SessionRow; testTitle: string }>,
): Promise<MockSessionReport[]> {
  const ids = sessions.map((s) => s.row.id);
  if (ids.length === 0) return [];

  const [participants, rollups] = await Promise.all([
    db
      .select()
      .from(mock_session_participants)
      .where(inArray(mock_session_participants.session_id, ids))
      .orderBy(
        sql`${mock_session_participants.total_score} desc nulls last`,
        mock_session_participants.joined_at,
        mock_session_participants.id,
      ),
    rollupFor(ids),
  ]);

  const bySession = new Map<number, ParticipantRow[]>();
  for (const p of participants) {
    const list = bySession.get(p.session_id);
    if (list) list.push(p);
    else bySession.set(p.session_id, [p]);
  }

  return sessions.map(({ row, testTitle }) => {
    // "removed" is an admin striking someone off — a pupil who never turned up and whose name
    // must not appear on the sheet at all. Every other status prints.
    const roster = (bySession.get(row.id) ?? []).filter((p) => p.status !== "removed");
    const totals = roster.map((p) => p.total_score).filter((s): s is number => s !== null);
    const rollup = rollups.get(row.id);
    return {
      session: toSessionResponse(row, testTitle, rollup),
      participants: roster.map(toParticipantRow),
      stats: {
        joined: roster.length,
        submitted: totals.length,
        no_show: roster.length - totals.length,
        average_total: rollup?.average ?? null,
        highest_total: totals.length ? Math.max(...totals) : null,
        lowest_total: totals.length ? Math.min(...totals) : null,
      },
    };
  });
}

// ---------------------------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------------------------

/**
 * Claim one seat. Returns false when the room is full — the caller turns that into a 409 with
 * the message a proctor can act on. The predicate is evaluated by Postgres inside the UPDATE,
 * so two simultaneous joiners cannot both read "29 of 30" and both write 30.
 */
export async function claimSeat(sessionId: number): Promise<boolean> {
  const claimed = await db
    .update(mock_sessions)
    .set({
      seats_taken: sql`${mock_sessions.seats_taken} + 1`,
      updated_at: nowIso(),
    })
    .where(
      and(
        eq(mock_sessions.id, sessionId),
        sql`${mock_sessions.seats_taken} < ${mock_sessions.max_participants}`,
      ),
    )
    .returning({ id: mock_sessions.id });
  return claimed.length > 0;
}

/** Hand a seat back. Only ever called to undo a claim whose roster insert then failed. */
export async function releaseSeat(sessionId: number): Promise<void> {
  await db
    .update(mock_sessions)
    .set({
      seats_taken: sql`greatest(0, ${mock_sessions.seats_taken} - 1)`,
      updated_at: nowIso(),
    })
    .where(eq(mock_sessions.id, sessionId));
}

/**
 * Drift repair. A crash between `claimSeat` and the roster insert leaves the room looking
 * *fuller* than it is — never emptier, which is the safe direction — and this puts it right.
 */
export async function recountSeats(sessionId: number): Promise<number> {
  const [row] = await db
    .update(mock_sessions)
    .set({
      seats_taken: sql`(
        select count(*) from mock_session_participants p
        where p.session_id = ${sessionId} and p.status <> 'removed'
      )`,
      updated_at: nowIso(),
    })
    .where(eq(mock_sessions.id, sessionId))
    .returning({ seats_taken: mock_sessions.seats_taken });
  return row?.seats_taken ?? 0;
}

/**
 * Pull scores across from every bound attempt that has finished. The normal path writes these
 * inside the attempt-completion transaction; this exists for rows that predate the binding, and
 * for the day something goes wrong at 9am in a school hall and nobody wants a theory.
 *
 * Written as raw SQL rather than through the query builder: `UPDATE … FROM` with the join
 * predicate in the WHERE clause is exactly what is wanted here, and spelling it out keeps the
 * `COMPLETED` enum literal and the `coalesce` visible.
 */
export async function refreshScores(sessionId: number): Promise<number> {
  const rows = await db.execute(sql`
    UPDATE mock_session_participants p
       SET rw_score     = a.reading_writing_scaled_score,
           math_score   = a.math_scaled_score,
           total_score  = a.total_score,
           status       = 'submitted',
           submitted_at = COALESCE(p.submitted_at, a.completed_at, NOW()),
           updated_at   = NOW()
      FROM test_attempts a
     WHERE p.session_id = ${sessionId}
       AND p.attempt_id = a.id
       AND a.status = 'COMPLETED'
       AND a.total_score IS NOT NULL
       AND p.total_score IS DISTINCT FROM a.total_score
    RETURNING p.id
  `);
  return Array.isArray(rows) ? rows.length : 0;
}

/**
 * Closing a sitting is what freezes its report: every pupil still sitting at "joined" — handed a
 * code, never started — becomes a recorded absence rather than an open question. One UPDATE, so
 * a 400-pupil sitting closes in a single round trip.
 */
export async function markAbsentees(sessionId: number): Promise<void> {
  await db
    .update(mock_session_participants)
    .set({ status: "no_show", updated_at: nowIso() })
    .where(
      and(
        eq(mock_session_participants.session_id, sessionId),
        eq(mock_session_participants.status, "joined"),
      ),
    );
}

/**
 * Bind a starting-or-resuming attempt to the roster row this pupil is sitting under.
 *
 * Called after *both* return points of POST /attempts — the resume return and the insert
 * return. Writing it only in the insert block silently loses every pupil who refreshes the page
 * before pressing Start.
 *
 * Exactly **one** row, chosen by the subquery, ever gets written. The first draft matched every
 * unbound row for the test at once, so a pupil registered in two schools' sittings of the same
 * test had *both* rosters stamped with the one attempt and both schools printed the same score.
 *
 * A row already bound to some *other* attempt is re-bindable, and `status IN ('joined',
 * 'started')` is the whole of the "a filed score is never overwritten" rule: a completed attempt
 * drives its row to `submitted` inside the same transaction, and a `submitted` row is excluded
 * here. Without the re-bind, a pupil who starts inside the sitting and then restarts the same
 * test with a different config (math-only, extended time) starts a second attempt beside the
 * first, keeps the binding to the abandoned one, and prints as a blank no-show no matter how
 * well they did. Re-binding also clears the score snapshot, so a pupil an admin struck off and
 * re-admitted cannot print their first score against their second sitting.
 *
 * Called twice: when the attempt starts, and again from inside the completion transaction. The
 * second call is what makes it first-finish-wins — the binding made at Start can drift, and the
 * write-back is keyed on `attempt_id`, so whichever attempt the pupil actually hands in has to
 * be able to claim the seat or their real score lands nowhere.
 */
export async function bindAttempt(
  userId: number,
  testId: number,
  attemptId: number,
  tx?: Tx,
): Promise<void> {
  const statement = sql`
    UPDATE mock_session_participants p
       SET attempt_id   = ${attemptId},
           status       = CASE WHEN p.status = 'joined' THEN 'started' ELSE p.status END,
           rw_score     = CASE WHEN p.attempt_id IS DISTINCT FROM ${attemptId} THEN NULL ELSE p.rw_score END,
           math_score   = CASE WHEN p.attempt_id IS DISTINCT FROM ${attemptId} THEN NULL ELSE p.math_score END,
           total_score  = CASE WHEN p.attempt_id IS DISTINCT FROM ${attemptId} THEN NULL ELSE p.total_score END,
           submitted_at = CASE WHEN p.attempt_id IS DISTINCT FROM ${attemptId} THEN NULL ELSE p.submitted_at END,
           updated_at   = NOW()
     WHERE p.id = (
       SELECT c.id
         FROM mock_session_participants c
         JOIN mock_sessions s ON s.id = c.session_id
        WHERE c.user_id = ${userId}
          AND s.test_id = ${testId}
          AND c.status IN ('joined', 'started')
        ORDER BY COALESCE(c.attempt_id = ${attemptId}, false) DESC,
                 (s.status = 'active') DESC,
                 c.joined_at DESC,
                 c.id DESC
        LIMIT 1
     )
  `;
  if (tx) await tx.execute(statement);
  else await db.execute(statement);
}

/**
 * The write-back, called from inside the attempt-completion transaction so a report can never
 * disagree with the score the pupil was shown. It matches zero rows for the 99% of attempts
 * that are not sittings at all, which is what `ix_mock_session_participants_attempt_id` is for.
 *
 * `tx` is the transaction handle, not the pool: if the completion rolls back, this rolls back
 * with it.
 *
 * Returns how many roster rows it wrote — zero for an ordinary practice attempt, one for a
 * sitting. The caller uses that to tell the two apart, because "this completion was a sitting"
 * is not something the attempt row itself records.
 */
export async function writeBackScores(
  tx: Tx,
  attemptId: number,
  scores: { rw: number | null; math: number | null; total: number | null },
  completedAt: string,
): Promise<number> {
  const rows = await tx.execute(sql`
    UPDATE mock_session_participants
       SET rw_score     = ${scores.rw},
           math_score   = ${scores.math},
           total_score  = ${scores.total},
           status       = 'submitted',
           submitted_at = ${completedAt},
           updated_at   = NOW()
     WHERE attempt_id = ${attemptId}
    RETURNING id
  `);
  return Array.isArray(rows) ? rows.length : 0;
}
