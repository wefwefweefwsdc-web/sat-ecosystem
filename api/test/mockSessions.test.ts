/**
 * Mock sittings — the 200-school exam day.
 *
 * There is no pytest original for this file: sittings are new, so everything here is written
 * against the behaviour the feature promises rather than against a Python contract. Four of
 * those promises are the reason the tables exist at all, and each has a case below that fails
 * loudly if it ever stops being true:
 *
 *  - **A seat cap is a cap.** The thirty-first pupil is refused, in words a proctor can act on.
 *  - **Re-joining is free.** A pupil who refreshes, or whose browser retries, does not spend a
 *    second seat and does not appear twice on the sheet.
 *  - **A closed sitting is a printed record.** It cannot be re-opened, its roster is frozen, and
 *    nothing a pupil does afterwards — renaming themselves, deleting their own attempt — can
 *    change what a school has already filed.
 *  - **Literal paths come before `/:session_id`.** The route-order accident that `tests/routes.ts`
 *    documents is a live trap in this module too, so `/reports` and `/settings` are asserted to
 *    still be themselves rather than a 422 about "reports" not being an integer.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
  cleanupSat,
  createFullSat,
  createTest,
  createUser,
  del,
  get,
  patch,
  post,
  testAdmin,
  testStudent,
  tokenFor,
  type DbUser,
  type SatFixture,
} from "./helpers";

let sat: SatFixture;
let admin: DbUser;
let adminToken: string;
let student: DbUser;
let studentToken: string;

beforeEach(async () => {
  // Users first: `mock_session_participants` cascades from both sides, and dropping the tests
  // afterwards takes the sittings with them.
  await cleanup();
  await cleanupSat();
  sat = await createFullSat();
  admin = await testAdmin();
  adminToken = await tokenFor(admin);
  student = await testStudent();
  studentToken = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupSat();
});

const as = (token: string) => ({ headers: authHeaders(token) });
const asAdmin = () => as(adminToken);
const asStudent = () => as(studentToken);

/** One more pupil in the room. `cleanup()` drops every @test.com address again. */
async function pupil(n: number): Promise<{ user: DbUser; token: string }> {
  const user = await createUser({ email: `pupil${n}@test.com`, full_name: `Pupil ${n}` });
  return { user, token: await tokenFor(user) };
}

async function createSitting(body: Record<string, unknown> = {}) {
  const res = await post("/mock-sessions", {
    ...asAdmin(),
    json: { test_id: sat.test.id, title: "234th school", ...body },
  });
  expect(res.status).toBe(200);
  return res.json();
}

/** An open sitting — the only kind a pupil can join. */
const openSitting = (body: Record<string, unknown> = {}) =>
  createSitting({ activate: true, ...body });

const join = (token: string, code: string, display_name?: string) =>
  post("/mock-sessions/join", {
    ...as(token),
    json: display_name === undefined ? { code } : { code, display_name },
  });

const resolve = (token: string, code: string) =>
  post("/mock-sessions/resolve", { ...as(token), json: { code } });

const readSitting = async (id: number) =>
  (await get(`/mock-sessions/${id}`, asAdmin())).json();

const rosterOf = (sessionId: number) =>
  db
    .select()
    .from(schema.mock_session_participants)
    .where(eq(schema.mock_session_participants.session_id, sessionId))
    .orderBy(schema.mock_session_participants.id);

const rowFor = async (sessionId: number, userId: number) => {
  const [row] = await db
    .select()
    .from(schema.mock_session_participants)
    .where(
      and(
        eq(schema.mock_session_participants.session_id, sessionId),
        eq(schema.mock_session_participants.user_id, userId),
      ),
    );
  return row;
};

// --- the exam itself, borrowed from attempts.test.ts -------------------------------------------

async function answersFor(moduleId: number, correct: number) {
  const qs = await sat.questionsOf(moduleId);
  return qs.map((q, i) => ({
    question_id: q.id,
    answer: i < correct ? "B" : "A",
    time_spent_seconds: 30,
    is_flagged: false,
  }));
}

async function startAttempt(token: string) {
  const res = await post("/attempts", { ...as(token), json: { test_id: sat.test.id } });
  expect(res.status).toBe(201);
  return res.json();
}

/** Four modules, `correct` of each right. 5/10 RW twice and 5/8 Math twice scores 1080. */
async function finishTest(token: string, attemptId: number, correct = 5) {
  let moduleId: number | null = sat.first.id;
  let body: any;
  for (let i = 0; i < 4; i += 1) {
    const res = await post(`/attempts/${attemptId}/submit-module`, {
      ...as(token),
      json: {
        module_id: moduleId,
        answers: await answersFor(moduleId!, correct),
        time_spent_seconds: 900,
      },
    });
    expect(res.status).toBe(200);
    body = await res.json();
    moduleId = body.next_module_id;
  }
  expect(body.test_completed).toBe(true);
  return body;
}

/** Join, sit and finish in one go — the shape most of the reporting cases need. */
async function sitTheExam(token: string, code: string, name: string, correct = 5) {
  const joined = await join(token, code, name);
  expect(joined.status).toBe(200);
  const attempt = await startAttempt(token);
  await finishTest(token, attempt.id, correct);
  return { participant_id: (await joined.json()).participant_id, attempt_id: attempt.id };
}

// =============================================================================================
// Creating
// =============================================================================================

describe("creating a sitting", () => {
  test("mints its own code and waits in draft at the default cap", async () => {
    const body = await createSitting();

    expect(body.test_id).toBe(sat.test.id);
    expect(body.test_title).toBe(sat.test.title);
    expect(body.title).toBe("234th school");
    expect(body.code).toMatch(/^[A-Z0-9]{8}$/);
    expect(body.max_participants).toBe(30);
    expect(body.seats_taken).toBe(0);
    expect(body.seats_left).toBe(30);
    expect(body.status).toBe("draft");
    expect(body.opened_at).toBeNull();
    expect(body.closed_at).toBeNull();
    expect(body.submitted_count).toBe(0);
    expect(body.average_total).toBeNull();
  });

  test("two sittings of the same test get different codes", async () => {
    const a = await createSitting({ title: "12th school" });
    const b = await createSitting({ title: "13th school" });
    expect(a.code).not.toBe(b.code);
  });

  test("activate opens it on the spot and stamps opened_at", async () => {
    const body = await createSitting({ activate: true, max_participants: 3, notes: "Lab 2" });
    expect(body.status).toBe("active");
    expect(body.opened_at).not.toBeNull();
    expect(body.max_participants).toBe(3);
    expect(body.seats_left).toBe(3);
    expect(body.notes).toBe("Lab 2");
  });

  test("a blank title is a 422", async () => {
    const res = await post("/mock-sessions", {
      ...asAdmin(),
      json: { test_id: sat.test.id, title: "   " },
    });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["body", "title"]);
  });

  test("a cap of zero is a 422 — a room with no seats is a typo", async () => {
    const res = await post("/mock-sessions", {
      ...asAdmin(),
      json: { test_id: sat.test.id, title: "234th school", max_participants: 0 },
    });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["body", "max_participants"]);
  });

  test("an unknown test is a 404", async () => {
    const res = await post("/mock-sessions", {
      ...asAdmin(),
      json: { test_id: 999999, title: "234th school" },
    });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");
  });

  test("a student cannot create one", async () => {
    const res = await post("/mock-sessions", {
      ...asStudent(),
      json: { test_id: sat.test.id, title: "234th school" },
    });
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Insufficient permissions");
  });
});

describe("creating many at once", () => {
  test("one paste of school names becomes that many sittings, each with its own code", async () => {
    const res = await post("/mock-sessions/bulk", {
      ...asAdmin(),
      json: {
        test_id: sat.test.id,
        titles: ["12th school", "234th school", "7th lyceum"],
        max_participants: 25,
        activate: true,
      },
    });
    expect(res.status).toBe(200);
    const { created } = await res.json();

    expect(created).toHaveLength(3);
    expect(created.map((s: any) => s.title)).toEqual(["12th school", "234th school", "7th lyceum"]);
    expect(new Set(created.map((s: any) => s.code)).size).toBe(3);
    for (const s of created) {
      expect(s.max_participants).toBe(25);
      expect(s.status).toBe("active");
      expect(s.seats_taken).toBe(0);
    }
  });

  test("an empty paste is a 422", async () => {
    const res = await post("/mock-sessions/bulk", {
      ...asAdmin(),
      json: { test_id: sat.test.id, titles: [] },
    });
    expect(res.status).toBe(422);
  });

  test("an unknown test is a 404 before a single row is written", async () => {
    const res = await post("/mock-sessions/bulk", {
      ...asAdmin(),
      json: { test_id: 999999, titles: ["12th school"] },
    });
    expect(res.status).toBe(404);

    const list = await (await get(`/mock-sessions?test_id=${sat.test.id}`, asAdmin())).json();
    expect(list.total).toBe(0);
  });
});

// =============================================================================================
// Reading
// =============================================================================================

describe("listing", () => {
  test("every sitting of one test, newest first, with the total", async () => {
    const first = await createSitting({ title: "12th school" });
    const second = await createSitting({ title: "234th school" });

    const body = await (await get(`/mock-sessions?test_id=${sat.test.id}`, asAdmin())).json();
    expect(body.total).toBe(2);
    expect(body.items).toHaveLength(2);
    expect(body.items.map((s: any) => s.id)).toContain(first.id);
    expect(body.items[0].id).toBe(second.id);
  });

  test("status narrows it", async () => {
    await createSitting({ title: "still drafting" });
    const open = await openSitting({ title: "open now" });

    const body = await (
      await get(`/mock-sessions?test_id=${sat.test.id}&status=active`, asAdmin())
    ).json();
    expect(body.total).toBe(1);
    expect(body.items[0].id).toBe(open.id);
  });

  test("a non-integer test_id is a 422, never a silent NaN", async () => {
    const res = await get("/mock-sessions?test_id=abc", asAdmin());
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("int_parsing");
    expect(issue.loc).toEqual(["query", "test_id"]);
  });

  test("a student is refused the board", async () => {
    const res = await get(`/mock-sessions?test_id=${sat.test.id}`, asStudent());
    expect(res.status).toBe(403);
  });
});

/**
 * The trap `api/src/modules/tests/routes.ts` opens with: `/:session_id` swallows every literal
 * path declared after it. These two cases fail with a 422 about "reports"/"settings" not being
 * an integer the moment someone moves a route below the parameterised block.
 */
describe("route order", () => {
  test("/reports is the reports route, not a session id", async () => {
    await openSitting();
    const res = await get(`/mock-sessions/reports?test_id=${sat.test.id}`, asAdmin());
    expect(res.status).toBe(200);
    expect(Array.isArray((await res.json()).reports)).toBe(true);
  });

  test("/settings is the settings route, not a session id", async () => {
    const res = await get(`/mock-sessions/settings?test_id=${sat.test.id}`, asAdmin());
    expect(res.status).toBe(200);
    expect((await res.json()).test_id).toBe(sat.test.id);
  });

  test("a genuinely non-numeric id is still a 422", async () => {
    const res = await get("/mock-sessions/nonsense", asAdmin());
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["path", "session_id"]);
  });
});

// =============================================================================================
// The pupil's side
// =============================================================================================

describe("resolving a code", () => {
  test("shows the room without writing anything", async () => {
    const sitting = await openSitting({ max_participants: 30 });

    const res = await resolve(studentToken, sitting.code);
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.session_id).toBe(sitting.id);
    expect(body.session_title).toBe("234th school");
    expect(body.test_title).toBe(sat.test.title);
    expect(body.max_participants).toBe(30);
    expect(body.seats_taken).toBe(0);
    expect(body.seats_left).toBe(30);
    expect(body.already_joined).toBe(false);
    expect(body.display_name).toBeNull();

    // The whole point of a separate resolve: no seat was spent looking.
    expect((await readSitting(sitting.id)).seats_taken).toBe(0);
    expect(await rosterOf(sitting.id)).toHaveLength(0);
  });

  test("a code typed off a whiteboard resolves — lower case, stray spaces and all", async () => {
    const sitting = await openSitting();
    const res = await resolve(studentToken, ` ${sitting.code.toLowerCase()} `);
    expect(res.status).toBe(200);
    expect((await res.json()).session_id).toBe(sitting.id);
  });

  test("a pupil who has joined sees their own name back", async () => {
    const sitting = await openSitting();
    await join(studentToken, sitting.code, "Alisher Karimov");

    const body = await (await resolve(studentToken, sitting.code)).json();
    expect(body.already_joined).toBe(true);
    expect(body.display_name).toBe("Alisher Karimov");
    expect(body.seats_taken).toBe(1);
  });

  test("unknown, draft and closed codes are all the same four words", async () => {
    const draft = await createSitting({ title: "not open yet" });
    const closed = await openSitting({ title: "finished" });
    await patch(`/mock-sessions/${closed.id}`, { ...asAdmin(), json: { status: "closed" } });

    for (const code of ["ZZZZZZZZ", draft.code, closed.code]) {
      const res = await resolve(studentToken, code);
      expect(res.status).toBe(404);
      expect((await res.json()).detail).toBe("Invalid or expired code");
    }
  });
});

describe("claiming a seat", () => {
  test("puts the pupil on the roster with the name they typed", async () => {
    const sitting = await openSitting({ max_participants: 3 });

    const res = await join(studentToken, sitting.code, "Alisher Karimov");
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.participant_id).toBeGreaterThan(0);
    expect(body.already_joined).toBe(true);
    expect(body.display_name).toBe("Alisher Karimov");
    expect(body.seats_taken).toBe(1);
    expect(body.seats_left).toBe(2);

    const row = await rowFor(sitting.id, student.id);
    expect(row!.display_name).toBe("Alisher Karimov");
    expect(row!.status).toBe("joined");
    expect(row!.attempt_id).toBeNull();
    expect(row!.total_score).toBeNull();
  });

  test("no name typed falls back to the account's own", async () => {
    const sitting = await openSitting();
    const body = await (await join(studentToken, sitting.code)).json();
    expect(body.display_name).toBe("Test Student");
  });

  test("re-joining is free — same row, same seat, no second line on the sheet", async () => {
    const sitting = await openSitting({ max_participants: 2 });
    const first = await (await join(studentToken, sitting.code, "Alisher")).json();

    const again = await join(studentToken, sitting.code, "Alisher Karimov");
    expect(again.status).toBe(200);
    const second = await again.json();

    expect(second.participant_id).toBe(first.participant_id);
    expect(second.seats_taken).toBe(1);
    expect(second.display_name).toBe("Alisher Karimov");
    expect(await rosterOf(sitting.id)).toHaveLength(1);
  });

  test("the seat after the last one is refused in words a proctor can act on", async () => {
    const sitting = await openSitting({ max_participants: 2 });
    const a = await pupil(1);
    const b = await pupil(2);
    const c = await pupil(3);

    expect((await join(a.token, sitting.code)).status).toBe(200);
    expect((await join(b.token, sitting.code)).status).toBe(200);

    const full = await join(c.token, sitting.code);
    expect(full.status).toBe(409);
    expect((await full.json()).detail).toBe(
      "This sitting is full — ask your proctor for a new code",
    );

    // Refused means refused: no row, and the count still says two.
    expect(await rowFor(sitting.id, c.user.id)).toBeUndefined();
    expect((await readSitting(sitting.id)).seats_taken).toBe(2);
  });

  test("a pupil already on the roster gets in even when the room is full", async () => {
    const sitting = await openSitting({ max_participants: 1 });
    await join(studentToken, sitting.code, "Alisher");

    const again = await join(studentToken, sitting.code);
    expect(again.status).toBe(200);
    expect((await again.json()).seats_taken).toBe(1);
  });

  test("a draft sitting cannot be joined — the code is not live yet", async () => {
    const sitting = await createSitting();
    const res = await join(studentToken, sitting.code);
    expect(res.status).toBe(404);
    expect(await rosterOf(sitting.id)).toHaveLength(0);
  });
});

// =============================================================================================
// The admin's side
// =============================================================================================

describe("editing a sitting", () => {
  test("renaming and re-capping", async () => {
    const sitting = await createSitting();
    const res = await patch(`/mock-sessions/${sitting.id}`, {
      ...asAdmin(),
      json: { title: "234th school — morning", max_participants: 45, notes: "Lab 2" },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.title).toBe("234th school — morning");
    expect(body.max_participants).toBe(45);
    expect(body.seats_left).toBe(45);
    expect(body.notes).toBe("Lab 2");
  });

  test("the cap cannot drop below the people already in the room", async () => {
    const sitting = await openSitting({ max_participants: 5 });
    await join((await pupil(1)).token, sitting.code);
    await join((await pupil(2)).token, sitting.code);

    const res = await patch(`/mock-sessions/${sitting.id}`, {
      ...asAdmin(),
      json: { max_participants: 1 },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(
      "This sitting already has 2 people on its roster — the cap cannot be lower than that",
    );
  });

  test("an unknown sitting is a 404", async () => {
    const res = await patch("/mock-sessions/999999", { ...asAdmin(), json: { title: "x" } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Sitting not found");
  });
});

describe("draft → active → closed, and nothing else", () => {
  test("opening stamps opened_at", async () => {
    const sitting = await createSitting();
    const body = await (
      await patch(`/mock-sessions/${sitting.id}`, { ...asAdmin(), json: { status: "active" } })
    ).json();
    expect(body.status).toBe("active");
    expect(body.opened_at).not.toBeNull();
    expect(body.closed_at).toBeNull();
  });

  test("closing stamps closed_at and freezes the roster", async () => {
    const sitting = await openSitting({ max_participants: 3 });
    const a = await pupil(1);
    await join(a.token, sitting.code, "Never turned up");

    const body = await (
      await patch(`/mock-sessions/${sitting.id}`, { ...asAdmin(), json: { status: "closed" } })
    ).json();
    expect(body.status).toBe("closed");
    expect(body.closed_at).not.toBeNull();

    // "Handed a code, never started" becomes a recorded absence, not an open question.
    expect((await rowFor(sitting.id, a.user.id))!.status).toBe("no_show");
  });

  test("a closed sitting cannot be re-opened", async () => {
    const sitting = await openSitting();
    await patch(`/mock-sessions/${sitting.id}`, { ...asAdmin(), json: { status: "closed" } });

    for (const status of ["active", "draft"]) {
      const res = await patch(`/mock-sessions/${sitting.id}`, { ...asAdmin(), json: { status } });
      expect(res.status).toBe(400);
      expect((await res.json()).detail).toBe(
        "A closed sitting cannot be re-opened — create a new one instead",
      );
    }
  });

  test("an open sitting cannot go back to draft — the code is already on a whiteboard", async () => {
    const sitting = await openSitting();
    const res = await patch(`/mock-sessions/${sitting.id}`, {
      ...asAdmin(),
      json: { status: "draft" },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(
      "An open sitting cannot go back to draft — close it instead",
    );
  });

  test("re-closing is harmless, and does not move closed_at", async () => {
    const sitting = await openSitting();
    const first = await (
      await patch(`/mock-sessions/${sitting.id}`, { ...asAdmin(), json: { status: "closed" } })
    ).json();
    const second = await (
      await patch(`/mock-sessions/${sitting.id}`, { ...asAdmin(), json: { status: "closed" } })
    ).json();
    expect(second.status).toBe("closed");
    expect(second.closed_at).toBe(first.closed_at);
  });

  test("close-batch closes the whole exam day and counts what it touched", async () => {
    const draft = await createSitting({ title: "12th school" });
    const open = await openSitting({ title: "234th school" });
    const already = await openSitting({ title: "7th lyceum" });
    await patch(`/mock-sessions/${already.id}`, { ...asAdmin(), json: { status: "closed" } });

    const res = await post("/mock-sessions/close-batch", {
      ...asAdmin(),
      json: { session_ids: [draft.id, open.id, already.id] },
    });
    expect(res.status).toBe(200);
    // The already-closed one is skipped silently: this is a button an admin may press twice.
    expect((await res.json()).closed).toBe(2);

    for (const id of [draft.id, open.id, already.id]) {
      expect((await readSitting(id)).status).toBe("closed");
    }

    const again = await post("/mock-sessions/close-batch", {
      ...asAdmin(),
      json: { session_ids: [draft.id, open.id, already.id] },
    });
    expect((await again.json()).closed).toBe(0);
  });
});

describe("deleting", () => {
  test("an empty sitting goes", async () => {
    const sitting = await createSitting();
    const res = await del(`/mock-sessions/${sitting.id}`, asAdmin());
    expect(res.status).toBe(204);
    expect((await get(`/mock-sessions/${sitting.id}`, asAdmin())).status).toBe(404);
  });

  test("one with a roster is somebody's record of an exam — 409, close it instead", async () => {
    const sitting = await openSitting();
    await join(studentToken, sitting.code, "Alisher");

    const res = await del(`/mock-sessions/${sitting.id}`, asAdmin());
    expect(res.status).toBe(409);
    expect((await res.json()).detail).toBe(
      "This sitting has 1 people on its roster — close it instead of deleting it",
    );
    expect((await get(`/mock-sessions/${sitting.id}`, asAdmin())).status).toBe(200);
  });

  test("an unknown sitting is a 404", async () => {
    const res = await del("/mock-sessions/999999", asAdmin());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Sitting not found");
  });
});

describe("regenerating a code", () => {
  test("the old code stops working, the roster does not move", async () => {
    const sitting = await openSitting();
    await join(studentToken, sitting.code, "Alisher");
    const old = sitting.code;

    const res = await post(`/mock-sessions/${sitting.id}/regenerate-code`, asAdmin());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.code).not.toBe(old);
    expect(body.code).toMatch(/^[A-Z0-9]{8}$/);
    expect(body.seats_taken).toBe(1);
    expect(await rosterOf(sitting.id)).toHaveLength(1);

    expect((await resolve(studentToken, old)).status).toBe(404);
    expect((await resolve(studentToken, body.code)).status).toBe(200);
  });
});

describe("correcting the roster before it is printed", () => {
  test("an admin renames a pupil who signed up as asdf", async () => {
    const sitting = await openSitting();
    const joined = await (await join(studentToken, sitting.code, "asdf")).json();

    const res = await patch(`/mock-sessions/${sitting.id}/participants/${joined.participant_id}`, {
      ...asAdmin(),
      json: { display_name: "Alisher Karimov" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).display_name).toBe("Alisher Karimov");

    const report = await (await get(`/mock-sessions/${sitting.id}/report`, asAdmin())).json();
    expect(report.participants[0].display_name).toBe("Alisher Karimov");
  });

  test("striking someone off hands their seat back and takes them off the sheet", async () => {
    const sitting = await openSitting({ max_participants: 2 });
    const a = await pupil(1);
    const joined = await (await join(a.token, sitting.code, "Never turned up")).json();

    await patch(`/mock-sessions/${sitting.id}/participants/${joined.participant_id}`, {
      ...asAdmin(),
      json: { status: "removed" },
    });

    expect((await readSitting(sitting.id)).seats_taken).toBe(0);
    const report = await (await get(`/mock-sessions/${sitting.id}/report`, asAdmin())).json();
    expect(report.participants).toHaveLength(0);
    expect(report.stats.joined).toBe(0);
  });

  test("letting them back in takes the seat again rather than leaving the count short", async () => {
    const sitting = await openSitting({ max_participants: 2 });
    const joined = await (await join(studentToken, sitting.code, "Alisher")).json();
    await patch(`/mock-sessions/${sitting.id}/participants/${joined.participant_id}`, {
      ...asAdmin(),
      json: { status: "removed" },
    });

    const back = await join(studentToken, sitting.code, "Alisher");
    expect(back.status).toBe(200);
    const body = await back.json();
    expect(body.participant_id).toBe(joined.participant_id);
    expect(body.seats_taken).toBe(1);
    expect((await rowFor(sitting.id, student.id))!.status).toBe("joined");
    expect((await readSitting(sitting.id)).seats_taken).toBe(1);
  });

  test("a participant of another sitting is a 404, not somebody else's row to edit", async () => {
    const mine = await openSitting({ title: "234th school" });
    const other = await openSitting({ title: "12th school" });
    const joined = await (await join(studentToken, mine.code, "Alisher")).json();

    const res = await patch(`/mock-sessions/${other.id}/participants/${joined.participant_id}`, {
      ...asAdmin(),
      json: { display_name: "Someone else" },
    });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Participant not found");
  });
});

describe("drift repair", () => {
  test("recount recomputes seats_taken from the roster it is supposed to be counting", async () => {
    const sitting = await openSitting({ max_participants: 30 });
    await join(studentToken, sitting.code, "Alisher");

    // What a crash between claiming a seat and inserting the roster row leaves behind: the room
    // looks fuller than it is. Never emptier, which is the safe direction.
    await db
      .update(schema.mock_sessions)
      .set({ seats_taken: 9 })
      .where(eq(schema.mock_sessions.id, sitting.id));

    const res = await post(`/mock-sessions/${sitting.id}/recount`, asAdmin());
    expect(res.status).toBe(200);
    expect((await res.json()).seats_taken).toBe(1);
  });
});

// =============================================================================================
// The exam itself: binding, the write-back, and the printed page
// =============================================================================================

describe("binding an attempt to a seat", () => {
  test("starting the exam marks the roster row started and records the attempt", async () => {
    const sitting = await openSitting();
    await join(studentToken, sitting.code, "Alisher");

    const attempt = await startAttempt(studentToken);

    const row = await rowFor(sitting.id, student.id);
    expect(row!.attempt_id).toBe(attempt.id);
    expect(row!.status).toBe("started");
  });

  /**
   * The resume branch of POST /attempts returns before the insert, so the binding has to happen
   * after *both* return points. A pupil who joins, presses Start and then refreshes before
   * answering anything takes this path every single time.
   */
  test("a pupil who joins after starting is still bound on their next refresh", async () => {
    const sitting = await openSitting();
    const attempt = await startAttempt(studentToken);
    await join(studentToken, sitting.code, "Alisher");

    expect((await rowFor(sitting.id, student.id))!.attempt_id).toBeNull();

    const resumed = await startAttempt(studentToken);
    expect(resumed.id).toBe(attempt.id);
    expect((await rowFor(sitting.id, student.id))!.attempt_id).toBe(attempt.id);
  });

  /**
   * The binding is keyed on the sitting's own test, not just on the pupil. A pupil holding a
   * seat for next week's exam must not have today's attempt written onto that sheet.
   */
  test("a seat in another test's sitting is left alone", async () => {
    const other = await createTest();
    const otherSitting = await createSitting({
      test_id: other.id,
      title: "12th school",
      activate: true,
    });
    await join(studentToken, otherSitting.code, "Alisher");

    const mine = await openSitting({ title: "234th school" });
    await join(studentToken, mine.code, "Alisher");
    const attempt = await startAttempt(studentToken);

    expect((await rowFor(mine.id, student.id))!.attempt_id).toBe(attempt.id);
    const untouched = await rowFor(otherSitting.id, student.id);
    expect(untouched!.attempt_id).toBeNull();
    expect(untouched!.status).toBe("joined");
  });
});

describe("the scores on the roster", () => {
  test("finishing copies the scores across, inside the same transaction", async () => {
    const sitting = await openSitting();
    const { attempt_id } = await sitTheExam(studentToken, sitting.code, "Alisher Karimov");

    const row = await rowFor(sitting.id, student.id);
    expect(row!.status).toBe("submitted");
    expect(row!.attempt_id).toBe(attempt_id);
    expect(row!.rw_score).toBe(500);
    expect(row!.math_score).toBe(580);
    expect(row!.total_score).toBe(1080);
    expect(row!.submitted_at).not.toBeNull();
  });

  /** The reason the roster carries its own copy at all. */
  test("a pupil deleting their own attempt cannot erase a filed result", async () => {
    const sitting = await openSitting();
    const { attempt_id } = await sitTheExam(studentToken, sitting.code, "Alisher Karimov");

    expect((await del(`/attempts/${attempt_id}`, asStudent())).status).toBe(200);

    const row = await rowFor(sitting.id, student.id);
    expect(row!.attempt_id).toBeNull();
    expect(row!.total_score).toBe(1080);

    const report = await (await get(`/mock-sessions/${sitting.id}/report`, asAdmin())).json();
    expect(report.participants[0].display_name).toBe("Alisher Karimov");
    expect(report.participants[0].total_score).toBe(1080);
  });

  test("refresh-scores repairs a row the write-back never reached, and is safe to press twice", async () => {
    const sitting = await openSitting();
    await sitTheExam(studentToken, sitting.code, "Alisher Karimov");

    // A row that predates the binding, or a 9am morning nobody wants a theory about.
    await db
      .update(schema.mock_session_participants)
      .set({ rw_score: null, math_score: null, total_score: null, status: "started" })
      .where(eq(schema.mock_session_participants.session_id, sitting.id));

    const res = await post(`/mock-sessions/${sitting.id}/refresh-scores`, asAdmin());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ updated: 1 });

    const row = await rowFor(sitting.id, student.id);
    expect(row!.total_score).toBe(1080);
    expect(row!.status).toBe("submitted");

    const again = await post(`/mock-sessions/${sitting.id}/refresh-scores`, asAdmin());
    expect(await again.json()).toEqual({ updated: 0 });
  });

  test("the board rolls up how many finished and what they averaged", async () => {
    const sitting = await openSitting({ max_participants: 5 });
    const a = await pupil(1);
    const b = await pupil(2);
    const c = await pupil(3);

    await sitTheExam(a.token, sitting.code, "Pupil One", 5);
    await sitTheExam(b.token, sitting.code, "Pupil Two", 10);
    await join(c.token, sitting.code, "Pupil Three");

    const board = await readSitting(sitting.id);
    expect(board.seats_taken).toBe(3);
    expect(board.submitted_count).toBe(2);
    // 10/10 RW and 8/8 Math twice each scores 1600; 5-correct scores 1080.
    expect(board.average_total).toBe(Math.round((1080 + 1600) / 2));
  });
});

describe("the printed page", () => {
  test("one sitting's report carries the names, the scores and the roll-up", async () => {
    const sitting = await openSitting({ max_participants: 5, scheduled_for: "2026-10-04" });
    const a = await pupil(1);
    const b = await pupil(2);
    const c = await pupil(3);

    await sitTheExam(a.token, sitting.code, "Lowest Scorer", 5);
    await sitTheExam(b.token, sitting.code, "Highest Scorer", 10);
    await join(c.token, sitting.code, "Absent Pupil");

    await patch(`/mock-sessions/${sitting.id}`, { ...asAdmin(), json: { status: "closed" } });

    const res = await get(`/mock-sessions/${sitting.id}/report`, asAdmin());
    expect(res.status).toBe(200);
    const report = await res.json();

    expect(report.session.title).toBe("234th school");
    expect(report.session.test_title).toBe(sat.test.title);
    expect(report.session.code).toBe(sitting.code);
    expect(report.session.closed_at).not.toBeNull();

    // Printed order: highest total first, and everyone who did not sit at the bottom. Postgres
    // puts NULLs first on a DESC by default, which would head every page with the absentees.
    expect(report.participants.map((p: any) => p.display_name)).toEqual([
      "Highest Scorer",
      "Lowest Scorer",
      "Absent Pupil",
    ]);
    expect(report.participants[2].total_score).toBeNull();
    expect(report.participants[2].status).toBe("no_show");

    expect(report.stats).toEqual({
      joined: 3,
      submitted: 2,
      no_show: 1,
      average_total: Math.round((1600 + 1080) / 2),
      highest_total: 1600,
      lowest_total: 1080,
    });
  });

  test("a sitting nobody joined still prints, with empty stats", async () => {
    const sitting = await openSitting();
    const report = await (await get(`/mock-sessions/${sitting.id}/report`, asAdmin())).json();
    expect(report.participants).toEqual([]);
    expect(report.stats).toEqual({
      joined: 0,
      submitted: 0,
      no_show: 0,
      average_total: null,
      highest_total: null,
      lowest_total: null,
    });
  });

  test("every school of one test comes back in one call, in filing order", async () => {
    await post("/mock-sessions/bulk", {
      ...asAdmin(),
      json: { test_id: sat.test.id, titles: ["7th lyceum", "12th school", "234th school"] },
    });

    const res = await get(`/mock-sessions/reports?test_id=${sat.test.id}`, asAdmin());
    expect(res.status).toBe(200);
    const { reports } = await res.json();

    expect(reports).toHaveLength(3);
    // Title-ascending, because that is how a stack of paper gets filed — unlike the board,
    // which is newest-first.
    expect(reports.map((r: any) => r.session.title)).toEqual([
      "12th school",
      "234th school",
      "7th lyceum",
    ]);
  });

  test("a pupil renaming themselves afterwards cannot rewrite a filed sheet", async () => {
    const sitting = await openSitting();
    await sitTheExam(studentToken, sitting.code, "Alisher Karimov");
    await patch(`/mock-sessions/${sitting.id}`, { ...asAdmin(), json: { status: "closed" } });

    const renamed = await patch("/users/me", { ...asStudent(), json: { full_name: "Someone Else" } });
    expect(renamed.status).toBe(200);

    const report = await (await get(`/mock-sessions/${sitting.id}/report`, asAdmin())).json();
    expect(report.participants[0].display_name).toBe("Alisher Karimov");
  });

  test("an unknown sitting has no page", async () => {
    const res = await get("/mock-sessions/999999/report", asAdmin());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Sitting not found");
  });
});

// =============================================================================================
// The optional hard gate
// =============================================================================================

describe("requiring a sitting to start the test", () => {
  const settings = () => get(`/mock-sessions/settings?test_id=${sat.test.id}`, asAdmin());
  const setGate = (requires_mock_session: boolean) =>
    patch("/mock-sessions/settings", {
      ...asAdmin(),
      json: { test_id: sat.test.id, requires_mock_session },
    });

  test("it is off until an admin turns it on", async () => {
    const res = await settings();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ test_id: sat.test.id, requires_mock_session: false });
  });

  test("turning it on is readable back", async () => {
    expect((await setGate(true)).status).toBe(200);
    expect((await (await settings()).json()).requires_mock_session).toBe(true);
    await setGate(false);
    expect((await (await settings()).json()).requires_mock_session).toBe(false);
  });

  test("with it on, a pupil with no seat is turned away", async () => {
    await setGate(true);
    const res = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe(
      "This test is only open to a mock sitting — enter your sitting code first",
    );
  });

  test("with it on, a pupil who joined starts normally", async () => {
    const sitting = await openSitting();
    await setGate(true);
    await join(studentToken, sitting.code, "Alisher");

    const res = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(res.status).toBe(201);
    expect((await rowFor(sitting.id, student.id))!.status).toBe("started");
  });

  /**
   * The gate sits *below* the resume branch on purpose. A pupil halfway through Module 2 when a
   * proctor closes their sitting must still be able to refresh and carry on — that is the
   * difference between a controlled exam and a ruined one.
   */
  test("a pupil already mid-exam is never locked out of their own attempt", async () => {
    const attempt = await startAttempt(studentToken);
    await setGate(true);

    const res = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(res.status).toBe(201);
    expect((await res.json()).id).toBe(attempt.id);
  });

  test("an unknown test has no settings to read or write", async () => {
    expect((await get("/mock-sessions/settings?test_id=999999", asAdmin())).status).toBe(404);
    const res = await patch("/mock-sessions/settings", {
      ...asAdmin(),
      json: { test_id: 999999, requires_mock_session: true },
    });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");
  });

  test("a student cannot throw the switch on their own test", async () => {
    const res = await patch("/mock-sessions/settings", {
      ...asStudent(),
      json: { test_id: sat.test.id, requires_mock_session: false },
    });
    expect(res.status).toBe(403);
  });
});
// =============================================================================================
// A spent code
// =============================================================================================

/**
 * Once a pupil has handed the paper in, their code is spent. The rule is enforced in
 * `POST /attempts` rather than at `/resolve` or `/join`, because those two are only one of
 * eight ways into an exam — the dashboard, the test list, a legacy code and a phone all skip
 * them — and because a throw from `/resolve` drops the web client into its `access-by-code`
 * fall-through, which checks no seat at all.
 *
 * The one deliberate hole is a pupil who is mid-exam: joined or started and not yet submitted.
 * They must *always* get back in. A crash, a refresh, a flat battery or a swapped machine
 * halfway through Module 2 is not a re-sit.
 */
describe("a code that has been spent", () => {
  test("re-typing it says so, and offers nothing to press", async () => {
    const sitting = await openSitting();
    await sitTheExam(studentToken, sitting.code, "Alisher Karimov");

    const res = await resolve(studentToken, sitting.code);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.already_joined).toBe(true);
    expect(body.already_submitted).toBe(true);
    expect(body.display_name).toBe("Alisher Karimov");
  });

  test("starting the exam again is refused, in words that point at the result", async () => {
    const sitting = await openSitting();
    await sitTheExam(studentToken, sitting.code, "Alisher Karimov");

    const res = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe(
      "You have already completed this sitting — open your score report to see your result",
    );
  });

  /**
   * The gate is off for this test, which is the case that started all this: the pupil in the
   * screenshot walked back in through a sitting nobody had switched the gate on for.
   */
  test("a different exam config does not get round it either", async () => {
    const sitting = await openSitting();
    await sitTheExam(studentToken, sitting.code, "Alisher Karimov");

    const res = await post("/attempts", {
      ...asStudent(),
      json: { test_id: sat.test.id, config: { scope: "math_only", time_multiplier: 2 } },
    });
    expect(res.status).toBe(403);
  });

  test("deleting their own attempt does not un-spend it", async () => {
    const sitting = await openSitting();
    const { attempt_id } = await sitTheExam(studentToken, sitting.code, "Alisher Karimov");
    expect((await del(`/attempts/${attempt_id}`, asStudent())).status).toBe(200);

    const res = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(res.status).toBe(403);
  });

  /** An admin striking them off is the deliberate way back in, and the only one. */
  test("a pupil an admin removed may sit again", async () => {
    const sitting = await openSitting();
    await sitTheExam(studentToken, sitting.code, "Alisher Karimov");
    const row = await rowFor(sitting.id, student.id);

    const patched = await patch(`/mock-sessions/${sitting.id}/participants/${row!.id}`, {
      ...asAdmin(),
      json: { status: "removed" },
    });
    expect(patched.status).toBe(200);

    const res = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(res.status).toBe(201);
  });

  test("a pupil who joined but has not submitted is always let back in", async () => {
    const sitting = await openSitting();
    await join(studentToken, sitting.code, "Alisher");
    const first = await startAttempt(studentToken);

    const res = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(res.status).toBe(201);
    expect((await res.json()).id).toBe(first.id);
  });

  /** The rule is roster-scoped. An ordinary practice test is not rationed by it. */
  test("a pupil with no seat on this test is untouched", async () => {
    const other = await createTest({ title: "Next week [bun-test]" });
    const elsewhere = await createSitting({
      test_id: other.id,
      title: "12th school",
      activate: true,
    });
    await join(studentToken, elsewhere.code, "Alisher");
    await db
      .update(schema.mock_session_participants)
      .set({ status: "submitted" })
      .where(eq(schema.mock_session_participants.session_id, elsewhere.id));

    const res = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(res.status).toBe(201);
  });

  test("their classmate is not stopped by their result", async () => {
    const sitting = await openSitting({ max_participants: 5 });
    await sitTheExam(studentToken, sitting.code, "Alisher Karimov");

    const other = await pupil(1);
    const joined = await join(other.token, sitting.code, "Pupil One");
    expect(joined.status).toBe(200);
    const res = await post("/attempts", { ...as(other.token), json: { test_id: sat.test.id } });
    expect(res.status).toBe(201);
  });
});

// =============================================================================================
// Two sheets, one pupil
// =============================================================================================

describe("binding when a pupil holds more than one seat", () => {
  /**
   * The first draft of `bindAttempt` updated *every* unbound row for the test, so a pupil
   * registered in two schools' sittings of the same paper had both rosters stamped with the one
   * attempt — and both schools printed the same score for them.
   */
  test("only the seat they are actually sitting in is written", async () => {
    const first = await openSitting({ title: "234th school" });
    const second = await openSitting({ title: "12th school" });
    await join(studentToken, first.code, "Alisher");
    await join(studentToken, second.code, "Alisher");

    const attempt = await startAttempt(studentToken);

    expect((await rowFor(second.id, student.id))!.attempt_id).toBe(attempt.id);
    const stale = await rowFor(first.id, student.id);
    expect(stale!.attempt_id).toBeNull();
    expect(stale!.status).toBe("joined");
  });

  /**
   * A pupil who starts inside the sitting and then restarts the same paper with a different
   * config gets a second attempt beside the first. The binding has to follow them, or the row
   * stays pointed at an attempt that will never be completed and the school's sheet prints them
   * as a blank no-show however well they did.
   */
  test("a restart under a different config takes the binding with it", async () => {
    const sitting = await openSitting();
    await join(studentToken, sitting.code, "Alisher Karimov");
    const abandoned = await startAttempt(studentToken);

    const res = await post("/attempts", {
      ...asStudent(),
      json: { test_id: sat.test.id, config: { scope: "full", time_multiplier: 2 } },
    });
    expect(res.status).toBe(201);
    const restarted = await res.json();
    expect(restarted.id).not.toBe(abandoned.id);
    expect((await rowFor(sitting.id, student.id))!.attempt_id).toBe(restarted.id);

    await finishTest(studentToken, restarted.id);
    const row = await rowFor(sitting.id, student.id);
    expect(row!.status).toBe("submitted");
    expect(row!.total_score).toBe(1080);
  });

  /** A filed score is never re-bindable, whatever the pupil starts afterwards. */
  test("a submitted seat is not stolen by a later attempt", async () => {
    const sitting = await openSitting({ max_participants: 5 });
    const { attempt_id } = await sitTheExam(studentToken, sitting.code, "Alisher Karimov");

    // Only an admin can put them back in the room, and that is a fresh seat, not the filed one.
    const row = await rowFor(sitting.id, student.id);
    await patch(`/mock-sessions/${sitting.id}/participants/${row!.id}`, {
      ...asAdmin(),
      json: { status: "removed" },
    });
    const again = await startAttempt(studentToken);

    const after = await rowFor(sitting.id, student.id);
    expect(after!.attempt_id).toBe(attempt_id);
    expect(after!.total_score).toBe(1080);
    expect(again.id).not.toBe(attempt_id);
  });
});

// =============================================================================================
// Which attempt actually prints
// =============================================================================================

/**
 * The binding a pupil gets when they press Start is a guess: it has to name one attempt before
 * anyone knows which one they will hand in. A second start with a different config moves it, and
 * the write-back is keyed on `attempt_id`, so a guess left uncorrected prints a pupil who sat the
 * whole paper as a blank no-show — and, because the roster row never reaches `submitted`, leaves
 * their code unspent for ever.
 *
 * So the binding is made again inside the completion transaction. Whichever attempt the pupil
 * finishes first claims the seat; a `submitted` row is still never re-bindable, so a filed score
 * cannot be stolen by whatever they start afterwards.
 */
describe("the attempt they actually hand in", () => {
  test("finishing the older of two attempts still prints, and still spends the code", async () => {
    const sitting = await openSitting();
    await join(studentToken, sitting.code, "Alisher Karimov");
    const first = await startAttempt(studentToken);

    // A second start with a different config takes the binding away from `first`.
    const res = await post("/attempts", {
      ...asStudent(),
      json: { test_id: sat.test.id, config: { scope: "full", time_multiplier: 2 } },
    });
    expect(res.status).toBe(201);
    const second = await res.json();
    expect(second.id).not.toBe(first.id);
    expect((await rowFor(sitting.id, student.id))!.attempt_id).toBe(second.id);

    // They go back to the first one and finish it. That is the paper the school watched them sit.
    await finishTest(studentToken, first.id);

    const row = await rowFor(sitting.id, student.id);
    expect(row!.attempt_id).toBe(first.id);
    expect(row!.status).toBe("submitted");
    expect(row!.total_score).toBe(1080);

    const again = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(again.status).toBe(403);
  });

  /**
   * `/exam/:id` resumes by attempt id and never looks at a roster, so a leftover IN_PROGRESS row
   * is a back door round the spent code: the dashboard offers it under "Continue where you left
   * off" and hands the pupil the paper they have just sat.
   */
  test("a leftover attempt on the same paper is retired when the sitting one finishes", async () => {
    const sitting = await openSitting();
    await join(studentToken, sitting.code, "Alisher Karimov");
    const abandoned = await startAttempt(studentToken);

    const res = await post("/attempts", {
      ...asStudent(),
      json: { test_id: sat.test.id, config: { scope: "full", time_multiplier: 2 } },
    });
    const sat_one = await res.json();
    await finishTest(studentToken, sat_one.id);

    const resumed = await get(`/attempts/${abandoned.id}/current-module`, asStudent());
    expect(resumed.status).toBe(404);
  });

  /** The retirement is for sittings only. An ordinary practice test is not rationed. */
  test("a paused practice attempt survives another one finishing", async () => {
    const paused = await startAttempt(studentToken);

    const res = await post("/attempts", {
      ...asStudent(),
      json: { test_id: sat.test.id, config: { scope: "full", time_multiplier: 2 } },
    });
    expect(res.status).toBe(201);
    await finishTest(studentToken, (await res.json()).id);

    const resumed = await get(`/attempts/${paused.id}/current-module`, asStudent());
    expect(resumed.status).toBe(200);
  });

  /**
   * Striking a pupil off and letting them back in is the sanctioned way to grant a re-sit. The
   * row they re-join is the same row, still carrying the first score, so re-binding has to wipe
   * the sheet — otherwise the school prints their first result against their second sitting.
   */
  test("a re-admitted pupil prints their second score, not their first", async () => {
    const sitting = await openSitting();
    const { attempt_id } = await sitTheExam(studentToken, sitting.code, "Alisher Karimov");
    const row = await rowFor(sitting.id, student.id);
    expect(row!.total_score).toBe(1080);

    await patch(`/mock-sessions/${sitting.id}/participants/${row!.id}`, {
      ...asAdmin(),
      json: { status: "removed" },
    });
    expect((await join(studentToken, sitting.code, "Alisher Karimov")).status).toBe(200);

    const again = await startAttempt(studentToken);
    expect(again.id).not.toBe(attempt_id);
    const cleared = await rowFor(sitting.id, student.id);
    expect(cleared!.attempt_id).toBe(again.id);
    expect(cleared!.total_score).toBeNull();

    const finished = await finishTest(studentToken, again.id, 8);
    const after = await rowFor(sitting.id, student.id);
    expect(after!.attempt_id).toBe(again.id);
    expect(after!.status).toBe("submitted");
    expect(after!.total_score).toBe(finished.total_score);
  });

  /**
   * The migration turned every `tests.mock_code` into a sitting. Those are standing class codes —
   * printed months ago, re-used every revision week — and spending them would quietly break a
   * teacher's whole term. A backfilled sitting is exactly one whose code is still its test's
   * `mock_code`, which `mintCode()` guarantees a real sitting code can never be.
   */
  test("a legacy class code is never spent", async () => {
    const sitting = await openSitting();
    await db
      .update(schema.tests)
      .set({ mock_code: sitting.code })
      .where(eq(schema.tests.id, sat.test.id));

    await sitTheExam(studentToken, sitting.code, "Alisher Karimov");
    expect((await rowFor(sitting.id, student.id))!.status).toBe("submitted");

    const res = await post("/attempts", { ...asStudent(), json: { test_id: sat.test.id } });
    expect(res.status).toBe(201);
  });
});
