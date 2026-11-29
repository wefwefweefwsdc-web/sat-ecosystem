/**
 * The head-counselor half of counselor.py: classes, roster, leaderboard.
 *
 * There is no `backend/tests/test_counselor.py`, so this suite is written against the Python
 * source rather than ported from one. What it pins down is the behaviour a reader of the file
 * would not predict:
 *
 *   - the two "is this subscription active?" rules disagree — the SQL count on `GET /classes`
 *     wants `expires_at > now`, `_sub_active` only rejects `expires_at < now`;
 *   - that count's LEFT JOIN is an INNER JOIN in disguise, because `plan != 'FREE'` is NULL
 *     for a student with no subscription row;
 *   - `PATCH` returned `active_member_count: 0` as a literal in Python — the one documented bug
 *     this port does not reproduce, because the edit dialog patches its card from the response;
 *   - `PATCH` applies a field only when it is not None, so a description can never be cleared;
 *   - `DELETE` is a soft delete, and only the list route filters on `is_active` — the roster
 *     keeps answering for a class that is gone from the portal;
 *   - `_productivity` reads `latest_score or 400`, so a stored 0 is "no score", and every
 *     channel is capped at its ceiling;
 *   - `rank` is the row number, not a competition rank, and ties keep the order the sort was
 *     handed them in.
 *
 * Fixture classes carry a `[bun-test]` marker in their name so cleanup can find them again.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
  cleanupSat,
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
} from "./helpers";

const MARK = "[bun-test]";

let counselor: DbUser;
let counselorToken: string;
let rival: DbUser; // a second head counselor: their classes must read as "not found"
let rivalToken: string;
let admin: DbUser;
let adminToken: string;
let student: DbUser;
let studentToken: string;

const asCounselor = () => ({ headers: authHeaders(counselorToken) });
const asRival = () => ({ headers: authHeaders(rivalToken) });
const asAdmin = () => ({ headers: authHeaders(adminToken) });
const asStudent = () => ({ headers: authHeaders(studentToken) });

async function cleanupClasses() {
  await db.delete(schema.counselor_classes).where(like(schema.counselor_classes.name, `%${MARK}`));
  await cleanupSat();
}

beforeEach(async () => {
  await cleanup();
  await cleanupClasses();
  counselor = await createUser({
    email: "counselor@test.com",
    full_name: "Test Counselor",
    role: "HEAD_COUNSELOR",
    subscription: false,
  });
  counselorToken = await tokenFor(counselor);
  rival = await createUser({
    email: "rival-counselor@test.com",
    full_name: "Rival Counselor",
    role: "HEAD_COUNSELOR",
    subscription: false,
  });
  rivalToken = await tokenFor(rival);
  admin = await testAdmin();
  adminToken = await tokenFor(admin);
  student = await testStudent();
  studentToken = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupClasses();
});

const stamp = () => new Date().toISOString();
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

let codeCounter = 0;
const nextCode = () => `BT${String(++codeCounter).padStart(6, "0")}`;

async function createClass(o: {
  counselorId?: number;
  name?: string;
  description?: string | null;
  is_active?: boolean;
  created_at?: string;
}) {
  const now = stamp();
  const [cls] = await db
    .insert(schema.counselor_classes)
    .values({
      counselor_id: o.counselorId ?? counselor.id,
      name: `${o.name ?? "Class A"} ${MARK}`,
      description: o.description === undefined ? "The morning cohort" : o.description,
      join_code: nextCode(),
      is_active: o.is_active ?? true,
      created_at: o.created_at ?? now,
      updated_at: now,
    })
    .returning();
  return cls!;
}

/** A member of a class, optionally with a subscription and an analytics row. */
async function addMember(o: {
  classId: number;
  email: string;
  full_name?: string | null;
  joined_at?: string;
  plan?: "FREE" | "BASIC" | "PREMIUM" | null; // null = no subscription row at all
  expires_at?: string | null;
  analytics?: {
    total_tests_taken?: number;
    total_study_time_minutes?: number;
    latest_score?: number | null;
    highest_score?: number | null;
    average_score?: number | null;
    current_streak_days?: number;
    last_activity_date?: string | null;
  } | null;
}): Promise<DbUser> {
  const now = stamp();
  const user = await createUser({
    email: o.email,
    full_name: o.full_name === undefined ? "Member" : o.full_name,
    subscription: false,
  });
  if (o.plan !== null && o.plan !== undefined) {
    await db.insert(schema.subscriptions).values({
      user_id: user.id,
      plan: o.plan,
      status: "ACTIVE",
      expires_at: o.expires_at === undefined ? inDays(30) : o.expires_at,
      created_at: now,
      updated_at: now,
    });
  }
  if (o.analytics) {
    const a = o.analytics;
    await db.insert(schema.student_analytics).values({
      user_id: user.id,
      total_tests_taken: a.total_tests_taken ?? 0,
      total_questions_answered: 0,
      total_study_time_minutes: a.total_study_time_minutes ?? 0,
      latest_score: a.latest_score ?? null,
      highest_score: a.highest_score ?? null,
      average_score: a.average_score ?? null,
      current_streak_days: a.current_streak_days ?? 0,
      longest_streak_days: 0,
      last_activity_date: a.last_activity_date ?? null,
      last_calculated_at: now,
      created_at: now,
      updated_at: now,
    });
  }
  await db.insert(schema.counselor_class_members).values({
    class_id: o.classId,
    student_id: user.id,
    joined_at: o.joined_at ?? now,
    created_at: now,
    updated_at: now,
  });
  return user;
}

// ── GET /counselor/classes ────────────────────────────────────────────────────

describe("GET /counselor/classes", () => {
  test("401 without a token, 403 for a student", async () => {
    const anon = await get("/counselor/classes");
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ detail: "Not authenticated" });

    const asPupil = await get("/counselor/classes", asStudent());
    expect(asPupil.status).toBe(403);
    expect(await asPupil.json()).toEqual({ detail: "Insufficient permissions" });
  });

  test("a counselor with no classes gets an empty list, not a 404", async () => {
    const res = await get("/counselor/classes", asCounselor());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  test("newest first, soft-deleted classes hidden, other counselors' classes invisible", async () => {
    const old = await createClass({ name: "Older", created_at: "2024-01-01T00:00:00Z" });
    const fresh = await createClass({ name: "Newer", created_at: "2026-01-01T00:00:00Z" });
    await createClass({ name: "Closed", is_active: false });
    await createClass({ name: "Theirs", counselorId: rival.id });

    const res = await get("/counselor/classes", asCounselor());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((c: { id: number }) => c.id)).toEqual([fresh.id, old.id]);
    expect(body[0]).toEqual({
      id: fresh.id,
      name: `Newer ${MARK}`,
      description: "The morning cohort",
      join_code: fresh.join_code,
      is_active: true,
      member_count: 0,
      active_member_count: 0,
      avg_latest_score: null,
      total_tests_taken: 0,
      created_at: "2026-01-01T00:00:00Z",
    });
  });

  test("active_member_count skips free, expired and subscription-less members", async () => {
    const cls = await createClass({ name: "Counted" });
    await addMember({ classId: cls.id, email: "paid@test.com", plan: "PREMIUM" });
    await addMember({
      classId: cls.id,
      email: "forever@test.com",
      plan: "PREMIUM",
      expires_at: null, // an open-ended subscription counts
    });
    await addMember({ classId: cls.id, email: "free@test.com", plan: "FREE" });
    await addMember({
      classId: cls.id,
      email: "lapsed@test.com",
      plan: "PREMIUM",
      expires_at: inDays(-1),
    });
    // No subscription row at all. The join is written as a LEFT JOIN, but `plan != 'FREE'` is
    // NULL for the missing row, so the filter drops them just as an inner join would.
    await addMember({ classId: cls.id, email: "nosub@test.com", plan: null });

    const res = await get("/counselor/classes", asCounselor());
    const [row] = await res.json();
    expect(row.member_count).toBe(5);
    expect(row.active_member_count).toBe(2);
  });

  test("an admin sees their own classes, not the counselor's", async () => {
    await createClass({ name: "Counselor's" });
    const mine = await createClass({ name: "Admin's", counselorId: admin.id });

    const res = await get("/counselor/classes", asAdmin());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((c: { id: number }) => c.id)).toEqual([mine.id]);
  });
});

// ── POST /counselor/classes ───────────────────────────────────────────────────

describe("POST /counselor/classes", () => {
  test("201 with a fresh eight-character join code", async () => {
    const res = await post("/counselor/classes", {
      ...asCounselor(),
      json: { name: `Made here ${MARK}`, description: "Evenings" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe(`Made here ${MARK}`);
    expect(body.description).toBe("Evenings");
    expect(body.is_active).toBe(true);
    expect(body.member_count).toBe(0);
    expect(body.active_member_count).toBe(0);
    expect(body.join_code).toMatch(/^[A-Z0-9]{8}$/);
    expect(typeof body.created_at).toBe("string");

    const [row] = await db
      .select()
      .from(schema.counselor_classes)
      .where(eq(schema.counselor_classes.id, body.id));
    expect(row!.counselor_id).toBe(counselor.id);
  });

  test("description is optional and lands as null", async () => {
    const res = await post("/counselor/classes", {
      ...asCounselor(),
      json: { name: `Bare ${MARK}` },
    });
    expect(res.status).toBe(201);
    expect((await res.json()).description).toBeNull();
  });

  test("the name and description constraints are enforced", async () => {
    const empty = await post("/counselor/classes", { ...asCounselor(), json: { name: "" } });
    expect(empty.status).toBe(422);

    const long = await post("/counselor/classes", {
      ...asCounselor(),
      json: { name: "x".repeat(256) },
    });
    expect(long.status).toBe(422);

    // Only ClassCreate carries max_length=1000; ClassUpdate has no Field at all, which is why
    // the same text is refused here and accepted by PATCH.
    const wordy = await post("/counselor/classes", {
      ...asCounselor(),
      json: { name: `Wordy ${MARK}`, description: "x".repeat(1001) },
    });
    expect(wordy.status).toBe(422);

    const missing = await post("/counselor/classes", { ...asCounselor(), json: {} });
    expect(missing.status).toBe(422);
  });

  test("a student cannot open a class", async () => {
    const res = await post("/counselor/classes", {
      ...asStudent(),
      json: { name: `Nope ${MARK}` },
    });
    expect(res.status).toBe(403);
  });
});

// ── PATCH /counselor/classes/{class_id} ───────────────────────────────────────

describe("PATCH /counselor/classes/{class_id}", () => {
  test("renames, and reports both member counts honestly", async () => {
    const cls = await createClass({ name: "Before" });
    await addMember({ classId: cls.id, email: "paid@test.com", plan: "PREMIUM" });
    await addMember({ classId: cls.id, email: "free@test.com", plan: "FREE" });

    const res = await patch(`/counselor/classes/${cls.id}`, {
      ...asCounselor(),
      json: { name: `After ${MARK}` },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.name).toBe(`After ${MARK}`);
    expect(body.description).toBe("The morning cohort");
    expect(body.member_count).toBe(2);
    // One of those two has a live PREMIUM subscription. Python printed a literal 0 here while
    // `GET /classes` printed 1 for the same class; the response now comes from the same
    // builder the list route uses, so the two agree.
    expect(body.active_member_count).toBe(1);
  });

  test("a null description is a no-op — a description cannot be cleared", async () => {
    const cls = await createClass({ name: "Keeps it", description: "Stays put" });

    const nulled = await patch(`/counselor/classes/${cls.id}`, {
      ...asCounselor(),
      json: { description: null },
    });
    expect(nulled.status).toBe(200);
    expect((await nulled.json()).description).toBe("Stays put");

    const empty = await patch(`/counselor/classes/${cls.id}`, { ...asCounselor(), json: {} });
    expect(empty.status).toBe(200);
    const body = await empty.json();
    expect(body.name).toBe(`Keeps it ${MARK}`);
    expect(body.description).toBe("Stays put");

    // An empty string is not None, so this is the only way to blank it out.
    const blanked = await patch(`/counselor/classes/${cls.id}`, {
      ...asCounselor(),
      json: { description: "" },
    });
    expect((await blanked.json()).description).toBe("");
  });

  test("a 1001-character description is accepted here and refused on create", async () => {
    const cls = await createClass({ name: "Wordy" });
    const res = await patch(`/counselor/classes/${cls.id}`, {
      ...asCounselor(),
      json: { description: "x".repeat(1001) },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).description).toHaveLength(1001);
  });

  test("an empty name is still refused", async () => {
    const cls = await createClass({ name: "Named" });
    const res = await patch(`/counselor/classes/${cls.id}`, {
      ...asCounselor(),
      json: { name: "" },
    });
    expect(res.status).toBe(422);
  });

  test("another counselor's class is 404, not 403", async () => {
    const theirs = await createClass({ name: "Theirs", counselorId: rival.id });
    const res = await patch(`/counselor/classes/${theirs.id}`, {
      ...asCounselor(),
      json: { name: `Stolen ${MARK}` },
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Class not found" });

    const gone = await patch("/counselor/classes/99999999", {
      ...asCounselor(),
      json: { name: `Ghost ${MARK}` },
    });
    expect(gone.status).toBe(404);
  });

  test("a non-numeric id is a 422", async () => {
    const res = await patch("/counselor/classes/abc", { ...asCounselor(), json: {} });
    expect(res.status).toBe(422);
  });
});

// ── DELETE /counselor/classes/{class_id} ──────────────────────────────────────

describe("DELETE /counselor/classes/{class_id}", () => {
  test("204, and the row plus its members survive", async () => {
    const cls = await createClass({ name: "Closing" });
    await addMember({ classId: cls.id, email: "member@test.com", plan: "PREMIUM" });

    const res = await del(`/counselor/classes/${cls.id}`, asCounselor());
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    const [row] = await db
      .select()
      .from(schema.counselor_classes)
      .where(eq(schema.counselor_classes.id, cls.id));
    expect(row!.is_active).toBe(false);
    expect(row!.join_code).toBe(cls.join_code);

    const members = await db
      .select()
      .from(schema.counselor_class_members)
      .where(eq(schema.counselor_class_members.class_id, cls.id));
    expect(members).toHaveLength(1);
  });

  test("gone from the list, but the roster still answers", async () => {
    const cls = await createClass({ name: "Closing" });
    await addMember({ classId: cls.id, email: "member@test.com", plan: "PREMIUM" });
    await del(`/counselor/classes/${cls.id}`, asCounselor());

    const list = await get("/counselor/classes", asCounselor());
    expect(await list.json()).toEqual([]);

    // Only the list route filters on is_active; every other route looks the class up by id
    // and counselor alone.
    const roster = await get(`/counselor/classes/${cls.id}/students`, asCounselor());
    expect(roster.status).toBe(200);
    expect(await roster.json()).toHaveLength(1);

    const again = await del(`/counselor/classes/${cls.id}`, asCounselor());
    expect(again.status).toBe(204);
  });

  test("another counselor's class is 404", async () => {
    const theirs = await createClass({ name: "Theirs", counselorId: rival.id });
    const res = await del(`/counselor/classes/${theirs.id}`, asCounselor());
    expect(res.status).toBe(404);

    // Its owner can still close it — the 404 above is about ownership, not about the class.
    const owner = await del(`/counselor/classes/${theirs.id}`, asRival());
    expect(owner.status).toBe(204);
  });
});

// ── GET /counselor/classes/{class_id}/students ────────────────────────────────

describe("GET /counselor/classes/{class_id}/students", () => {
  test("a member with no analytics reads as zeros, and an empty class as an empty list", async () => {
    const cls = await createClass({ name: "Roster" });
    const empty = await get(`/counselor/classes/${cls.id}/students`, asCounselor());
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual([]);

    const member = await addMember({
      classId: cls.id,
      email: "blank@test.com",
      full_name: null,
      plan: null,
      analytics: null,
      joined_at: "2026-03-01T09:00:00Z",
    });

    const res = await get(`/counselor/classes/${cls.id}/students`, asCounselor());
    expect(await res.json()).toEqual([
      {
        student_id: member.id,
        full_name: null,
        email: "blank@test.com",
        phone: null,
        avatar_url: null,
        subscription_active: false,
        subscription_expires_at: null,
        tests_taken: 0,
        latest_score: null,
        highest_score: null,
        average_score: null,
        study_time_minutes: 0,
        current_streak: 0,
        last_activity: null,
        productivity_score: 0,
        mock_tests_completed: 0,
        courses: [],
        joined_at: "2026-03-01T09:00:00Z",
      },
    ]);
  });

  test("mock_tests_completed counts mocks, not sittings", async () => {
    const cls = await createClass({ name: "Mocks" });
    const member = await addMember({ classId: cls.id, email: "mocker@test.com", plan: null });
    const mockA = await createTest({ title: `Counselor mock A ${MARK}`, in_mock_course: true });
    const mockB = await createTest({ title: `Counselor mock B ${MARK}`, in_mock_course: true });
    const practice = await createTest({ title: `Counselor practice ${MARK}` });
    const done = (testId: number, status: "COMPLETED" | "IN_PROGRESS" = "COMPLETED") => ({
      user_id: member.id,
      test_id: testId,
      status,
      started_at: stamp(),
      completed_at: status === "COMPLETED" ? stamp() : null,
      current_question_number: 1,
    });
    await db.insert(schema.test_attempts).values([
      done(mockA.id),
      done(mockA.id), // a retake of A: still one mock
      done(mockB.id, "IN_PROGRESS"), // unfinished
      done(practice.id), // not a mock
    ]);

    const [row] = await (await get(`/counselor/classes/${cls.id}/students`, asCounselor())).json();
    expect(row.mock_tests_completed).toBe(1);
  });

  test("sorted by productivity, ties keeping the newest-joined-first order", async () => {
    const cls = await createClass({ name: "Ranked" });
    // Every channel maxed: 35 + 25 + 25 + 15 = 100.
    await addMember({
      classId: cls.id,
      email: "top@test.com",
      plan: "PREMIUM",
      joined_at: "2026-01-01T00:00:00Z",
      analytics: {
        latest_score: 1600,
        total_tests_taken: 20,
        total_study_time_minutes: 1200,
        current_streak_days: 60,
      },
    });
    // Two students with no analytics at all — both score 0, so only the SQL order separates
    // them, and that is joined_at descending.
    const older = await addMember({
      classId: cls.id,
      email: "older@test.com",
      plan: null,
      joined_at: "2026-01-02T00:00:00Z",
    });
    const newer = await addMember({
      classId: cls.id,
      email: "newer@test.com",
      plan: null,
      joined_at: "2026-01-03T00:00:00Z",
    });

    const res = await get(`/counselor/classes/${cls.id}/students`, asCounselor());
    const body = await res.json();
    expect(body.map((s: { email: string }) => s.email)).toEqual([
      "top@test.com",
      "newer@test.com",
      "older@test.com",
    ]);
    expect(body[0].productivity_score).toBe(100);
    expect(body[1].student_id).toBe(newer.id);
    expect(body[2].student_id).toBe(older.id);
  });

  test("`latest_score or 400` treats a stored zero as no score at all", async () => {
    const cls = await createClass({ name: "Zeroed" });
    await addMember({
      classId: cls.id,
      email: "zero@test.com",
      plan: null,
      analytics: { latest_score: 0 },
    });
    await addMember({
      classId: cls.id,
      email: "floor@test.com",
      plan: null,
      analytics: { latest_score: 400 },
    });
    // Below the floor the blend would go negative, and max(0.0, …) catches it.
    await addMember({
      classId: cls.id,
      email: "under@test.com",
      plan: null,
      analytics: { latest_score: 300 },
    });

    const res = await get(`/counselor/classes/${cls.id}/students`, asCounselor());
    const body = await res.json();
    for (const row of body) expect(row.productivity_score).toBe(0);
    expect(body.find((s: { email: string }) => s.email === "zero@test.com").latest_score).toBe(0);
  });

  test("subscription_active follows _sub_active, not the count on the list route", async () => {
    const cls = await createClass({ name: "Subs" });
    await addMember({
      classId: cls.id,
      email: "live@test.com",
      plan: "PREMIUM",
      expires_at: inDays(10),
    });
    await addMember({ classId: cls.id, email: "open@test.com", plan: "PREMIUM", expires_at: null });
    await addMember({ classId: cls.id, email: "free@test.com", plan: "FREE" });
    await addMember({
      classId: cls.id,
      email: "lapsed@test.com",
      plan: "PREMIUM",
      expires_at: inDays(-2),
    });

    const res = await get(`/counselor/classes/${cls.id}/students`, asCounselor());
    const byEmail = new Map(
      (await res.json()).map((s: { email: string }) => [s.email, s] as const),
    );
    expect((byEmail.get("live@test.com") as any).subscription_active).toBe(true);
    expect((byEmail.get("open@test.com") as any).subscription_active).toBe(true);
    expect((byEmail.get("open@test.com") as any).subscription_expires_at).toBeNull();
    expect((byEmail.get("free@test.com") as any).subscription_active).toBe(false);
    expect((byEmail.get("lapsed@test.com") as any).subscription_active).toBe(false);
    // The row is reported whether or not it counts as active.
    expect((byEmail.get("lapsed@test.com") as any).subscription_expires_at).toMatch(/Z$/);
  });

  test("another counselor's class is 404", async () => {
    const theirs = await createClass({ name: "Theirs", counselorId: rival.id });
    const res = await get(`/counselor/classes/${theirs.id}/students`, asCounselor());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Class not found" });
  });
});

// ── GET /counselor/classes/{class_id}/leaderboard ─────────────────────────────

describe("GET /counselor/classes/{class_id}/leaderboard", () => {
  async function seedLeaderboard() {
    const cls = await createClass({ name: "Board" });
    // Deliberately crossed: the best tester is not the best scorer, and the longest streak
    // belongs to neither — so each sort_by produces a different order.
    await addMember({
      classId: cls.id,
      email: "scorer@test.com",
      full_name: "Scorer",
      plan: "PREMIUM",
      analytics: {
        latest_score: 1500,
        average_score: 1420.5,
        total_tests_taken: 1,
        total_study_time_minutes: 30,
        current_streak_days: 1,
      },
    });
    await addMember({
      classId: cls.id,
      email: "grinder@test.com",
      full_name: "Grinder",
      plan: null,
      analytics: {
        latest_score: 900,
        total_tests_taken: 40,
        total_study_time_minutes: 1200,
        current_streak_days: 2,
      },
    });
    await addMember({
      classId: cls.id,
      email: "streaker@test.com",
      full_name: "Streaker",
      plan: "FREE",
      analytics: {
        latest_score: 800,
        total_tests_taken: 2,
        total_study_time_minutes: 60,
        current_streak_days: 90,
      },
    });
    return cls;
  }

  const names = (body: { full_name: string }[]) => body.map((e) => e.full_name);

  test("the default sort is productivity, and rank is the row number", async () => {
    const cls = await seedLeaderboard();
    const res = await get(`/counselor/classes/${cls.id}/leaderboard`, asCounselor());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((e: { rank: number }) => e.rank)).toEqual([1, 2, 3]);
    expect(names(body)).toEqual(["Grinder", "Scorer", "Streaker"]);
    expect(body[0]).toEqual({
      rank: 1,
      student_id: body[0].student_id,
      full_name: "Grinder",
      avatar_url: null,
      tests_taken: 40,
      latest_score: 900,
      average_score: null,
      current_streak: 2,
      study_time_minutes: 1200,
      productivity_score: 66, // 14.583 + 25 + 25 + 1.0 = 65.583, rounded
      subscription_active: false,
    });
  });

  test("sort_by=score, tests and streak each reorder the same three rows", async () => {
    const cls = await seedLeaderboard();

    const byScore = await get(`/counselor/classes/${cls.id}/leaderboard?sort_by=score`, asCounselor());
    expect(names(await byScore.json())).toEqual(["Scorer", "Grinder", "Streaker"]);

    const byTests = await get(`/counselor/classes/${cls.id}/leaderboard?sort_by=tests`, asCounselor());
    expect(names(await byTests.json())).toEqual(["Grinder", "Streaker", "Scorer"]);

    const byStreak = await get(
      `/counselor/classes/${cls.id}/leaderboard?sort_by=streak`,
      asCounselor(),
    );
    expect(names(await byStreak.json())).toEqual(["Streaker", "Grinder", "Scorer"]);

    const explicit = await get(
      `/counselor/classes/${cls.id}/leaderboard?sort_by=productivity`,
      asCounselor(),
    );
    expect(names(await explicit.json())).toEqual(["Grinder", "Scorer", "Streaker"]);
  });

  test("an unknown sort_by is a 422, and rank restarts at 1 each time", async () => {
    const cls = await seedLeaderboard();
    const res = await get(`/counselor/classes/${cls.id}/leaderboard?sort_by=alphabet`, asCounselor());
    expect(res.status).toBe(422);

    const empty = await createClass({ name: "Nobody" });
    const none = await get(`/counselor/classes/${empty.id}/leaderboard`, asCounselor());
    expect(none.status).toBe(200);
    expect(await none.json()).toEqual([]);
  });

  test("a student without analytics still appears, with nulls and zeros", async () => {
    const cls = await createClass({ name: "Board" });
    const member = await addMember({
      classId: cls.id,
      email: "blank@test.com",
      full_name: "Blank",
      plan: null,
    });
    const res = await get(`/counselor/classes/${cls.id}/leaderboard`, asCounselor());
    expect(await res.json()).toEqual([
      {
        rank: 1,
        student_id: member.id,
        full_name: "Blank",
        avatar_url: null,
        tests_taken: 0,
        latest_score: null,
        average_score: null,
        current_streak: 0,
        study_time_minutes: 0,
        productivity_score: 0,
        subscription_active: false,
      },
    ]);
  });

  test("another counselor's class is 404, and an anonymous caller is 401", async () => {
    const theirs = await createClass({ name: "Theirs", counselorId: rival.id });
    const res = await get(`/counselor/classes/${theirs.id}/leaderboard`, asCounselor());
    expect(res.status).toBe(404);

    const anon = await get(`/counselor/classes/${theirs.id}/leaderboard`);
    expect(anon.status).toBe(401);
  });
});
// ── The teacher feature, shared ───────────────────────────────────────────────

/**
 * Head counselors were given the teacher feature itself rather than a second copy of it, so
 * `staffUser` replaced `teacherOrAdmin` on every route that already scopes itself to the
 * caller's own rows. These tests are the fence around that: a head counselor reaches the
 * group routes and their own students' dashboards, and nobody else's.
 */
describe("a head counselor uses the teacher routes", () => {
  test("lists and creates teacher groups, and sees only their own", async () => {
    const empty = await get("/teacher/groups", asCounselor());
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual([]);

    const created = await post("/teacher/groups", {
      ...asCounselor(),
      json: { name: `Counselor group ${MARK}` },
    });
    expect(created.status).toBe(201);
    const group = await created.json();
    expect(group.teacher_name).toBe("Test Counselor");

    const mine = await get("/teacher/groups", asCounselor());
    expect((await mine.json()).map((g: { id: number }) => g.id)).toEqual([group.id]);

    // `getGroupOr403` asks "is this row mine?", not "are you a teacher?", so the other head
    // counselor is refused exactly as another teacher would be.
    const theirs = await get(`/teacher/groups/${group.id}`, asRival());
    expect(theirs.status).toBe(403);

    const asStudentRes = await get("/teacher/groups", asStudent());
    expect(asStudentRes.status).toBe(403);

    await db.delete(schema.teacher_groups).where(eq(schema.teacher_groups.id, group.id));
  });

  test("opens a class member's dashboard, but not an outsider's", async () => {
    const cls = await createClass({ name: "Watched" });
    const member = await addMember({ classId: cls.id, email: "member@test.com", plan: "PREMIUM" });

    const ok = await get(`/analytics/students/${member.id}`, asCounselor());
    expect(ok.status).toBe(200);

    // Same student, a head counselor who does not have them in a class: the group check finds
    // nothing, the class check finds nothing, and the route refuses.
    const denied = await get(`/analytics/students/${member.id}`, asRival());
    expect(denied.status).toBe(403);
    expect(await denied.json()).toEqual({ detail: "Student is not in your group" });

    // An admin skips both checks.
    const admin = await get(`/analytics/students/${member.id}`, asAdmin());
    expect(admin.status).toBe(200);
  });
});
