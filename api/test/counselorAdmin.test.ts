/**
 * `/admin/counselors/*` — the admin's window onto the head counselors.
 *
 * Nothing here is a port: the Python back office had no such page, so these routes are new and
 * this suite is the only specification of them. What it pins down is the promise the feature
 * rests on — that an admin reads exactly what the counselor reads. Two of the tests below do
 * not assert literals at all; they call the counselor's own route and the admin's route and
 * assert the two bodies are equal, so the day `stats.ts` changes shape, either both move or the
 * suite fails.
 *
 * The other half is the fence: the routes are `adminUser`, and `ownedClass(classId, counselorId)`
 * means a class can only be read under the counselor who owns it — a rival's class id in the
 * URL is "Class not found", not somebody else's roster.
 *
 * Fixture classes carry a `[bun-test]` marker in their name so cleanup can find them again.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { like } from "drizzle-orm";
import type { AdminCounselorOut } from "@sat/contracts";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
  createUser,
  get,
  testAdmin,
  testStudent,
  testTeacher,
  tokenFor,
  type DbUser,
} from "./helpers";

const MARK = "[bun-test]";

let counselor: DbUser;
let counselorToken: string;
let rival: DbUser;
let rivalToken: string;
let admin: DbUser;
let adminToken: string;
let teacher: DbUser;
let teacherToken: string;
let student: DbUser;
let studentToken: string;

const asCounselor = () => ({ headers: authHeaders(counselorToken) });
const asRival = () => ({ headers: authHeaders(rivalToken) });
const asAdmin = () => ({ headers: authHeaders(adminToken) });
const asTeacher = () => ({ headers: authHeaders(teacherToken) });
const asStudent = () => ({ headers: authHeaders(studentToken) });

async function cleanupClasses() {
  await db.delete(schema.counselor_classes).where(like(schema.counselor_classes.name, `%${MARK}`));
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
  teacher = await testTeacher();
  teacherToken = await tokenFor(teacher);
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
const nextCode = () => `AD${String(++codeCounter).padStart(6, "0")}`;

async function createClass(o: { counselorId?: number; name?: string; is_active?: boolean }) {
  const now = stamp();
  const [cls] = await db
    .insert(schema.counselor_classes)
    .values({
      counselor_id: o.counselorId ?? counselor.id,
      name: `${o.name ?? "Class"} ${MARK}`,
      description: null,
      join_code: nextCode(),
      is_active: o.is_active ?? true,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return cls!;
}

async function addMember(o: {
  classId: number;
  email: string;
  plan?: "FREE" | "BASIC" | "PREMIUM" | null;
  expires_at?: string | null;
  analytics?: { total_tests_taken?: number; latest_score?: number | null } | null;
}): Promise<DbUser> {
  const now = stamp();
  const user = await createUser({ email: o.email, full_name: "Member", subscription: false });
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
    await db.insert(schema.student_analytics).values({
      user_id: user.id,
      total_tests_taken: o.analytics.total_tests_taken ?? 0,
      total_questions_answered: 0,
      total_study_time_minutes: 0,
      latest_score: o.analytics.latest_score ?? null,
      highest_score: null,
      average_score: null,
      current_streak_days: 0,
      longest_streak_days: 0,
      last_activity_date: null,
      last_calculated_at: now,
      created_at: now,
      updated_at: now,
    });
  }
  await db.insert(schema.counselor_class_members).values({
    class_id: o.classId,
    student_id: user.id,
    joined_at: now,
    created_at: now,
    updated_at: now,
  });
  return user;
}

/** The fixture counselors' own rows, picked out of whatever else the database holds. */
async function counselorRows() {
  const res = await get("/admin/counselors", asAdmin());
  expect(res.status).toBe(200);
  const body = (await res.json()) as AdminCounselorOut[];
  return {
    body,
    mine: body.find((r) => r.id === counselor.id),
    theirs: body.find((r) => r.id === rival.id),
  };
}

// ── GET /admin/counselors ─────────────────────────────────────────────────────

describe("GET /admin/counselors", () => {
  test("401 anonymous, 403 for everybody who is not an admin", async () => {
    const anon = await get("/admin/counselors");
    expect(anon.status).toBe(401);
    expect(await anon.json()).toEqual({ detail: "Not authenticated" });

    // A head counselor is refused their own section: it reports on them, not to them.
    for (const who of [asCounselor(), asTeacher(), asStudent()]) {
      const res = await get("/admin/counselors", who);
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ detail: "Insufficient permissions" });
    }
  });

  test("head counselors only, with their class and student totals", async () => {
    const live = await createClass({ name: "Live" });
    await createClass({ name: "Archived", is_active: false });
    await addMember({ classId: live.id, email: "paid@test.com", plan: "PREMIUM" });
    await addMember({ classId: live.id, email: "free@test.com", plan: "FREE" });
    await addMember({ classId: live.id, email: "none@test.com", plan: null });

    const { body, mine, theirs } = await counselorRows();

    expect(mine).toEqual({
      id: counselor.id,
      full_name: "Test Counselor",
      email: "counselor@test.com",
      phone: null,
      is_active: true,
      created_at: expect.any(String),
      // The archived class counts towards the total and not towards the live one.
      class_count: 2,
      active_class_count: 1,
      student_count: 3,
      // Free and subscription-less members are not "active"; the paid one is.
      active_student_count: 1,
    });

    // A counselor with no classes is absent from every grouped query and reads as zeros.
    expect(theirs).toEqual({
      id: rival.id,
      full_name: "Rival Counselor",
      email: "rival-counselor@test.com",
      phone: null,
      is_active: true,
      created_at: expect.any(String),
      class_count: 0,
      active_class_count: 0,
      student_count: 0,
      active_student_count: 0,
    });

    // The teacher, the admin and the student are not head counselors and are not in the list.
    const ids = body.map((r) => r.id);
    expect(ids).not.toContain(teacher.id);
    expect(ids).not.toContain(admin.id);
    expect(ids).not.toContain(student.id);
  });

  test("members of an archived class are nobody's students", async () => {
    const gone = await createClass({ name: "Gone", is_active: false });
    await addMember({ classId: gone.id, email: "ghost@test.com", plan: "PREMIUM" });

    const { mine } = await counselorRows();
    expect(mine).toMatchObject({
      class_count: 1,
      active_class_count: 0,
      student_count: 0,
      active_student_count: 0,
    });
  });

  test("a student in two of one counselor's classes is one student", async () => {
    const morning = await createClass({ name: "Morning" });
    const evening = await createClass({ name: "Evening" });
    const twice = await addMember({ classId: morning.id, email: "both@test.com", plan: "PREMIUM" });
    await db.insert(schema.counselor_class_members).values({
      class_id: evening.id,
      student_id: twice.id,
      joined_at: stamp(),
      created_at: stamp(),
      updated_at: stamp(),
    });

    // Two membership rows, two live classes, one person. `active_member_count` on each class
    // will say 1 and 1; this column is not their sum.
    const { mine } = await counselorRows();
    expect(mine).toMatchObject({
      class_count: 2,
      active_class_count: 2,
      student_count: 1,
      active_student_count: 1,
    });
  });
});

// ── GET /admin/counselors/:id/classes ─────────────────────────────────────────

describe("GET /admin/counselors/:counselor_id/classes", () => {
  test("is the counselor's own list, byte for byte", async () => {
    const cls = await createClass({ name: "Shared" });
    await addMember({
      classId: cls.id,
      email: "member@test.com",
      plan: "PREMIUM",
      analytics: { total_tests_taken: 4, latest_score: 1200 },
    });
    await createClass({ name: "Theirs", counselorId: rival.id });

    const theirs = await get("/counselor/classes", asCounselor());
    const ours = await get(`/admin/counselors/${counselor.id}/classes`, asAdmin());
    expect(ours.status).toBe(200);
    // Not a shape check: the same builder answers both, so the bodies are identical.
    expect(await ours.json()).toEqual(await theirs.json());
  });

  test("include_inactive is the one thing the admin gets and the portal does not", async () => {
    const live = await createClass({ name: "Live" });
    const archived = await createClass({ name: "Archived", is_active: false });

    const hidden = await get(`/admin/counselors/${counselor.id}/classes`, asAdmin());
    expect((await hidden.json()).map((c: { id: number }) => c.id)).toEqual([live.id]);

    const shown = await get(
      `/admin/counselors/${counselor.id}/classes?include_inactive=true`,
      asAdmin(),
    );
    expect(shown.status).toBe(200);
    const ids = (await shown.json()).map((c: { id: number }) => c.id);
    expect(ids).toContain(live.id);
    expect(ids).toContain(archived.id);
  });

  test("404 for a user who is not a head counselor, and for one who is nobody", async () => {
    const notCounselor = await get(`/admin/counselors/${teacher.id}/classes`, asAdmin());
    expect(notCounselor.status).toBe(404);
    expect(await notCounselor.json()).toEqual({ detail: "Counselor not found" });

    const nobody = await get("/admin/counselors/99999999/classes", asAdmin());
    expect(nobody.status).toBe(404);
  });

  test("403 for a head counselor, including on their own id", async () => {
    const res = await get(`/admin/counselors/${counselor.id}/classes`, asCounselor());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Insufficient permissions" });
  });
});

// ── GET /admin/counselors/:id/classes/:class_id/students ──────────────────────

describe("GET /admin/counselors/:counselor_id/classes/:class_id/students", () => {
  test("is the counselor's own roster, byte for byte", async () => {
    const cls = await createClass({ name: "Roster" });
    await addMember({
      classId: cls.id,
      email: "one@test.com",
      plan: "PREMIUM",
      analytics: { total_tests_taken: 3, latest_score: 1340 },
    });
    await addMember({ classId: cls.id, email: "two@test.com", plan: null });

    const theirs = await get(`/counselor/classes/${cls.id}/students`, asCounselor());
    const ours = await get(
      `/admin/counselors/${counselor.id}/classes/${cls.id}/students`,
      asAdmin(),
    );
    expect(ours.status).toBe(200);
    expect(await ours.json()).toEqual(await theirs.json());
  });

  test("a class can only be read under the counselor who owns it", async () => {
    const theirClass = await createClass({ name: "Private", counselorId: rival.id });
    await addMember({ classId: theirClass.id, email: "hidden@test.com", plan: "PREMIUM" });

    // The class exists and the counselor exists — they just do not belong together, which is
    // the same "not found" a rival counselor gets from their own portal.
    const crossed = await get(
      `/admin/counselors/${counselor.id}/classes/${theirClass.id}/students`,
      asAdmin(),
    );
    expect(crossed.status).toBe(404);
    expect(await crossed.json()).toEqual({ detail: "Class not found" });

    // Under its real owner it reads fine.
    const right = await get(
      `/admin/counselors/${rival.id}/classes/${theirClass.id}/students`,
      asAdmin(),
    );
    expect(right.status).toBe(200);
    expect((await right.json()).length).toBe(1);
  });

  test("an archived class still answers, exactly as the counselor's route does", async () => {
    const cls = await createClass({ name: "Soft deleted", is_active: false });
    await addMember({ classId: cls.id, email: "still@test.com", plan: "PREMIUM" });

    const res = await get(
      `/admin/counselors/${counselor.id}/classes/${cls.id}/students`,
      asAdmin(),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).length).toBe(1);
  });

  test("403 for a head counselor and a rival, 401 anonymous", async () => {
    const cls = await createClass({ name: "Guarded" });

    const own = await get(
      `/admin/counselors/${counselor.id}/classes/${cls.id}/students`,
      asCounselor(),
    );
    expect(own.status).toBe(403);

    const other = await get(
      `/admin/counselors/${counselor.id}/classes/${cls.id}/students`,
      asRival(),
    );
    expect(other.status).toBe(403);

    const anon = await get(`/admin/counselors/${counselor.id}/classes/${cls.id}/students`);
    expect(anon.status).toBe(401);
  });
});
