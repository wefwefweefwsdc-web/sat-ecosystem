/**
 * Port of backend/tests/test_analytics.py, plus the coverage that file never had.
 *
 * Four of the eighteen Python tests fail against the FastAPI they are supposed to describe —
 * they were written for an older shape of the API and never updated:
 *
 *   - test_get_domain_performance expects an object with "domains"/"skills"/"weak_domains";
 *     the route returns a bare list.
 *   - test_get_global_leaderboard and test_leaderboard_different_periods expect scope_type
 *     and period_type echoed back; the route takes sort_by and echoes that.
 *   - test_teacher_can_view_student_analytics expects 200 for any teacher; a teacher who does
 *     not have the student in one of their groups gets 403.
 *
 * Running FastAPI is the oracle, not the stale assertion, so those four are ported to what
 * the endpoint actually does today, each marked with a note. The other fourteen are ported
 * as written. Everything after them pins behaviour the Python suite never touched: the
 * leaderboard ordering, the notification read paths, study-plan completion and deletion, and
 * the whole admin reporting surface including both export formats.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { and, eq, inArray, like } from "drizzle-orm";
import { db, schema, sql } from "../src/db/client";
import { lastTwelveMonths, subscriptionStats } from "../src/modules/analytics/subscriptionStats";
import { ADMIN_PANEL_SOURCE } from "../src/modules/manualSales/load";
import {
  authHeaders,
  cleanup,
  cleanupSat,
  createFullSat,
  createUser,
  del,
  get,
  post,
  testAdmin,
  testStudent,
  testTeacher,
  tokenFor,
  type DbUser,
  type SatFixture,
} from "./helpers";

const nowIso = () => new Date().toISOString();
const at = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();
const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

let student: DbUser;
let studentToken: string;
let teacher: DbUser;
let teacherToken: string;
let admin: DbUser;
let adminToken: string;

beforeEach(async () => {
  await cleanup();
  await cleanupSat();
  student = await testStudent();
  studentToken = await tokenFor(student);
  teacher = await testTeacher();
  teacherToken = await tokenFor(teacher);
  admin = await testAdmin();
  adminToken = await tokenFor(admin);
});

afterAll(async () => {
  await cleanup();
  await cleanupSat();
});

const asStudent = () => ({ headers: authHeaders(studentToken) });
const asTeacher = () => ({ headers: authHeaders(teacherToken) });
const asAdmin = () => ({ headers: authHeaders(adminToken) });

/** A completed attempt against the fixture SAT, scored however the caller wants it. */
async function completedAttempt(
  sat: SatFixture,
  user: DbUser,
  overrides: Partial<typeof schema.test_attempts.$inferInsert> = {},
): Promise<typeof schema.test_attempts.$inferSelect> {
  const [attempt] = await db
    .insert(schema.test_attempts)
    .values({
      user_id: user.id,
      test_id: sat.test.id,
      status: "COMPLETED",
      started_at: at(-2 * HOUR),
      completed_at: at(-30 * MINUTE),
      current_question_number: 1,
      total_score: 1200,
      reading_writing_scaled_score: 600,
      math_scaled_score: 600,
      ...overrides,
    })
    .returning();
  return attempt!;
}

async function makeNotification(
  user: DbUser,
  overrides: Partial<typeof schema.notifications.$inferInsert> = {},
): Promise<typeof schema.notifications.$inferSelect> {
  const [row] = await db
    .insert(schema.notifications)
    .values({
      user_id: user.id,
      title: "Test Notification",
      message: "This is a test",
      notification_type: "system",
      is_read: false,
      ...overrides,
    })
    .returning();
  return row!;
}

async function makePlan(
  user: DbUser,
  overrides: Partial<typeof schema.study_plans.$inferInsert> = {},
): Promise<typeof schema.study_plans.$inferSelect> {
  const [plan] = await db
    .insert(schema.study_plans)
    .values({
      user_id: user.id,
      title: "SAT Prep Plan",
      description: "8-week SAT preparation",
      target_score: 1400,
      is_active: true,
      is_ai_generated: false,
      total_tasks: 0,
      completed_tasks: 0,
      ...overrides,
    })
    .returning();
  return plan!;
}

// =================================================================================================
// Public stats
// =================================================================================================

describe("public stats", () => {
  test("needs no token and counts every user", async () => {
    const before = await (await get("/analytics/public/stats")).json();
    expect(before).toHaveProperty("total_users");
    expect(before).toHaveProperty("tests_completed");
    expect(before).toHaveProperty("avg_score");

    await createUser({ email: "extra@test.com" });
    const after = await (await get("/analytics/public/stats")).json();
    expect(after.total_users).toBe(before.total_users + 1);
  });

  test("a completed attempt moves tests_completed and avg_score", async () => {
    const sat = await createFullSat(2, 2);
    const before = await (await get("/analytics/public/stats")).json();

    await completedAttempt(sat, student, { total_score: 1230 });

    const res = await get("/analytics/public/stats");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.tests_completed).toBe(before.tests_completed + 1);
    expect(typeof data.avg_score).toBe("number");
  });
});

// =================================================================================================
// TestStudentAnalytics
// =================================================================================================

describe("student analytics", () => {
  /** test_get_my_analytics */
  test("GET /me returns the dashboard shape", async () => {
    const res = await get("/analytics/me", asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty("analytics");
    expect(data).toHaveProperty("score_history");
    expect(data).toHaveProperty("weekly_summary");
    // A student who has never been recalculated has no cached row yet.
    expect(data.analytics).toBeNull();
    expect(data.score_history).toEqual([]);
    expect(data.weekly_summary).toEqual({
      study_time_minutes: 0,
      sessions_count: 0,
      questions_answered: 0,
      questions_correct: 0,
    });
    // The flat fields mobile reads.
    expect(data.tests_completed).toBe(0);
    expect(data.average_score).toBeNull();
    expect(data.best_score).toBeNull();
    expect(data.accuracy_rate).toBeNull();
    expect(data.study_streak).toBe(0);
    expect(data.drill_sessions).toBe(0);
  });

  test("GET /me counts completed attempts straight off the table, not the cache", async () => {
    const sat = await createFullSat(2, 2);
    await completedAttempt(sat, student, { total_score: 1000 });
    await completedAttempt(sat, student, { total_score: 1400 });

    const data = await (await get("/analytics/me", asStudent())).json();
    // The same test sat twice is one test; the scores still use both sittings.
    expect(data.tests_completed).toBe(1);
    expect(data.best_score).toBe(1400);
    expect(data.average_score).toBe(1200);
    // Still no cached row — the counts above never needed one.
    expect(data.analytics).toBeNull();
  });

  /**
   * test_get_domain_performance, corrected: the route returns a bare list, so the Python's
   * `assert "domains" in data` is a membership test against a list and fails today.
   */
  test("GET /me/domain-performance returns a list sorted by domain", async () => {
    const sat = await createFullSat(4, 2);
    const attempt = await completedAttempt(sat, student);
    const rw = await sat.questionsOf(sat.first.id);
    const mathModule = sat.modules.find((m) => m.section === "MATH" && m.module === "MODULE_1")!;
    const math = await sat.questionsOf(mathModule.id);

    await db.insert(schema.attempt_answers).values([
      { attempt_id: attempt.id, question_id: rw[0]!.id, answer: "B", is_correct: true, is_flagged: false },
      { attempt_id: attempt.id, question_id: rw[1]!.id, answer: "A", is_correct: false, is_flagged: false },
      { attempt_id: attempt.id, question_id: rw[2]!.id, answer: "B", is_correct: true, is_flagged: false },
      // Left blank: counted by nothing, because the student never answered it.
      { attempt_id: attempt.id, question_id: rw[3]!.id, answer: null, is_correct: null, is_flagged: false },
      { attempt_id: attempt.id, question_id: math[0]!.id, answer: "B", is_correct: true, is_flagged: false },
    ]);

    const res = await get("/analytics/me/domain-performance", asStudent());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data).toEqual([
      { domain: "algebra", total: 1, correct: 1, percentage: 100.0 },
      { domain: "information_and_ideas", total: 3, correct: 2, percentage: 66.7 },
    ]);
  });

  test("GET /me/domain-performance is empty before anything is answered", async () => {
    const res = await get("/analytics/me/domain-performance", asStudent());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  /** test_refresh_analytics */
  test("POST /me/refresh creates the cached row", async () => {
    const res = await post("/analytics/me/refresh", asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.message).toBe("Analytics refreshed");
    expect(data).toHaveProperty("last_calculated_at");
    // A bare dict goes through jsonable_encoder, not Pydantic — Python's own isoformat().
    expect(data.last_calculated_at).toMatch(/\+00:00$/);

    const me = await (await get("/analytics/me", asStudent())).json();
    expect(me.analytics).not.toBeNull();
    expect(me.analytics.user_id).toBe(student.id);
    expect(me.analytics.total_tests_taken).toBe(0);
  });

  test("a second refresh with nothing to recompute leaves the row untouched", async () => {
    const first = await (await post("/analytics/me/refresh", asStudent())).json();
    const second = await (await post("/analytics/me/refresh", asStudent())).json();
    // Python's no-attempts branch writes nothing when there are no drill domains either, so
    // last_calculated_at does not move.
    expect(second.last_calculated_at).toBe(first.last_calculated_at);
  });

  test("refresh fills in the aggregates once a full test is done", async () => {
    const sat = await createFullSat(2, 2);
    // The recalculation reads the attempts ordered by completed_at, so "first" and "latest"
    // only mean anything if the two fixtures land at different times.
    await completedAttempt(sat, student, { total_score: 1100, completed_at: at(-3 * HOUR) });
    await completedAttempt(sat, student, { total_score: 1300, completed_at: at(-1 * HOUR) });

    await post("/analytics/me/refresh", asStudent());
    const me = await (await get("/analytics/me", asStudent())).json();

    // One test sat twice: one test taken, and both sittings in the scores.
    expect(me.analytics.total_tests_taken).toBe(1);
    expect(me.analytics.first_score).toBe(1100);
    expect(me.analytics.latest_score).toBe(1300);
    expect(me.analytics.highest_score).toBe(1300);
    expect(me.analytics.average_score).toBe(1200);
    expect(me.analytics.score_improvement).toBe(200);
  });

  test("the dashboard needs a token", async () => {
    expect((await get("/analytics/me")).status).toBe(401);
    expect((await get("/analytics/me/score-history")).status).toBe(401);
    expect((await post("/analytics/me/refresh")).status).toBe(401);
  });
});

// =================================================================================================
// TestScoreHistory
// =================================================================================================

describe("score history", () => {
  async function threeScores(): Promise<void> {
    const sat = await createFullSat(2, 2);
    const attempt = await completedAttempt(sat, student);
    await db.insert(schema.score_history).values([
      { user_id: student.id, test_attempt_id: attempt.id, total_score: 1000, reading_writing_score: 500, math_score: 500, recorded_at: at(-3 * DAY) },
      { user_id: student.id, test_attempt_id: attempt.id, total_score: 1200, reading_writing_score: 600, math_score: 600, recorded_at: at(-2 * DAY) },
      { user_id: student.id, test_attempt_id: attempt.id, total_score: 1400, reading_writing_score: 700, math_score: 700, recorded_at: at(-1 * DAY) },
    ]);
  }

  /** test_get_score_history */
  test("GET /me/score-history returns scores", async () => {
    const res = await get("/analytics/me/score-history", asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty("scores");
    expect(data.scores).toEqual([]);
  });

  test("newest first, with every field the chart reads", async () => {
    await threeScores();
    const data = await (await get("/analytics/me/score-history", asStudent())).json();

    expect(data.scores.map((s: { total_score: number }) => s.total_score)).toEqual([1400, 1200, 1000]);
    expect(data.scores[0]).toMatchObject({
      total_score: 1400,
      reading_writing_score: 700,
      math_score: 700,
    });
    expect(data.scores[0].recorded_at).toMatch(/\+00:00$/);
    expect(typeof data.scores[0].id).toBe("number");
    expect(typeof data.scores[0].test_attempt_id).toBe("number");
  });

  /** test_score_history_with_limit */
  test("limit caps the list", async () => {
    await threeScores();
    const res = await get("/analytics/me/score-history?limit=2", asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.scores).toHaveLength(2);
    expect(data.scores[0].total_score).toBe(1400);
  });

  test("limit outside 1..100 is a 422", async () => {
    for (const limit of ["0", "101", "abc"]) {
      const res = await get(`/analytics/me/score-history?limit=${limit}`, asStudent());
      expect(res.status).toBe(422);
      expect((await res.json()).detail[0].loc).toEqual(["query", "limit"]);
    }
  });

  test("one student never sees another's scores", async () => {
    await threeScores();
    const other = await createUser({ email: "other@test.com" });
    const data = await (await get("/analytics/me/score-history", { headers: authHeaders(await tokenFor(other)) })).json();
    expect(data.scores).toEqual([]);
  });
});

// =================================================================================================
// TestLeaderboard
// =================================================================================================

describe("leaderboard", () => {
  /**
   * test_get_global_leaderboard, corrected: the route takes `sort_by`, not `scope_type` /
   * `period_type`, and echoes only `sort_by`. The Python's extra params are simply ignored,
   * the way FastAPI ignores any query key its signature does not name.
   */
  test("GET /leaderboard echoes sort_by and ignores unknown params", async () => {
    const res = await get("/analytics/leaderboard?scope_type=global&period_type=weekly", asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty("leaderboard");
    expect(data).toHaveProperty("my_rank");
    expect(data.sort_by).toBe("score");
    expect(data).not.toHaveProperty("scope_type");
    expect(data).not.toHaveProperty("period_type");
  });

  /** test_leaderboard_different_periods, corrected to the three sorts the route accepts. */
  test("each accepted sort answers 200 and echoes itself", async () => {
    for (const sort of ["score", "points", "streak"]) {
      const res = await get(`/analytics/leaderboard?sort_by=${sort}`, asStudent());
      expect(res.status).toBe(200);
      expect((await res.json()).sort_by).toBe(sort);
    }
  });

  test("an unknown sort is a 422 naming the pattern", async () => {
    const res = await get("/analytics/leaderboard?sort_by=weekly", asStudent());
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("string_pattern_mismatch");
    expect(issue.loc).toEqual(["query", "sort_by"]);
    expect(issue.ctx).toEqual({ pattern: "^(score|points|streak)$" });
  });

  test("students appear with their cached numbers, teachers and admins never do", async () => {
    const rival = await createUser({ email: "rival@test.com", full_name: "Rival Student" });
    await db.insert(schema.student_analytics).values({
      user_id: rival.id,
      total_tests_taken: 4,
      total_questions_answered: 100,
      total_study_time_minutes: 0,
      average_score: 1450,
      current_streak_days: 9,
      longest_streak_days: 9,
      last_calculated_at: nowIso(),
    });

    const data = await (await get("/analytics/leaderboard", asStudent())).json();
    const ids = data.leaderboard.map((e: { user_id: number }) => e.user_id);

    expect(ids).toContain(student.id);
    expect(ids).toContain(rival.id);
    expect(ids).not.toContain(teacher.id);
    expect(ids).not.toContain(admin.id);

    // The rival has a cached row and a score; the requesting student has neither, and the
    // outer join gives them zeros rather than dropping them.
    const rivalEntry = data.leaderboard.find((e: { user_id: number }) => e.user_id === rival.id);
    expect(rivalEntry).toMatchObject({
      user_name: "Rival Student",
      average_score: 1450,
      tests_taken: 4,
      current_streak: 9,
      level: 1,
      total_points: 0,
    });
    const mine = data.leaderboard.find((e: { user_id: number }) => e.user_id === student.id);
    expect(mine).toMatchObject({ average_score: 0, tests_taken: 0, current_streak: 0 });

    // Rank is the 1-based position in the list, and my_rank points at my own row.
    expect(data.leaderboard.map((e: { rank: number }) => e.rank)).toEqual(
      data.leaderboard.map((_: unknown, i: number) => i + 1),
    );
    expect(data.my_rank).toBe(mine.rank);
    // Sorted by average_score desc, nulls last — so the scored rival outranks me.
    expect(rivalEntry.rank).toBeLessThan(mine.rank);
  });

  test("a nameless student is listed as Anonymous", async () => {
    const nameless = await createUser({ email: "nameless@test.com", full_name: undefined });
    const data = await (await get("/analytics/leaderboard", asStudent())).json();
    const entry = data.leaderboard.find((e: { user_id: number }) => e.user_id === nameless.id);
    expect(entry.user_name).toBe("Anonymous");
  });

  test("sort_by=points orders by the user's points", async () => {
    const rich = await createUser({ email: "rich@test.com", full_name: "Rich Student" });
    await db.update(schema.users).set({ total_points: 5000 }).where(eq(schema.users.id, rich.id));

    const data = await (await get("/analytics/leaderboard?sort_by=points&limit=100", asStudent())).json();
    const ids = data.leaderboard.map((e: { user_id: number }) => e.user_id);
    expect(ids.indexOf(rich.id)).toBeLessThan(ids.indexOf(student.id));
    expect(data.leaderboard[ids.indexOf(rich.id)].total_points).toBe(5000);
  });

  test("a teacher asking gets a list with no rank of their own", async () => {
    const data = await (await get("/analytics/leaderboard", asTeacher())).json();
    expect(data.my_rank).toBeNull();
  });
});

// =================================================================================================
// TestNotifications
// =================================================================================================

describe("notifications", () => {
  /** test_get_notifications */
  test("GET /notifications returns the list and the unread count", async () => {
    const res = await get("/analytics/notifications", asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty("notifications");
    expect(data).toHaveProperty("unread_count");
    expect(data.notifications).toEqual([]);
    expect(data.unread_count).toBe(0);
  });

  test("newest first, with the notification_type renamed to type", async () => {
    await makeNotification(student, { title: "Older", created_at: at(-2 * DAY) });
    await makeNotification(student, {
      title: "Newer",
      created_at: at(-1 * HOUR),
      notification_type: "achievement",
      action_url: "/results/7",
    });

    const data = await (await get("/analytics/notifications", asStudent())).json();
    expect(data.notifications.map((n: { title: string }) => n.title)).toEqual(["Newer", "Older"]);
    expect(data.notifications[0]).toMatchObject({
      title: "Newer",
      type: "achievement",
      action_url: "/results/7",
      is_read: false,
    });
    expect(data.notifications[0].created_at).toMatch(/\+00:00$/);
    expect(data.unread_count).toBe(2);
  });

  /** test_get_unread_notifications */
  test("unread_only filters the list but not the count", async () => {
    await makeNotification(student, { title: "Read one", is_read: true, read_at: nowIso() });
    await makeNotification(student, { title: "Unread one" });

    const res = await get("/analytics/notifications?unread_only=true", asStudent());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.notifications.map((n: { title: string }) => n.title)).toEqual(["Unread one"]);
    expect(data.unread_count).toBe(1);

    const all = await (await get("/analytics/notifications", asStudent())).json();
    expect(all.notifications).toHaveLength(2);
  });

  test("limit is bounded at 1..100", async () => {
    expect((await get("/analytics/notifications?limit=0", asStudent())).status).toBe(422);
    expect((await get("/analytics/notifications?limit=101", asStudent())).status).toBe(422);
    expect((await get("/analytics/notifications?limit=1", asStudent())).status).toBe(200);
  });

  test("unread_only only reads the boolean spellings Pydantic accepts", async () => {
    expect((await get("/analytics/notifications?unread_only=yes", asStudent())).status).toBe(200);
    const bad = await get("/analytics/notifications?unread_only=maybe", asStudent());
    expect(bad.status).toBe(422);
    expect((await bad.json()).detail[0].type).toBe("bool_parsing");
  });

  /** test_mark_notification_read */
  test("POST /notifications/{id}/read marks it", async () => {
    const notification = await makeNotification(student);

    const res = await post(`/analytics/notifications/${notification.id}/read`, asStudent());

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Marked as read" });

    const after = await db.query.notifications.findFirst({
      where: eq(schema.notifications.id, notification.id),
    });
    expect(after!.is_read).toBe(true);
    expect(after!.read_at).not.toBeNull();
  });

  test("marking an already-read notification still answers 200 and re-stamps read_at", async () => {
    const notification = await makeNotification(student, { is_read: true, read_at: at(-1 * DAY) });

    const res = await post(`/analytics/notifications/${notification.id}/read`, asStudent());
    expect(res.status).toBe(200);

    const after = await db.query.notifications.findFirst({
      where: eq(schema.notifications.id, notification.id),
    });
    expect(Date.parse(after!.read_at!)).toBeGreaterThan(Date.parse(notification.read_at!));
  });

  test("somebody else's notification is a 404, not a 403", async () => {
    const other = await createUser({ email: "other@test.com" });
    const notification = await makeNotification(other);

    const res = await post(`/analytics/notifications/${notification.id}/read`, asStudent());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Notification not found");
  });

  /** test_mark_all_notifications_read */
  test("POST /notifications/read-all counts what it marked", async () => {
    for (let i = 0; i < 3; i += 1) {
      await makeNotification(student, { title: `Notification ${i}`, message: `Message ${i}` });
    }

    const res = await post("/analytics/notifications/read-all", asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.message).toContain("3");
    expect(data.message).toBe("Marked 3 notifications as read");

    // Only the unread ones are counted, so a second call marks nothing.
    const again = await (await post("/analytics/notifications/read-all", asStudent())).json();
    expect(again.message).toBe("Marked 0 notifications as read");
    expect((await (await get("/analytics/notifications", asStudent())).json()).unread_count).toBe(0);
  });

  test("read-all leaves other people's notifications alone", async () => {
    const other = await createUser({ email: "other@test.com" });
    const theirs = await makeNotification(other);
    await makeNotification(student);

    await post("/analytics/notifications/read-all", asStudent());

    const after = await db.query.notifications.findFirst({ where: eq(schema.notifications.id, theirs.id) });
    expect(after!.is_read).toBe(false);
  });
});

// =================================================================================================
// TestStudyPlans
// =================================================================================================

describe("study plans", () => {
  /** test_get_study_plans */
  test("GET /study-plans returns the list", async () => {
    const res = await get("/analytics/study-plans", asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty("plans");
    expect(data.plans).toEqual([]);
  });

  test("newest first, with progress as a percentage", async () => {
    await makePlan(student, { title: "Older", created_at: at(-2 * DAY), total_tasks: 4, completed_tasks: 1 });
    await makePlan(student, { title: "Newer", created_at: at(-1 * HOUR), total_tasks: 0 });

    const data = await (await get("/analytics/study-plans", asStudent())).json();
    expect(data.plans.map((p: { title: string }) => p.title)).toEqual(["Newer", "Older"]);
    expect(data.plans[1].progress_percent).toBe(25);
    // No tasks means no division, not a crash.
    expect(data.plans[0].progress_percent).toBe(0);
  });

  /** test_get_study_plan_detail */
  test("GET /study-plans/{id} returns the plan and its tasks in order", async () => {
    const plan = await makePlan(student, { total_tasks: 3 });
    await db.insert(schema.study_plan_tasks).values(
      [2, 0, 1].map((order) => ({
        study_plan_id: plan.id,
        title: `Task ${order + 1}`,
        task_type: "practice",
        order_index: order,
        estimated_minutes: 30,
        is_completed: false,
        skills: { question_count: 12, topic: "Inferences" },
        domain: "information_and_ideas",
      })),
    );

    const res = await get(`/analytics/study-plans/${plan.id}`, asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.plan.title).toBe("SAT Prep Plan");
    expect(data.tasks).toHaveLength(3);
    expect(data.tasks.map((t: { title: string }) => t.title)).toEqual(["Task 1", "Task 2", "Task 3"]);
    // The detail view unpacks what the generator hid inside `skills`.
    expect(data.tasks[0]).toMatchObject({
      topic: "Inferences",
      question_count: 12,
      domain: "information_and_ideas",
      task_type: "practice",
      is_completed: false,
    });
    // Detail carries two keys the summary does not, and drops is_ai_generated.
    expect(data.plan).toHaveProperty("focus_skills");
    expect(data.plan).toHaveProperty("weekly_schedule");
    expect(data.plan).not.toHaveProperty("is_ai_generated");
  });

  test("another student's plan is a 404", async () => {
    const other = await createUser({ email: "other@test.com" });
    const plan = await makePlan(other);

    const res = await get(`/analytics/study-plans/${plan.id}`, asStudent());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Study plan not found");
  });

  /** test_complete_study_plan_task */
  test("completing a task counts once, however many times it is called", async () => {
    const plan = await makePlan(student, { title: "Test Plan", total_tasks: 1 });
    const [task] = await db
      .insert(schema.study_plan_tasks)
      .values({
        study_plan_id: plan.id,
        title: "Complete practice test",
        task_type: "test",
        order_index: 0,
        is_completed: false,
      })
      .returning();

    const res = await post(`/analytics/study-plans/${plan.id}/tasks/${task!.id}/complete`, asStudent());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.completed_tasks).toBe(1);
    expect(data.message).toBe("Task completed");

    // The counter only moves on the transition, so a repeat is a no-op.
    const again = await (await post(`/analytics/study-plans/${plan.id}/tasks/${task!.id}/complete`, asStudent())).json();
    expect(again.completed_tasks).toBe(1);

    const stored = await db.query.study_plan_tasks.findFirst({
      where: eq(schema.study_plan_tasks.id, task!.id),
    });
    expect(stored!.is_completed).toBe(true);
    expect(stored!.completed_at).not.toBeNull();
  });

  test("completing names the missing half — plan first, then task", async () => {
    const plan = await makePlan(student);
    const other = await createUser({ email: "other@test.com" });
    const theirPlan = await makePlan(other);

    const noPlan = await post(`/analytics/study-plans/${theirPlan.id}/tasks/1/complete`, asStudent());
    expect(noPlan.status).toBe(404);
    expect((await noPlan.json()).detail).toBe("Study plan not found");

    const noTask = await post(`/analytics/study-plans/${plan.id}/tasks/999999/complete`, asStudent());
    expect(noTask.status).toBe(404);
    expect((await noTask.json()).detail).toBe("Task not found");
  });

  test("DELETE removes the plan and its tasks", async () => {
    const plan = await makePlan(student, { total_tasks: 1 });
    await db.insert(schema.study_plan_tasks).values({
      study_plan_id: plan.id,
      title: "Task",
      task_type: "practice",
      order_index: 0,
      is_completed: false,
    });

    const res = await del(`/analytics/study-plans/${plan.id}`, asStudent());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ message: "Study plan deleted" });

    expect((await get(`/analytics/study-plans/${plan.id}`, asStudent())).status).toBe(404);
    const tasks = await db
      .select()
      .from(schema.study_plan_tasks)
      .where(eq(schema.study_plan_tasks.study_plan_id, plan.id));
    expect(tasks).toEqual([]);
  });

  test("generate refuses before it calls anything when there is no AI key", async () => {
    // test/preload.ts blanks AI_API_KEY (and its old name) so a test run can never reach a real model.
    const res = await post("/analytics/study-plans/generate", {
      ...asStudent(),
      json: { exam_date: "2026-12-05", target_score: 1400 },
    });
    expect(res.status).toBe(503);
    expect((await res.json()).detail).toBe("AI service not configured");
  });

  test("generate validates its body before anything else", async () => {
    const res = await post("/analytics/study-plans/generate", { ...asStudent(), json: {} });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["body", "exam_date"]);
  });
});

// =================================================================================================
// One student, seen by somebody else
// =================================================================================================

describe("students/{id}", () => {
  /** test_student_analytics_forbidden_for_students */
  test("a student cannot read another student's dashboard", async () => {
    const res = await get("/analytics/students/999", asStudent());
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Insufficient permissions");
  });

  /**
   * test_teacher_can_view_student_analytics, corrected: a teacher is only allowed to see a
   * student who is enrolled in one of their own groups.
   */
  test("a teacher with no group in common gets 403", async () => {
    const res = await get(`/analytics/students/${student.id}`, asTeacher());
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Student is not in your group");
  });

  test("a teacher who teaches the student sees the same dashboard", async () => {
    const [group] = await db
      .insert(schema.teacher_groups)
      .values({ teacher_id: teacher.id, name: "Morning group" })
      .returning();
    await db.insert(schema.group_enrollments).values({ group_id: group!.id, student_id: student.id });

    const res = await get(`/analytics/students/${student.id}`, asTeacher());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty("analytics");
    expect(data).toHaveProperty("score_history");
    expect(data).toHaveProperty("weekly_summary");
  });

  test("an admin needs no group", async () => {
    const res = await get(`/analytics/students/${student.id}`, asAdmin());
    expect(res.status).toBe(200);
  });
});

// =================================================================================================
// TestAdminAnalytics
// =================================================================================================

describe("admin analytics", () => {
  test("every admin route is closed to students and teachers", async () => {
    const paths = [
      "/analytics/platform",
      "/analytics/platform/score-distribution",
      "/analytics/admin/dashboard",
      "/analytics/admin/users",
      "/analytics/admin/tests",
      "/analytics/admin/trends",
      "/analytics/admin/subscription-stats",
      "/analytics/admin/score-analytics",
      "/analytics/admin/score-analytics/export",
    ];
    for (const path of paths) {
      expect((await get(path, asStudent())).status).toBe(403);
      expect((await get(path, asTeacher())).status).toBe(403);
    }
  });

  /** test_get_platform_analytics */
  test("GET /platform returns current totals and history", async () => {
    const res = await get("/analytics/platform", asAdmin());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty("current");
    expect(data).toHaveProperty("history");
    expect(data.current).toHaveProperty("total_users");
    expect(data.current).toHaveProperty("active_users");
    expect(data.current).toHaveProperty("tests_completed");
    expect(Array.isArray(data.history)).toBe(true);
  });

  test("history only carries the requested period type, oldest first", async () => {
    const rows = await db
      .insert(schema.platform_analytics)
      .values(
        (
          [
            ["daily", -2 * DAY, 11],
            ["daily", -1 * DAY, 22],
            ["weekly", -3 * DAY, 33],
          ] as const
        ).map(([period_type, offset, new_users]) => ({
          period_type,
          period_start: at(offset),
          period_end: at(offset + DAY),
          total_users: 0,
          new_users,
          active_users: 0,
          engaged_users: 0,
          tests_started: 0,
          tests_completed: 0,
          content_views: 0,
          content_completions: 0,
          total_study_minutes: 0,
          total_questions_answered: 0,
        })),
      )
      .returning();

    try {
      const daily = await (await get("/analytics/platform?period_type=daily&days=30", asAdmin())).json();
      expect(daily.history.map((h: { new_users: number }) => h.new_users)).toEqual([11, 22]);
      expect(daily.history[0].period_start).toMatch(/\+00:00$/);

      const weekly = await (await get("/analytics/platform?period_type=weekly", asAdmin())).json();
      expect(weekly.history.map((h: { new_users: number }) => h.new_users)).toEqual([33]);

      // `days` is the window, so a one-day window drops the older rows.
      const narrow = await (await get("/analytics/platform?days=1", asAdmin())).json();
      expect(narrow.history).toEqual([]);
    } finally {
      await db.delete(schema.platform_analytics).where(
        inArray(schema.platform_analytics.id, rows.map((r) => r.id)),
      );
    }
  });

  test("/platform validates its two query params", async () => {
    expect((await get("/analytics/platform?period_type=yearly", asAdmin())).status).toBe(422);
    expect((await get("/analytics/platform?days=0", asAdmin())).status).toBe(422);
    expect((await get("/analytics/platform?days=366", asAdmin())).status).toBe(422);
  });

  /** test_get_score_distribution */
  test("GET /platform/score-distribution returns distribution and stats", async () => {
    const res = await get("/analytics/platform/score-distribution", asAdmin());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data).toHaveProperty("distribution");
    expect(data).toHaveProperty("stats");
    // Both are empty objects, not zero-filled buckets, when nothing has been scored.
    expect(data.distribution).toEqual({});
    expect(data.stats).toEqual({});
  });

  test("scores fall into the six buckets and the stats describe them", async () => {
    const sat = await createFullSat(2, 2);
    for (const score of [550, 900, 1500]) {
      await completedAttempt(sat, student, { total_score: score });
    }

    const data = await (await get("/analytics/platform/score-distribution", asAdmin())).json();
    expect(data.distribution).toEqual({
      "400-600": 1,
      "600-800": 0,
      "800-1000": 1,
      "1000-1200": 0,
      "1200-1400": 0,
      "1400-1600": 1,
    });
    expect(data.stats).toEqual({
      count: 3,
      average: (550 + 900 + 1500) / 3,
      min: 550,
      max: 1500,
      median: 900,
    });
  });

  test("GET /admin/dashboard reports users, tests, attempts and scores", async () => {
    const sat = await createFullSat(2, 2);
    await completedAttempt(sat, student, { total_score: 1200 });
    await completedAttempt(sat, student, { status: "IN_PROGRESS", completed_at: null, total_score: null });

    const res = await get("/analytics/admin/dashboard", asAdmin());
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data.users.total).toBeGreaterThanOrEqual(3);
    expect(data.users.active).toBeGreaterThanOrEqual(3);
    expect(data.tests.total).toBeGreaterThanOrEqual(1);
    expect(data.tests.published).toBeGreaterThanOrEqual(1);
    expect(data.attempts.total).toBe(2);
    expect(data.attempts.completed).toBe(1);
    expect(data.attempts.this_week).toBe(2);
    expect(data.attempts.completion_rate).toBe(50.0);
    expect(data.scores.average).toBe(1200);

    expect(data.recent_activity[0]).toMatchObject({
      user_name: "Test Student",
      test_title: sat.test.title,
      score: 1200,
    });
    expect(data.top_performers[0]).toMatchObject({ user_id: student.id, best_score: 1200 });
  });

  test("GET /admin/users draws one bucket per day plus a running total", async () => {
    const res = await get("/analytics/admin/users?days=7", asAdmin());

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.daily_signups).toHaveLength(7);
    expect(data.cumulative_growth).toHaveLength(7);
    expect(Object.keys(data.role_distribution).sort()).toEqual(["admin", "student", "teacher"]);
    expect(data.role_distribution.student).toBeGreaterThanOrEqual(1);
    expect(data.role_distribution.teacher).toBeGreaterThanOrEqual(1);
    expect(data.role_distribution.admin).toBeGreaterThanOrEqual(1);

    // Dates run oldest to newest, one calendar day apart, ending today.
    const dates = data.daily_signups.map((d: { date: string }) => d.date);
    expect([...dates].sort()).toEqual(dates);
    expect(dates[6]).toBe(new Date().toISOString().slice(0, 10));

    // The three users made by beforeEach were created just now. Which bucket they land in is
    // a UTC-day question, so a run straddling midnight would split them — count the week.
    const signups = data.daily_signups.reduce((a: number, d: { count: number }) => a + d.count, 0);
    expect(signups).toBeGreaterThanOrEqual(3);
    // Cumulative never decreases.
    const totals = data.cumulative_growth.map((d: { total: number }) => d.total);
    expect([...totals].sort((a: number, b: number) => a - b)).toEqual(totals);
  });

  test("GET /admin/tests ranks by attempts, completion and accuracy", async () => {
    const sat = await createFullSat(2, 2);
    await completedAttempt(sat, student, { total_score: 1200 });
    await completedAttempt(sat, student, { status: "IN_PROGRESS", completed_at: null });

    const questions = await sat.questionsOf(sat.first.id);
    await db
      .update(schema.questions)
      .set({ times_answered: 10, times_correct: 2 })
      .where(eq(schema.questions.id, questions[0]!.id));

    const res = await get("/analytics/admin/tests", asAdmin());
    expect(res.status).toBe(200);
    const data = await res.json();

    const popular = data.popular_tests.find((t: { test_id: number }) => t.test_id === sat.test.id);
    expect(popular).toMatchObject({ title: sat.test.title, test_type: "full_test", attempt_count: 2 });

    const rate = data.completion_rates.find((t: { test_id: number }) => t.test_id === sat.test.id);
    expect(rate).toMatchObject({ total_attempts: 2, completed: 1, rate: 50.0 });

    const hard = data.difficult_questions.find((q: { question_id: number }) => q.question_id === questions[0]!.id);
    expect(hard).toMatchObject({
      times_answered: 10,
      accuracy: 20.0,
      domain: "information_and_ideas",
      module: "module_1",
      test_id: sat.test.id,
    });
  });

  test("GET /admin/trends draws one row per day and needs at least a week", async () => {
    const sat = await createFullSat(2, 2);
    await completedAttempt(sat, student, { total_score: 1300, completed_at: at(-1 * HOUR) });

    const res = await get("/analytics/admin/trends?days=7", asAdmin());
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data.period_days).toBe(7);
    expect(data.daily).toHaveLength(7);

    // Oldest to newest, ending on today's UTC date.
    const dates = data.daily.map((d: { date: string }) => d.date);
    expect([...dates].sort()).toEqual(dates);
    expect(dates[6]).toBe(new Date().toISOString().slice(0, 10));

    // The buckets are UTC days, and the fixture completed an hour ago, so just after midnight
    // it belongs to the previous row. Assert over the week rather than over one bucket.
    type TrendRow = {
      tests_completed: number;
      average_score: number | null;
      active_users: number;
      new_users: number;
    };
    const daily: TrendRow[] = data.daily;
    expect(daily.reduce((a, d) => a + d.tests_completed, 0)).toBe(1);
    expect(Math.max(...daily.map((d) => d.active_users))).toBe(1);
    expect(daily.reduce((a, d) => a + d.new_users, 0)).toBeGreaterThanOrEqual(3);

    // Exactly one day has a score on it; the days with nothing report null, not zero.
    const scored = daily.filter((d) => d.average_score !== null);
    expect(scored).toHaveLength(1);
    expect(scored[0]!.average_score).toBe(1300);

    expect((await get("/analytics/admin/trends?days=6", asAdmin())).status).toBe(422);
    expect((await get("/analytics/admin/trends?days=366", asAdmin())).status).toBe(422);
  });

  test("GET /admin/subscription-stats always reports twelve months", async () => {
    const res = await get("/analytics/admin/subscription-stats", asAdmin());
    expect(res.status).toBe(200);
    const data = await res.json();
    expectConsistent(data);

    expect(data.monthly_new_paid).toHaveLength(12);
    expect(data.monthly_revenue).toHaveLength(12);
    // The last month is Tashkent's (UTC+5, no DST), not the server's: from 19:00 UTC on a
    // month's last day it is already the next month there.
    expect(data.monthly_new_paid[11].month).toBe(new Date(Date.now() + 5 * HOUR).toISOString().slice(0, 7));
    expect(data.duration_buckets.map((b: { label: string }) => b.label)).toEqual([
      "1 oy",
      "2 oy",
      "3 oy",
      "4-6 oy",
      "7-12 oy",
      "12+ oy",
    ]);
    expect(typeof data.currently_paid).toBe("number");
    expect(typeof data.total_revenue_sum).toBe("number");
    expect(typeof data.avg_sub_days).toBe("number");
    expect(data.plan_distribution["free"]).toBeUndefined();
  });
});

// =================================================================================================
// Subscription stats: every source, nobody twice
// =================================================================================================

type SubStats = Awaited<ReturnType<typeof subscriptionStats>>;

/** The identities every answer must satisfy, whatever else is in the database. */
function expectConsistent(s: SubStats): void {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  expect(s.currently_paid).toBe(s.active.total);
  expect(s.active.total).toBe(s.active.subscriptions + s.active.sheet_only);
  expect(sum(Object.values(s.active.by_source))).toBe(s.active.total);
  expect(sum(s.duration_buckets.map((b) => b.count))).toBe(s.active.total);
  expect(sum(Object.values(s.plan_distribution))).toBe(s.active.total);
  expect(s.new_paid_this_month).toBe(s.monthly_new_paid.at(-1)!.count);
  expect(s.this_month.sales).toBe(s.new_paid_this_month);
  expect(s.this_month.revenue_sum).toBe(s.monthly_revenue.at(-1)!.revenue_sum);
  for (const m of s.monthly_new_paid) expect(m.count).toBe(m.payme + m.admin_panel + m.sheet);
  for (const m of s.monthly_revenue) expect(m.revenue_sum).toBe(m.payme + m.admin_panel + m.sheet);
  expect(s.total_revenue_sum).toBe(s.revenue.payme + s.revenue.admin_panel + s.revenue.sheet);
  expect(s.sales.total).toBe(s.sales.payme + s.sales.admin_panel + s.sales.sheet);
}

describe("subscription stats: every source, nobody twice", () => {
  // Mid-June in Tashkent (17:00 there). Every case measures a difference from a baseline taken at
  // the same instant, so whatever else the development database holds cancels out.
  const NOW = new Date("2026-06-15T12:00:00Z");
  const inDays = (days: number) => new Date(NOW.getTime() + days * DAY).toISOString();
  const SOURCE = `bun-test-stats-${process.pid}`;
  const PANEL_MARK = "bun-test-stats";
  let seq = 0;
  let sheetSeq = 0;
  const mail = (tag: string) => `stats-${tag}-${process.pid}-${++seq}@test.com`;
  const phone9 = () => "77" + String(Math.floor(Math.random() * 1e7)).padStart(7, "0");
  const newUser = (tag: string) => createUser({ email: mail(tag), full_name: `Stats ${tag}` });

  async function insertLedger(sheetRowSql: string, row: Record<string, unknown>): Promise<number> {
    const keys = Object.keys(row);
    const [inserted] = await sql.unsafe(
      `INSERT INTO manual_sales (sheet_row, ${keys.join(", ")})
       VALUES (${sheetRowSql}, ${keys.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
      Object.values(row) as never[],
    );
    return inserted!.id as number;
  }
  /** A row as the sheet importer writes it: its own source, a positive row number. */
  const sheetRow = (cols: Record<string, unknown>) =>
    insertLedger(String(++sheetSeq), { source: SOURCE, full_name: "Sheet Pupil", ...cols });
  /** A row as POST /orders/manual writes it; the note is how afterEach finds it again. */
  const panelRow = (cols: Record<string, unknown>) =>
    insertLedger("nextval('manual_sales_admin_row_seq')", {
      source: ADMIN_PANEL_SOURCE,
      full_name: "Panel Pupil",
      note: PANEL_MARK,
      ...cols,
    });
  /** createUser gave the pupil a FREE row; turn it into whatever the case needs. */
  async function paidSub(userId: number, set: Partial<typeof schema.subscriptions.$inferInsert>) {
    await db
      .update(schema.subscriptions)
      .set({ status: "ACTIVE", ...set })
      .where(eq(schema.subscriptions.user_id, userId));
  }
  async function paymeOrder(
    userId: number,
    o: { amount_tiyin: number; perform_ms?: number; status?: string; created_at?: string },
  ) {
    await db.insert(schema.payment_orders).values({
      user_id: userId,
      days: 30,
      amount_tiyin: o.amount_tiyin,
      status: o.status ?? "paid",
      payme_perform_time_ms: o.perform_ms ?? null,
      ...(o.created_at ? { created_at: o.created_at } : {}),
    });
  }
  const bucket = (s: SubStats, label: string) => s.duration_buckets.find((b) => b.label === label)!.count;
  const plan = (s: SubStats, code: string) => s.plan_distribution[code] ?? 0;

  afterEach(async () => {
    // Before the next beforeEach deletes the users, so the forget trigger has not touched the note.
    await sql.unsafe(
      `DELETE FROM manual_sales WHERE source LIKE 'bun-test-stats-%' OR (source = $1 AND note = $2)`,
      [ADMIN_PANEL_SOURCE, PANEL_MARK],
    );
  });

  test("Payme is dated by when it was paid, in Tashkent months, and only paid orders count", async () => {
    const before = await subscriptionStats(NOW);
    expect(before.monthly_new_paid.at(-1)!.month).toBe("2026-06");
    expect(before.monthly_new_paid.at(-2)!.month).toBe("2026-05");

    const u = await newUser("payme");
    // 01:00 on 1 June in Tashkent, still 31 May in UTC: June.
    await paymeOrder(u.id, { amount_tiyin: 12_300_000, perform_ms: Date.parse("2026-05-31T20:00:00Z") });
    // 23:59 on 31 May in Tashkent: May.
    await paymeOrder(u.id, { amount_tiyin: 4_500_000, perform_ms: Date.parse("2026-05-31T18:59:00Z") });
    // Never paid: nowhere.
    await paymeOrder(u.id, {
      amount_tiyin: 9_900_000,
      status: "pending",
      perform_ms: Date.parse("2026-06-10T10:00:00Z"),
    });
    // Paid, but with no perform time on record: dated by its creation.
    await paymeOrder(u.id, { amount_tiyin: 1_000_000, created_at: "2026-06-10T10:00:00Z" });

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.monthly_new_paid.at(-1)!.payme - before.monthly_new_paid.at(-1)!.payme).toBe(2);
    expect(after.monthly_new_paid.at(-2)!.payme - before.monthly_new_paid.at(-2)!.payme).toBe(1);
    expect(after.new_paid_this_month - before.new_paid_this_month).toBe(2);
    expect(after.sales.payme - before.sales.payme).toBe(3);
    expect(after.revenue.payme - before.revenue.payme).toBe(17_800_000);
    expect(after.monthly_revenue.at(-1)!.payme - before.monthly_revenue.at(-1)!.payme).toBe(13_300_000);
    expect(after.monthly_revenue.at(-2)!.payme - before.monthly_revenue.at(-2)!.payme).toBe(4_500_000);
    // An order is money, not access: nobody became a subscriber.
    expect(after.currently_paid).toBe(before.currently_paid);
  });

  test("a free week started this month is counted on its own, in Tashkent time", async () => {
    const before = await subscriptionStats(NOW);
    const a = await newUser("trial-june");
    const b = await newUser("trial-may");
    await db.update(schema.users).set({ trial_redeemed_at: "2026-05-31T20:00:00Z" }).where(eq(schema.users.id, a.id));
    await db.update(schema.users).set({ trial_redeemed_at: "2026-05-31T18:00:00Z" }).where(eq(schema.users.id, b.id));

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.this_month.trials_started - before.this_month.trials_started).toBe(1);
    expect(after.new_paid_this_month).toBe(before.new_paid_this_month);
  });

  test("dated ledger rows land in their month, split between the panel and the sheet", async () => {
    const before = await subscriptionStats(NOW);
    await sheetRow({ recorded_on: "2026-06-10", amount_uzs: 500_000 });
    await panelRow({ recorded_on: "2026-06-10", amount_uzs: 300_000 });
    // Older than the twelve months on the chart: in the totals, not in a month.
    await sheetRow({ recorded_on: "2025-01-01", amount_uzs: 700_000 });

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.monthly_new_paid.at(-1)!.sheet - before.monthly_new_paid.at(-1)!.sheet).toBe(1);
    expect(after.monthly_new_paid.at(-1)!.admin_panel - before.monthly_new_paid.at(-1)!.admin_panel).toBe(1);
    expect(after.monthly_revenue.at(-1)!.sheet - before.monthly_revenue.at(-1)!.sheet).toBe(50_000_000);
    expect(after.monthly_revenue.at(-1)!.admin_panel - before.monthly_revenue.at(-1)!.admin_panel).toBe(
      30_000_000,
    );
    expect(after.monthly_new_paid.map((m, i) => m.count - before.monthly_new_paid[i]!.count)).toEqual([
      ...Array(11).fill(0),
      2,
    ]);
    expect(after.sales.sheet - before.sales.sheet).toBe(2);
    expect(after.sales.admin_panel - before.sales.admin_panel).toBe(1);
    // so'm on the ledger, tiyin on the page
    expect(after.revenue.sheet - before.revenue.sheet).toBe(120_000_000);
    expect(after.revenue.admin_panel - before.revenue.admin_panel).toBe(30_000_000);
    expect(after.undated.count).toBe(before.undated.count);
    // No end date, no subscription: a sale, not a subscriber.
    expect(after.currently_paid).toBe(before.currently_paid);
  });

  test("an undated sale counts in the totals and in `undated`, never in a month", async () => {
    const before = await subscriptionStats(NOW);
    await sheetRow({ amount_uzs: 250_000 });

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.sales.sheet - before.sales.sheet).toBe(1);
    expect(after.revenue.sheet - before.revenue.sheet).toBe(25_000_000);
    expect(after.undated.count - before.undated.count).toBe(1);
    expect(after.undated.revenue_sum - before.undated.revenue_sum).toBe(25_000_000);
    expect(after.monthly_new_paid).toEqual(before.monthly_new_paid);
    expect(after.monthly_revenue).toEqual(before.monthly_revenue);
  });

  test("a pupil on the free week is not a paying subscriber", async () => {
    const before = await subscriptionStats(NOW);
    const u = await newUser("on-trial");
    await paidSub(u.id, {
      plan: "BASIC",
      payment_provider: "trial",
      payment_reference: "trial:1",
      starts_at: inDays(-2),
      expires_at: inDays(5),
    });

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.trials - before.active.trials).toBe(1);
    expect(after.currently_paid).toBe(before.currently_paid);
    // Seven-day weeks no longer drag the average length down.
    expect(after.avg_sub_days).toBe(before.avg_sub_days);
    // Nor is it a sale.
    expect(after.new_paid_this_month).toBe(before.new_paid_this_month);
    expect(after.sales.total).toBe(before.sales.total);
  });

  test("a sheet buyer with a platform subscription is one person, matched by email in any case", async () => {
    const before = await subscriptionStats(NOW);
    const email = mail("both");
    const u = await createUser({ email, full_name: "Stats both" });
    await paidSub(u.id, { plan: "BASIC", payment_provider: "payme", starts_at: inDays(-1), expires_at: inDays(40) });
    await sheetRow({ email: email.toUpperCase(), ends_on: "2026-12-31", amount_uzs: 400_000 });

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.currently_paid - before.currently_paid).toBe(1);
    expect(after.active.by_source.payme - before.active.by_source.payme).toBe(1);
    expect(after.active.subscriptions - before.active.subscriptions).toBe(1);
    expect(after.active.sheet_only).toBe(before.active.sheet_only);
    expect(after.active.by_source.sheet).toBe(before.active.by_source.sheet);
    // The sale itself still counts: it is money that came in.
    expect(after.sales.sheet - before.sales.sheet).toBe(1);
  });

  test("…or by phone, whatever the account's spelling of it", async () => {
    const before = await subscriptionStats(NOW);
    const p = phone9();
    const u = await newUser("phone");
    await db
      .update(schema.users)
      .set({ phone: `+998 ${p.slice(0, 2)} ${p.slice(2, 5)} ${p.slice(5, 7)} ${p.slice(7)}` })
      .where(eq(schema.users.id, u.id));
    await paidSub(u.id, { plan: "BASIC", payment_provider: "payme", starts_at: inDays(-1), expires_at: inDays(40) });
    await sheetRow({ email: mail("other-address"), phone: `998${p}`, ends_on: "2026-12-31" });

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.currently_paid - before.currently_paid).toBe(1);
    expect(after.active.sheet_only).toBe(before.active.sheet_only);
  });

  test("sheet rows with no account are people, not rows", async () => {
    // Two rows, one address in two spellings: one person, two sales.
    let before = await subscriptionStats(NOW);
    const email = mail("twice");
    await sheetRow({ email, ends_on: "2026-12-31" });
    await sheetRow({ email: email.toUpperCase(), ends_on: "2026-12-31" });
    let after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.sheet_only - before.active.sheet_only).toBe(1);
    expect(after.active.by_source.sheet - before.active.by_source.sheet).toBe(1);
    expect(after.sales.sheet - before.sales.sheet).toBe(2);

    // Two rows, one phone and no address: one person.
    before = after;
    const p = phone9();
    await sheetRow({ phone: `998${p}`, ends_on: "2026-12-31" });
    await sheetRow({ phone: `998${p}`, ends_on: "2026-12-31" });
    after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.sheet_only - before.active.sheet_only).toBe(1);

    // An address on one row and a phone on another cannot be tied together without an account:
    // two people. This is the known limit, pinned so a change to it is deliberate.
    before = after;
    await sheetRow({ email: mail("address-only"), ends_on: "2026-12-31" });
    await sheetRow({ phone: `998${phone9()}`, ends_on: "2026-12-31" });
    after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.sheet_only - before.active.sheet_only).toBe(2);
  });

  test("rows that share an e-mail or a phone are one person, whichever of them names the account", async () => {
    // The phone names the account and the address on both rows does not: both rows are that pupil.
    let before = await subscriptionStats(NOW);
    const p = phone9();
    const phoneOwner = await newUser("phone-owner");
    await db
      .update(schema.users)
      .set({ phone: `+998 ${p.slice(0, 2)} ${p.slice(2, 5)} ${p.slice(5, 7)} ${p.slice(7)}` })
      .where(eq(schema.users.id, phoneOwner.id));
    const address = mail("unregistered-address");
    await sheetRow({ email: address, phone: `998${p}`, ends_on: "2026-09-14" });
    await sheetRow({ email: address, ends_on: "2026-09-14" });
    let after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.total - before.active.total).toBe(1);
    expect(after.active.sheet_only - before.active.sheet_only).toBe(1);
    expect(after.active.by_source.sheet - before.active.by_source.sheet).toBe(1);

    // The mirror: the address names the account and the phone on both rows does not.
    before = after;
    const email = mail("address-owner");
    await createUser({ email, full_name: "Stats address owner" });
    const q = phone9();
    await sheetRow({ email, phone: `998${q}`, ends_on: "2026-12-31" });
    await sheetRow({ phone: `998${q}`, ends_on: "2026-12-31" });
    after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.total - before.active.total).toBe(1);
    expect(after.active.sheet_only - before.active.sheet_only).toBe(1);
    expect(after.active.by_source.sheet - before.active.by_source.sheet).toBe(1);

    // No account at all: the row that carries both ties in the row that carries only the phone.
    before = after;
    const r = phone9();
    await sheetRow({ phone: `998${r}`, ends_on: "2026-12-31" });
    await sheetRow({ email: mail("no-account"), phone: `998${r}`, ends_on: "2026-12-31" });
    after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.total - before.active.total).toBe(1);
    expect(after.active.sheet_only - before.active.sheet_only).toBe(1);

    // An expired row still says whose a live one is. Here that is a pupil paying through Payme,
    // so the live row belongs to that subscription instead of standing as a second person.
    before = after;
    const s = phone9();
    const payer = await newUser("expired-link");
    await db
      .update(schema.users)
      .set({ phone: `+998 ${s.slice(0, 2)} ${s.slice(2, 5)} ${s.slice(5, 7)} ${s.slice(7)}` })
      .where(eq(schema.users.id, payer.id));
    await paidSub(payer.id, { plan: "BASIC", payment_provider: "payme", starts_at: inDays(-1), expires_at: inDays(40) });
    const linked = mail("expired-link-address");
    await sheetRow({ email: linked, phone: `998${s}`, ends_on: "2026-05-01" });
    await sheetRow({ email: linked, ends_on: "2026-12-31" });
    after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.total - before.active.total).toBe(1);
    expect(after.active.by_source.payme - before.active.by_source.payme).toBe(1);
    expect(after.active.sheet_only).toBe(before.active.sheet_only);
  });

  test("access given to a sheet buyer is the sheet's sale; bare grants and panel sales are their own", async () => {
    // Given Premium by an admin after buying on the sheet: one person, from the sheet.
    let before = await subscriptionStats(NOW);
    const email = mail("granted-buyer");
    const buyer = await createUser({ email, full_name: "Stats granted buyer" });
    await paidSub(buyer.id, {
      plan: "PREMIUM",
      payment_provider: "manual",
      payment_reference: `admin:${admin.id}`,
      starts_at: inDays(-1),
      expires_at: inDays(60),
    });
    await sheetRow({ email, ends_on: "2026-12-31" });
    let after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.currently_paid - before.currently_paid).toBe(1);
    expect(after.active.by_source.sheet - before.active.by_source.sheet).toBe(1);
    expect(after.active.by_source.admin_grant).toBe(before.active.by_source.admin_grant);
    expect(after.active.subscriptions - before.active.subscriptions).toBe(1);

    // Given with no sale behind it: a grant.
    before = after;
    const gifted = await newUser("gifted");
    await paidSub(gifted.id, {
      plan: "PREMIUM",
      payment_provider: "manual",
      payment_reference: `admin:${admin.id}`,
      starts_at: inDays(-1),
      expires_at: inDays(60),
    });
    after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.by_source.admin_grant - before.active.by_source.admin_grant).toBe(1);

    // Sold in the panel: the subscription names the sale.
    before = after;
    const pupil = await newUser("panel");
    const saleId = await panelRow({
      user_id: pupil.id,
      recorded_on: "2026-06-10",
      amount_uzs: 350_000,
      starts_on: "2026-06-10",
      ends_on: "2026-09-10",
    });
    await paidSub(pupil.id, {
      plan: "BASIC",
      payment_provider: "manual",
      payment_reference: `manual_sale:${saleId}`,
      starts_at: inDays(-5),
      expires_at: inDays(87),
    });
    after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.by_source.admin_panel - before.active.by_source.admin_panel).toBe(1);
    expect(after.sales.admin_panel - before.sales.admin_panel).toBe(1);
    expect(after.currently_paid - before.currently_paid).toBe(1);

    // A panel sale whose access is gone (the pupil is back on FREE) is money, not a subscriber.
    before = after;
    const lapsed = await newUser("panel-lapsed");
    await panelRow({
      user_id: lapsed.id,
      recorded_on: "2026-06-10",
      amount_uzs: 350_000,
      starts_on: "2026-06-10",
      ends_on: "2026-12-31",
    });
    after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.sales.admin_panel - before.sales.admin_panel).toBe(1);
    expect(after.currently_paid).toBe(before.currently_paid);
    expect(after.active.sheet_only).toBe(before.active.sheet_only);
    expect(after.active.by_source.sheet).toBe(before.active.by_source.sheet);

    // Sold in the panel, then given Premium on top: still the panel's sale, not a grant.
    before = after;
    const regranted = await newUser("panel-regranted");
    await panelRow({
      user_id: regranted.id,
      recorded_on: "2026-06-10",
      amount_uzs: 350_000,
      starts_on: "2026-06-10",
      ends_on: "2026-12-31",
    });
    await paidSub(regranted.id, {
      plan: "PREMIUM",
      payment_provider: "manual",
      payment_reference: `admin:${admin.id}`,
      starts_at: inDays(-1),
      expires_at: inDays(60),
    });
    after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.active.by_source.admin_panel - before.active.by_source.admin_panel).toBe(1);
    expect(after.active.by_source.admin_grant).toBe(before.active.by_source.admin_grant);
    expect(after.currently_paid - before.currently_paid).toBe(1);
  });

  test("a sale whose buyer asked to be forgotten keeps its money but is nobody's subscription", async () => {
    const before = await subscriptionStats(NOW);
    await sheetRow({
      full_name: null,
      email: null,
      phone: null,
      personal_data_removed_at: NOW.toISOString(),
      ends_on: "2026-12-31",
      amount_uzs: 200_000,
    });

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(after.sales.sheet - before.sales.sheet).toBe(1);
    expect(after.revenue.sheet - before.revenue.sheet).toBe(20_000_000);
    expect(after.currently_paid).toBe(before.currently_paid);
  });

  test("a sheet sale runs to the end of its last day in Tashkent", async () => {
    const LATE = new Date("2026-06-15T20:00:00Z"); // 01:00 on 16 June in Tashkent
    const beforeNow = await subscriptionStats(NOW);
    const beforeLate = await subscriptionStats(LATE);
    await sheetRow({ email: mail("ends-today"), ends_on: "2026-06-15" });
    await sheetRow({ email: mail("ended-yesterday"), ends_on: "2026-06-14" });

    const atNow = await subscriptionStats(NOW);
    expectConsistent(atNow);
    expect(atNow.active.sheet_only - beforeNow.active.sheet_only).toBe(1);
    expect(bucket(atNow, "1 oy") - bucket(beforeNow, "1 oy")).toBe(1);

    const atLate = await subscriptionStats(LATE);
    expectConsistent(atLate);
    expect(atLate.active.sheet_only).toBe(beforeLate.active.sheet_only);
  });

  test("the duration chart is time remaining, and the sheet's plans are read by name", async () => {
    const before = await subscriptionStats(NOW);
    const forty = await newUser("forty-days");
    await paidSub(forty.id, { plan: "BASIC", payment_provider: "payme", starts_at: inDays(-1), expires_at: inDays(40) });
    const forever = await newUser("unlimited");
    await paidSub(forever.id, { plan: "PREMIUM", payment_provider: "payme", starts_at: inDays(-1), expires_at: null });
    await sheetRow({ email: mail("pro"), ends_on: "2026-06-20", plan_name: "Pro" });
    await sheetRow({ email: mail("intensive"), ends_on: "2026-12-31", plan_name: "Avgust Intensive" });

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(bucket(after, "2 oy") - bucket(before, "2 oy")).toBe(1);
    expect(bucket(after, "12+ oy") - bucket(before, "12+ oy")).toBe(1);
    expect(bucket(after, "1 oy") - bucket(before, "1 oy")).toBe(1);
    expect(bucket(after, "7-12 oy") - bucket(before, "7-12 oy")).toBe(1);
    expect(plan(after, "basic") - plan(before, "basic")).toBe(1);
    expect(plan(after, "premium") - plan(before, "premium")).toBe(2);
    expect(plan(after, "other") - plan(before, "other")).toBe(1);
  });

  test("time remaining is counted in calendar months: a month bought today reads as one", async () => {
    const before = await subscriptionStats(NOW);
    // Each ends at midnight in Tashkent, a day or so short of a whole number of months away.
    for (const [tag, ends] of [
      ["one-month", "2026-07-15T23:59:59+05:00"],
      ["three-months", "2026-09-14T23:59:59+05:00"],
      ["six-months", "2026-12-14T23:59:59+05:00"],
      ["twelve-months", "2027-06-14T23:59:59+05:00"],
    ] as const) {
      const u = await newUser(tag);
      await paidSub(u.id, { plan: "BASIC", payment_provider: "payme", starts_at: inDays(-1), expires_at: ends });
    }

    const after = await subscriptionStats(NOW);
    expectConsistent(after);
    expect(bucket(after, "1 oy") - bucket(before, "1 oy")).toBe(1);
    expect(bucket(after, "2 oy")).toBe(bucket(before, "2 oy"));
    expect(bucket(after, "3 oy") - bucket(before, "3 oy")).toBe(1);
    expect(bucket(after, "4-6 oy") - bucket(before, "4-6 oy")).toBe(1);
    expect(bucket(after, "7-12 oy") - bucket(before, "7-12 oy")).toBe(1);
    expect(bucket(after, "12+ oy")).toBe(bucket(before, "12+ oy"));
    expect(plan(after, "basic") - plan(before, "basic")).toBe(4);
    expect(after.active.by_source.payme - before.active.by_source.payme).toBe(4);
  });

  test("the panel and the sheet together are exactly what the manual-sales page shows", async () => {
    await sheetRow({ amount_uzs: 150_000, recorded_on: "2026-06-01" });
    await panelRow({ amount_uzs: 250_000, recorded_on: "2026-06-02" });

    const res = await get("/orders/manual", asAdmin());
    expect(res.status).toBe(200);
    const body = await res.json();
    const s = await subscriptionStats(NOW);
    expect(body.total).toBe(s.sales.admin_panel + s.sales.sheet);
    expect(Number(body.totals.amount_uzs) * 100).toBe(s.revenue.admin_panel + s.revenue.sheet);
  });

  test("the twelve months are Tashkent's, oldest first", () => {
    const months = lastTwelveMonths(NOW);
    expect(months).toHaveLength(12);
    expect(months[0]).toBe("2025-07");
    expect(months.at(-1)).toBe("2026-06");
    // 00:30 on 1 January in Tashkent, still 31 December in UTC.
    const newYear = lastTwelveMonths(new Date("2025-12-31T19:30:00Z"));
    expect(newYear.at(-1)).toBe("2026-01");
    expect(newYear[0]).toBe("2025-02");
  });
});

// =================================================================================================
// Admin score analytics + export
// =================================================================================================

describe("admin score analytics", () => {
  let sat: SatFixture;
  let rival: DbUser;

  beforeEach(async () => {
    sat = await createFullSat(2, 2);
    rival = await createUser({ email: "rival@test.com", full_name: "Rival Student" });
    await completedAttempt(sat, student, {
      total_score: 1200,
      reading_writing_scaled_score: 600,
      math_scaled_score: 600,
      started_at: at(-2 * HOUR),
      completed_at: at(-30 * MINUTE),
    });
    await completedAttempt(sat, rival, {
      total_score: 800,
      reading_writing_scaled_score: 400,
      math_scaled_score: 400,
      started_at: at(-3 * HOUR),
      completed_at: at(-2 * HOUR),
    });
  });

  test("lists every completed attempt with its summary", async () => {
    const res = await get("/analytics/admin/score-analytics", asAdmin());
    expect(res.status).toBe(200);
    const data = await res.json();

    expect(data.total).toBe(2);
    expect(data.page).toBe(1);
    expect(data.page_size).toBe(20);
    expect(data.total_pages).toBe(1);
    expect(data.summary).toEqual({
      total_attempts: 2,
      average_score: 1000,
      highest_score: 1200,
      lowest_score: 800,
      unique_users: 2,
    });

    // Default sort is completed_at desc, so the most recent attempt leads.
    expect(data.items[0]).toMatchObject({
      user_id: student.id,
      user_name: "Test Student",
      user_email: "student@test.com",
      test_id: sat.test.id,
      test_title: sat.test.title,
      total_score: 1200,
      reading_writing_score: 600,
      math_score: 600,
      time_taken_minutes: 90,
    });
  });

  test("sorting and paging", async () => {
    const asc = await (await get("/analytics/admin/score-analytics?sort_by=total_score&sort_order=asc", asAdmin())).json();
    expect(asc.items.map((i: { total_score: number }) => i.total_score)).toEqual([800, 1200]);

    const byName = await (await get("/analytics/admin/score-analytics?sort_by=user_name&sort_order=asc", asAdmin())).json();
    expect(byName.items.map((i: { user_name: string }) => i.user_name)).toEqual(["Rival Student", "Test Student"]);

    const paged = await (await get("/analytics/admin/score-analytics?page_size=1&page=2&sort_by=total_score&sort_order=asc", asAdmin())).json();
    expect(paged.total_pages).toBe(2);
    expect(paged.items).toHaveLength(1);
    expect(paged.items[0].total_score).toBe(1200);
    // The summary describes the whole filtered set, not the page.
    expect(paged.summary.total_attempts).toBe(2);
  });

  test("filters narrow the set", async () => {
    const byScore = await (await get("/analytics/admin/score-analytics?min_score=1000", asAdmin())).json();
    expect(byScore.total).toBe(1);
    expect(byScore.items[0].total_score).toBe(1200);

    const byUser = await (await get(`/analytics/admin/score-analytics?user_id=${rival.id}`, asAdmin())).json();
    expect(byUser.total).toBe(1);
    expect(byUser.items[0].user_id).toBe(rival.id);

    const bySearch = await (await get("/analytics/admin/score-analytics?user_search=rival", asAdmin())).json();
    expect(bySearch.total).toBe(1);
    expect(bySearch.items[0].user_name).toBe("Rival Student");

    const byTest = await (await get(`/analytics/admin/score-analytics?test_id=${sat.test.id}`, asAdmin())).json();
    expect(byTest.total).toBe(2);

    const noMatch = await (await get("/analytics/admin/score-analytics?max_score=100", asAdmin())).json();
    expect(noMatch.total).toBe(0);
    expect(noMatch.items).toEqual([]);
    expect(noMatch.summary.average_score).toBeNull();
  });

  test("an unreadable date or time is ignored, not rejected", async () => {
    const res = await get(
      "/analytics/admin/score-analytics?start_date=not-a-date&end_date=2026-13-45&start_time=noon&end_time=25",
      asAdmin(),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).total).toBe(2);
  });

  test("a readable date filter does apply", async () => {
    const tomorrow = new Date(Date.now() + DAY).toISOString().slice(0, 10);
    const empty = await (await get(`/analytics/admin/score-analytics?start_date=${tomorrow}`, asAdmin())).json();
    expect(empty.total).toBe(0);

    const yesterday = new Date(Date.now() - DAY).toISOString().slice(0, 10);
    const full = await (await get(`/analytics/admin/score-analytics?start_date=${yesterday}`, asAdmin())).json();
    expect(full.total).toBe(2);
  });

  test("sort and page params are validated", async () => {
    expect((await get("/analytics/admin/score-analytics?sort_by=email", asAdmin())).status).toBe(422);
    expect((await get("/analytics/admin/score-analytics?sort_order=sideways", asAdmin())).status).toBe(422);
    expect((await get("/analytics/admin/score-analytics?page=0", asAdmin())).status).toBe(422);
    expect((await get("/analytics/admin/score-analytics?page_size=101", asAdmin())).status).toBe(422);
  });

  test("the CSV export is a download with a header row", async () => {
    const res = await get("/analytics/admin/score-analytics/export", asAdmin());

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe("attachment; filename=score_analytics.csv");

    const body = await res.text();
    const lines = body.split("\r\n").filter(Boolean);
    expect(lines[0]).toBe("Student Name,Email,Test,Total Score,Reading/Writing,Math,Date,Time Taken (min)");
    expect(lines).toHaveLength(3);
    // Newest first, and the title carries a comma-free fixture name so nothing is quoted.
    expect(lines[1]).toContain("Test Student,student@test.com");
    expect(lines[1]).toContain(",1200,600,600,");
    expect(lines[1]?.endsWith(",90")).toBe(true);
  });

  test("the PDF export is printable HTML", async () => {
    const res = await get("/analytics/admin/score-analytics/export?format=pdf", asAdmin());

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const body = await res.text();
    expect(body).toContain("<title>Score Analytics Report</title>");
    expect(body).toContain("Total results: 2");
    expect(body).toContain("<strong>1200</strong>");
    expect(body).toContain("90 min");
  });

  test("the export takes the same filters and refuses any other format", async () => {
    const filtered = await get("/analytics/admin/score-analytics/export?min_score=1000", asAdmin());
    expect((await filtered.text()).split("\r\n").filter(Boolean)).toHaveLength(2);

    const bad = await get("/analytics/admin/score-analytics/export?format=xlsx", asAdmin());
    expect(bad.status).toBe(422);
    expect((await bad.json()).detail[0].type).toBe("string_pattern_mismatch");
  });

  test("a name with a comma is quoted the way csv.writer quotes it", async () => {
    const awkward = await createUser({ email: "awkward@test.com", full_name: 'Doe, "Jane"' });
    await completedAttempt(sat, awkward, { total_score: 1000, completed_at: at(-1 * MINUTE) });

    const body = await (await get("/analytics/admin/score-analytics/export", asAdmin())).text();
    expect(body.split("\r\n")[1]).toContain('"Doe, ""Jane""",awkward@test.com');
  });
});

// =================================================================================================
// Routing
// =================================================================================================

describe("routing", () => {
  test("the module is mounted under /api/v1/analytics", async () => {
    expect((await get("/analytics/public/stats")).status).toBe(200);
    expect((await get("/analytics/nope", asStudent())).status).toBe(404);
  });

  test("a non-numeric path id is a 422, like FastAPI's int converter", async () => {
    const res = await get("/analytics/study-plans/abc", asStudent());
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["path", "plan_id"]);
  });

  test("the wrong method on a real path is a 405 with an Allow header", async () => {
    const res = await post("/analytics/leaderboard", asStudent());
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });
});

/** Nothing above should have left a stray fixture behind. */
test("fixtures clean up after themselves", async () => {
  await cleanup();
  await cleanupSat();
  const leftovers = await db
    .select()
    .from(schema.users)
    .where(like(schema.users.email, "%@test.com"));
  expect(leftovers).toEqual([]);
  const strayPlans = await db
    .select()
    .from(schema.study_plans)
    .where(and(eq(schema.study_plans.title, "SAT Prep Plan")));
  expect(strayPlans).toEqual([]);
});
