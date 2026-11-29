/**
 * /api/v1/mock-sessions — a test sat by many schools on many days, one named room at a time.
 *
 * This is a new module rather than more routes inside `tests/routes.ts`, and that is not a
 * filing preference. That file opens with a comment documenting the declaration-order accident
 * it deliberately reproduces from FastAPI: its `/:test_id` swallows every literal path declared
 * after it, so `/tests/mock-sessions` would come back as a 422 complaining that "mock-sessions"
 * is not an integer. Same trap, same discipline here — **every literal single-segment path
 * below is declared before `/:session_id`**. Moving one down is a silent breakage.
 *
 * What a sitting is, in one paragraph. An admin creates it with a school's name and a seat cap;
 * it mints its own eight-character code. Pupils type that code, see the room and their own name,
 * and join — which claims one seat. Their attempt is bound to their roster row when they start,
 * and their scores are copied onto it when they finish. The admin closes the room, which freezes
 * the roster, and prints it. Everything a printed page shows is read off the roster row, so a
 * pupil deleting their attempt or renaming themselves afterwards cannot change a filed report.
 *
 * The legacy single code (`tests.mock_code`, `POST /tests/:id/generate-code`,
 * `PATCH /tests/:id/mock-status`) is untouched and still works; every code that already existed
 * when this shipped was backfilled into a sitting so it shows up in the list rather than living
 * invisibly on the tests row.
 */
import { Hono } from "hono";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import {
  MockParticipantUpdate,
  MockSessionBulkCreate,
  MockSessionCloseBatch,
  MockSessionCreate,
  MockSessionJoin,
  MockSessionListQuery,
  MockSessionReportsQuery,
  MockSessionSettingsQuery,
  MockSessionSettingsUpdate,
  MockSessionUpdate,
  MockSessionCodeBody,
  type MockSessionBulkResponse,
  type MockSessionCloseBatchResponse,
  type MockSessionJoinResponse,
  type MockSessionListResponse,
  type MockSessionPreview,
  type MockSessionReport,
  type MockSessionReportsResponse,
  type MockSessionResponse,
  type MockSessionSettingsResponse,
  type MockSessionStatus,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { iso } from "../../lib/serialize";
import { pathInt, pathInts, validate } from "../../lib/validation";
import { activeUser, adminUser, getUser, type AuthEnv } from "../../middleware/auth";
import {
  claimSeat,
  findSession,
  findSessionByCode,
  markAbsentees,
  mintCode,
  nowIso,
  recountSeats,
  refreshScores,
  releaseSeat,
  reportsFor,
  rollupFor,
  toParticipantRow,
  toSessionResponse,
  type SessionRow,
} from "./service";

const { mock_sessions, mock_session_participants, tests } = schema;

/**
 * draft → active → closed, and nothing else. A closed sitting is a printed record: re-opening it
 * would let a late arrival appear on a sheet a school has already filed, so it is refused rather
 * than allowed-with-a-warning. Un-opening an active sitting is refused for the same reason — the
 * code is already on a whiteboard by then.
 */
const ALLOWED_TRANSITIONS: Record<MockSessionStatus, MockSessionStatus[]> = {
  draft: ["draft", "active", "closed"],
  active: ["active", "closed"],
  closed: ["closed"],
};

const TRANSITION_REFUSALS: Record<string, string> = {
  "closed->active": "A closed sitting cannot be re-opened — create a new one instead",
  "closed->draft": "A closed sitting cannot be re-opened — create a new one instead",
  "active->draft": "An open sitting cannot go back to draft — close it instead",
};

/** The pupil's own account name, used when they do not type one at the join screen. */
function fallbackName(user: { full_name: string | null; email: string }): string {
  const named = (user.full_name ?? "").trim();
  return named || user.email;
}

function previewOf(
  row: SessionRow,
  testTitle: string,
  mine: { display_name: string; status: string } | null,
): MockSessionPreview {
  return {
    session_id: row.id,
    session_title: row.title,
    test_id: row.test_id,
    test_title: testTitle,
    code: row.code,
    status: row.status as MockSessionStatus,
    max_participants: row.max_participants,
    seats_taken: row.seats_taken,
    seats_left: Math.max(0, row.max_participants - row.seats_taken),
    scheduled_for: iso(row.scheduled_for),
    already_joined: mine !== null,
    already_submitted: mine?.status === "submitted",
    display_name: mine?.display_name ?? null,
  };
}

/** Both student-facing routes refuse the same three things, in the same words. */
async function openSessionByCode(code: string) {
  const hit = await findSessionByCode(code);
  // Unknown, draft and closed all answer alike: a pupil who mistypes learns nothing about which
  // codes exist, and a pupil whose sitting has not opened yet is told the same thing a proctor
  // would tell them.
  if (!hit || hit.row.status !== "active") throw notFound("Invalid or expired code");
  return hit;
}

export const mockSessionsRoutes = new Hono<AuthEnv>()

  // === Literal paths first. See the header comment. ===

  /** Create one named sitting. The code is minted here, with collision retry. */
  .post("/", adminUser, validate("json", MockSessionCreate), async (c) => {
    const admin = getUser(c);
    const data = c.req.valid("json");

    const test = await db.query.tests.findFirst({ where: eq(tests.id, data.test_id) });
    if (!test) throw notFound("Test not found");

    const now = nowIso();
    const activate = data.activate === true;
    const [row] = await db
      .insert(mock_sessions)
      .values({
        test_id: data.test_id,
        title: data.title,
        code: await mintCode(),
        max_participants: data.max_participants,
        seats_taken: 0,
        status: activate ? "active" : "draft",
        scheduled_for: data.scheduled_for ?? null,
        opened_at: activate ? now : null,
        notes: data.notes ?? null,
        created_by: admin.id,
        created_at: now,
        updated_at: now,
      })
      .returning();

    return c.json(toSessionResponse(row!, test.title));
  })

  /**
   * One paste of school names becomes N sittings and N codes. Codes are minted one at a time
   * rather than in a batch because `mintCode` has to see the rows it has already written — two
   * hundred codes drawn in parallel would be two hundred reads of the same pre-insert state.
   */
  .post("/bulk", adminUser, validate("json", MockSessionBulkCreate), async (c) => {
    const admin = getUser(c);
    const data = c.req.valid("json");

    const test = await db.query.tests.findFirst({ where: eq(tests.id, data.test_id) });
    if (!test) throw notFound("Test not found");

    const now = nowIso();
    const activate = data.activate === true;
    const created: MockSessionResponse[] = [];
    for (const title of data.titles) {
      const [row] = await db
        .insert(mock_sessions)
        .values({
          test_id: data.test_id,
          title,
          code: await mintCode(),
          max_participants: data.max_participants,
          seats_taken: 0,
          status: activate ? "active" : "draft",
          scheduled_for: data.scheduled_for ?? null,
          opened_at: activate ? now : null,
          created_by: admin.id,
          created_at: now,
          updated_at: now,
        })
        .returning();
      created.push(toSessionResponse(row!, test.title));
    }

    const body: MockSessionBulkResponse = { created };
    return c.json(body);
  })

  /**
   * The list behind both the builder panel and the exam-day board. No pagination: 200 sittings
   * is the whole point of the feature and an admin wants all of them on one screen.
   */
  .get("/", adminUser, validate("query", MockSessionListQuery), async (c) => {
    const { test_id, status } = c.req.valid("query");

    const filters = [];
    if (test_id !== undefined) filters.push(eq(mock_sessions.test_id, test_id));
    if (status !== undefined) filters.push(eq(mock_sessions.status, status));

    const rows = await db
      .select({ row: mock_sessions, testTitle: tests.title })
      .from(mock_sessions)
      .innerJoin(tests, eq(tests.id, mock_sessions.test_id))
      .where(filters.length ? and(...filters) : undefined)
      // Newest first, with the id as the tiebreaker: two sittings created in the same
      // microsecond by a bulk paste would otherwise swap places between identical requests.
      .orderBy(desc(mock_sessions.created_at), desc(mock_sessions.id));

    const rollups = await rollupFor(rows.map((r) => r.row.id));
    const items = rows.map((r) => toSessionResponse(r.row, r.testTitle, rollups.get(r.row.id)));
    const body: MockSessionListResponse = { items, total: items.length };
    return c.json(body);
  })

  /** Every roster for one test, which is what "Download all reports" prints in one document. */
  .get("/reports", adminUser, validate("query", MockSessionReportsQuery), async (c) => {
    const { test_id } = c.req.valid("query");
    if (test_id === undefined) throw badRequest("test_id is required");

    const rows = await db
      .select({ row: mock_sessions, testTitle: tests.title })
      .from(mock_sessions)
      .innerJoin(tests, eq(tests.id, mock_sessions.test_id))
      .where(eq(mock_sessions.test_id, test_id))
      // Printed order, unlike the list: title-ascending, so a stack of paper is filed the way a
      // stack of paper gets filed.
      .orderBy(asc(mock_sessions.title), asc(mock_sessions.id));

    const body: MockSessionReportsResponse = { reports: await reportsFor(rows) };
    return c.json(body);
  })

  /**
   * Reads the gate flag back. The switch that writes it is PATCH /settings below; without this
   * the panel would have to guess which way the switch is currently thrown, or the flag would
   * have to be added to TestResponse — which mobile also reads, and which this feature
   * deliberately leaves alone.
   */
  .get("/settings", adminUser, validate("query", MockSessionSettingsQuery), async (c) => {
    const { test_id } = c.req.valid("query");
    if (test_id === undefined) throw badRequest("test_id is required");

    const [row] = await db
      .select({ id: tests.id, requires_mock_session: tests.requires_mock_session })
      .from(tests)
      .where(eq(tests.id, test_id))
      .limit(1);
    if (!row) throw notFound("Test not found");

    const body: MockSessionSettingsResponse = {
      test_id: row.id,
      requires_mock_session: row.requires_mock_session,
    };
    return c.json(body);
  })

  /**
   * Close many sittings at once — the end of an exam day. Each one is closed individually
   * rather than in one UPDATE because closing also freezes the roster, and that is a per-sitting
   * write. Already-closed ids are skipped silently: this is a button an admin may press twice.
   */
  .post("/close-batch", adminUser, validate("json", MockSessionCloseBatch), async (c) => {
    const { session_ids } = c.req.valid("json");

    const rows = await db
      .select({ id: mock_sessions.id })
      .from(mock_sessions)
      .where(
        and(inArray(mock_sessions.id, session_ids), inArray(mock_sessions.status, ["draft", "active"])),
      );

    const now = nowIso();
    for (const { id } of rows) {
      await db
        .update(mock_sessions)
        .set({ status: "closed", closed_at: now, updated_at: now })
        .where(eq(mock_sessions.id, id));
      await markAbsentees(id);
    }

    const body: MockSessionCloseBatchResponse = { closed: rows.length };
    return c.json(body);
  })

  /**
   * The hard gate, per test. Off by default and left off for anything a phone can sit: with it
   * on, a mobile client that knows nothing about sittings simply cannot start the test.
   */
  .patch("/settings", adminUser, validate("json", MockSessionSettingsUpdate), async (c) => {
    const { test_id, requires_mock_session } = c.req.valid("json");

    const [row] = await db
      .update(tests)
      .set({ requires_mock_session, updated_at: nowIso() })
      .where(eq(tests.id, test_id))
      .returning({ id: tests.id, requires_mock_session: tests.requires_mock_session });
    if (!row) throw notFound("Test not found");

    const body: MockSessionSettingsResponse = {
      test_id: row.id,
      requires_mock_session: row.requires_mock_session,
    };
    return c.json(body);
  })

  /**
   * Look a code up without touching anything. This is what lets the join screen show "234th
   * school · 12 of 30 seats taken" *before* a seat is spent — and what lets a pupil who has
   * already joined see their own name back.
   */
  .post("/resolve", activeUser, validate("json", MockSessionCodeBody), async (c) => {
    const user = getUser(c);
    const { row, testTitle } = await openSessionByCode(c.req.valid("json").code);

    const [mine] = await db
      .select({
        display_name: mock_session_participants.display_name,
        status: mock_session_participants.status,
      })
      .from(mock_session_participants)
      .where(
        and(
          eq(mock_session_participants.session_id, row.id),
          eq(mock_session_participants.user_id, user.id),
        ),
      )
      .limit(1);

    return c.json(previewOf(row, testTitle, mine ?? null));
  })

  /**
   * Claim a seat and go on the roster.
   *
   * Re-joining is free and idempotent: a pupil who refreshes, or whose browser retries, gets
   * their existing row back and spends no second seat. That is the `UNIQUE(session_id, user_id)`
   * constraint doing the work — checked here first for the common case, and caught below for the
   * race where two of their own requests arrive together.
   */
  .post("/join", activeUser, validate("json", MockSessionJoin), async (c) => {
    const user = getUser(c);
    const data = c.req.valid("json");
    const { row, testTitle } = await openSessionByCode(data.code);
    const name = (data.display_name ?? "").trim() || fallbackName(user);

    const [existing] = await db
      .select()
      .from(mock_session_participants)
      .where(
        and(
          eq(mock_session_participants.session_id, row.id),
          eq(mock_session_participants.user_id, user.id),
        ),
      )
      .limit(1);

    if (existing) {
      // An admin may have struck them off. Joining again puts them back on the roster without
      // going through `claimSeat`: being struck off handed their seat back (the participant
      // PATCH recounts), so taking it again is a recount too, not a claim. The room can end up
      // one over its cap that way, and that is the right answer — an admin who removed someone
      // and then let them back in has overruled the cap on purpose.
      const unremoved = existing.status === "removed";
      const [restored] = await db
        .update(mock_session_participants)
        .set({
          display_name: name,
          status: unremoved ? "joined" : existing.status,
          updated_at: nowIso(),
        })
        .where(eq(mock_session_participants.id, existing.id))
        .returning();
      if (unremoved) await recountSeats(row.id);

      // Re-read for the same reason the fresh-join path does: the seat count the pupil is shown
      // has to be the one their own request produced.
      const after = unremoved ? ((await findSession(row.id))?.row ?? row) : row;
      const body: MockSessionJoinResponse = {
        ...previewOf(after, testTitle, {
          display_name: restored!.display_name,
          status: restored!.status,
        }),
        participant_id: restored!.id,
      };
      return c.json(body);
    }

    if (!(await claimSeat(row.id))) {
      throw conflict("This sitting is full — ask your proctor for a new code");
    }

    const now = nowIso();
    try {
      const [participant] = await db
        .insert(mock_session_participants)
        .values({
          session_id: row.id,
          user_id: user.id,
          display_name: name,
          status: "joined",
          joined_at: now,
          created_at: now,
          updated_at: now,
        })
        .returning();

      // Re-read so the seat count the pupil is shown is the one their own claim produced.
      const after = (await findSession(row.id))?.row ?? row;
      const body: MockSessionJoinResponse = {
        ...previewOf(after, testTitle, {
          display_name: participant!.display_name,
          status: participant!.status,
        }),
        participant_id: participant!.id,
      };
      return c.json(body);
    } catch (err) {
      // The seat is claimed but the row is not there, so hand the seat straight back rather than
      // leaving the room looking one pupil fuller than it is.
      await releaseSeat(row.id);
      throw err;
    }
  })

  // === Parameterised paths. Nothing literal may be declared below this line. ===

  .get("/:session_id", adminUser, async (c) => {
    const sessionId = pathInt(c, "session_id");
    const hit = await findSession(sessionId);
    if (!hit) throw notFound("Sitting not found");

    const rollups = await rollupFor([sessionId]);
    return c.json(toSessionResponse(hit.row, hit.testTitle, rollups.get(sessionId)));
  })

  .patch("/:session_id", adminUser, validate("json", MockSessionUpdate), async (c) => {
    const sessionId = pathInt(c, "session_id");
    const data = c.req.valid("json");

    const hit = await findSession(sessionId);
    if (!hit) throw notFound("Sitting not found");
    const current = hit.row.status as MockSessionStatus;

    const next = data.status ?? current;
    if (!ALLOWED_TRANSITIONS[current].includes(next)) {
      throw badRequest(
        TRANSITION_REFUSALS[`${current}->${next}`] ??
          `A ${current} sitting cannot become ${next}`,
      );
    }

    // Shrinking a room below the number of people already in it would make `seats_left`
    // negative and every later join impossible without explanation. Say so instead.
    if (data.max_participants !== undefined && data.max_participants < hit.row.seats_taken) {
      throw badRequest(
        `This sitting already has ${hit.row.seats_taken} people on its roster — the cap cannot be lower than that`,
      );
    }

    const now = nowIso();
    const patch: Partial<typeof mock_sessions.$inferInsert> = { updated_at: now };
    if (data.title !== undefined) patch.title = data.title;
    if (data.max_participants !== undefined) patch.max_participants = data.max_participants;
    if (data.scheduled_for !== undefined) patch.scheduled_for = data.scheduled_for;
    if (data.notes !== undefined) patch.notes = data.notes;
    if (next !== current) {
      patch.status = next;
      if (next === "active") patch.opened_at = hit.row.opened_at ?? now;
      if (next === "closed") patch.closed_at = now;
    }

    const [row] = await db
      .update(mock_sessions)
      .set(patch)
      .where(eq(mock_sessions.id, sessionId))
      .returning();

    // Closing is what freezes the report — everyone handed a code who never started is recorded
    // as an absence rather than left looking like they might still turn up.
    if (next === "closed" && current !== "closed") await markAbsentees(sessionId);

    const rollups = await rollupFor([sessionId]);
    return c.json(toSessionResponse(row!, hit.testTitle, rollups.get(sessionId)));
  })

  /**
   * Delete, but only while nobody has joined. Once a roster exists the sitting is somebody's
   * record of an exam they sat, so the answer is 409 and the advice is to close it.
   */
  .delete("/:session_id", adminUser, async (c) => {
    const sessionId = pathInt(c, "session_id");

    const hit = await findSession(sessionId);
    if (!hit) throw notFound("Sitting not found");

    const [{ n } = { n: 0 }] = await db
      .select({ n: sql<number>`count(*)` })
      .from(mock_session_participants)
      .where(eq(mock_session_participants.session_id, sessionId));

    if (Number(n) > 0) {
      throw conflict(
        `This sitting has ${Number(n)} people on its roster — close it instead of deleting it`,
      );
    }

    await db.delete(mock_sessions).where(eq(mock_sessions.id, sessionId));
    return c.body(null, 204, { "content-type": "application/json" });
  })

  /** A code got out, or a school moved date. Mint a new one; the roster is untouched. */
  .post("/:session_id/regenerate-code", adminUser, async (c) => {
    const sessionId = pathInt(c, "session_id");
    const hit = await findSession(sessionId);
    if (!hit) throw notFound("Sitting not found");

    const [row] = await db
      .update(mock_sessions)
      .set({ code: await mintCode(), updated_at: nowIso() })
      .where(eq(mock_sessions.id, sessionId))
      .returning();

    const rollups = await rollupFor([sessionId]);
    return c.json(toSessionResponse(row!, hit.testTitle, rollups.get(sessionId)));
  })

  /** Drift repair: recompute `seats_taken` from the roster it is supposed to be counting. */
  .post("/:session_id/recount", adminUser, async (c) => {
    const sessionId = pathInt(c, "session_id");
    const hit = await findSession(sessionId);
    if (!hit) throw notFound("Sitting not found");

    await recountSeats(sessionId);
    const after = await findSession(sessionId);
    const rollups = await rollupFor([sessionId]);
    return c.json(toSessionResponse(after!.row, after!.testTitle, rollups.get(sessionId)));
  })

  /** Pull scores across from every bound attempt that has finished. Safe to press repeatedly. */
  .post("/:session_id/refresh-scores", adminUser, async (c) => {
    const sessionId = pathInt(c, "session_id");
    const hit = await findSession(sessionId);
    if (!hit) throw notFound("Sitting not found");

    const updated = await refreshScores(sessionId);
    return c.json({ updated });
  })

  /** One printed page's worth of data. */
  .get("/:session_id/report", adminUser, async (c) => {
    const sessionId = pathInt(c, "session_id");
    const hit = await findSession(sessionId);
    if (!hit) throw notFound("Sitting not found");

    const [report] = await reportsFor([hit]);
    return c.json(report as MockSessionReport);
  })

  /**
   * Correct a name before printing, or strike someone off. Renaming is the whole reason the
   * roster snapshots a name at all: pupils sign up with "asdf" and a school's results sheet
   * cannot say "asdf".
   */
  .patch(
    "/:session_id/participants/:participant_id",
    adminUser,
    validate("json", MockParticipantUpdate),
    async (c) => {
    const [sessionId, participantId] = pathInts(c, "session_id", "participant_id");
    const data = c.req.valid("json");

    const [existing] = await db
      .select()
      .from(mock_session_participants)
      .where(
        and(
          eq(mock_session_participants.id, participantId),
          eq(mock_session_participants.session_id, sessionId),
        ),
      )
      .limit(1);
    if (!existing) throw notFound("Participant not found");

    const patch: Partial<typeof mock_session_participants.$inferInsert> = { updated_at: nowIso() };
    if (data.display_name !== undefined) patch.display_name = data.display_name;
    if (data.status !== undefined) patch.status = data.status;

    const [row] = await db
      .update(mock_session_participants)
      .set(patch)
      .where(eq(mock_session_participants.id, participantId))
      .returning();

    // Striking someone off frees their seat; putting them back takes one. Anything else leaves
    // the count alone. `recountSeats` is the single definition of what the count means, so it
    // is reused rather than re-derived with +1/-1 arithmetic that could drift from it.
    if (
      data.status !== undefined &&
      (data.status === "removed") !== (existing.status === "removed")
    ) {
      await recountSeats(sessionId);
    }

    return c.json(toParticipantRow(row!));
    },
  );
