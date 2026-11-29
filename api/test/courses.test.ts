/**
 * backend/tests/test_courses_homework.py holds only the two blank-pool cases, which appear
 * below under "blank questions"; the rest of this suite was written against the Python source
 * and checked against the running FastAPI, endpoint by endpoint — the accessibility ladder and
 * its 70% gate, the two different meanings of `lesson_count`, the group-unlock flat position,
 * the bare-dict `+00:00` timestamps, the answer-text scoring fallback, the missing-question
 * hole in the score total, and every route that parses an id it then ignores.
 *
 * Fixture courses carry a `[bun-test]` marker in the title so cleanup can find them again;
 * topics, lessons, pool rows, attempts, answers, completions and enrollments all cascade.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { and, eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  call,
  cleanup,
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

let adminToken: string;
let studentToken: string;
let admin_: DbUser;
let student: DbUser;

const admin = () => ({ headers: authHeaders(adminToken) });
const asStudent = () => ({ headers: authHeaders(studentToken) });

const now = () => new Date().toISOString();

async function cleanupCourses() {
  await db.delete(schema.courses).where(like(schema.courses.title, `%${MARK}`));
  await db.delete(schema.tests).where(like(schema.tests.title, `%${MARK}`));
  // The import route names its hidden test itself, so it needs its own pattern.
  await db.delete(schema.tests).where(like(schema.tests.title, "__import_c%__"));
  await db.delete(schema.passages).where(like(schema.passages.content, `%${MARK}`));
  await db.delete(schema.teacher_groups).where(like(schema.teacher_groups.name, `%${MARK}`));
}

// ---------------------------------------------------------------------------------------------
// Fixture builders
// ---------------------------------------------------------------------------------------------

async function createCourse(
  title: string,
  overrides: Partial<typeof schema.courses.$inferInsert> = {},
) {
  const stamp = now();
  const [course] = await db
    .insert(schema.courses)
    .values({
      title: `${title} ${MARK}`,
      description: "A fixture course",
      order_index: 0,
      is_published: true,
      created_at: stamp,
      updated_at: stamp,
      ...overrides,
    })
    .returning();
  return course!;
}

async function createTopic(courseId: number, title: string, order: number) {
  const stamp = now();
  const [topic] = await db
    .insert(schema.course_topics)
    .values({
      course_id: courseId,
      title,
      description: `${title} description`,
      order_index: order,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  return topic!;
}

async function createLesson(topicId: number, title: string, order: number, isPublished = true) {
  const stamp = now();
  const [lesson] = await db
    .insert(schema.topic_lessons)
    .values({
      topic_id: topicId,
      title,
      video_url: `https://videos.example/${order}`,
      description: null,
      duration_minutes: 12,
      order_index: order,
      is_published: isPublished,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  return lesson!;
}

const GOOD_OPTIONS = [
  { id: "A", text: "1", image_url: null },
  { id: "B", text: "2", image_url: null },
  { id: "C", text: "3", image_url: null },
  { id: "D", text: "4", image_url: null },
];

/** A question bank to draw pool rows from: one hidden test, one module, `count` questions. */
async function createQuestions(
  count: number,
  overrides: Partial<typeof schema.questions.$inferInsert> = {},
) {
  const stamp = now();
  const [test] = await db
    .insert(schema.tests)
    .values({
      title: `Homework Pool Question Bank ${MARK}`,
      test_type: "MINI_TEST",
      is_published: true,
      is_premium: false,
      order_index: 0,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  const [mod] = await db
    .insert(schema.test_modules)
    .values({
      test_id: test!.id,
      section: "MATH",
      module: "MODULE_1",
      difficulty: "STANDARD",
      time_limit_minutes: 35,
      order_index: 0,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  return db
    .insert(schema.questions)
    .values(
      Array.from({ length: count }, (_, i) => ({
        module_id: mod!.id,
        question_number: i + 1,
        question_text: `What is 2+2? (${i})`,
        question_type: "MULTIPLE_CHOICE_MATH" as const,
        options: GOOD_OPTIONS,
        correct_answer: ["A"],
        explanation: "Because it is.",
        difficulty: "MEDIUM" as const,
        domain: "ADVANCED_MATH" as const,
        times_answered: 0,
        times_correct: 0,
        created_at: stamp,
        updated_at: stamp,
        ...overrides,
      })),
    )
    .returning();
}

async function addToPool(topicId: number, questionIds: number[], from = 0) {
  if (!questionIds.length) return;
  await db.insert(schema.homework_pool).values(
    questionIds.map((question_id, i) => ({
      topic_id: topicId,
      question_id,
      order_index: from + i,
    })),
  );
}

async function enroll(userId: number, courseId: number) {
  await db
    .insert(schema.course_enrollments)
    .values({ user_id: userId, course_id: courseId, enrolled_at: now() });
}

/**
 * Move the row createUser already made (plan FREE, status ACTIVE) onto a paid plan. Days are
 * signed on purpose: a negative number is how the expired cases below are built.
 */
async function grantPlan(
  userId: number,
  plan: "FREE" | "BASIC" | "PREMIUM",
  days: number | null = 30,
  status: "ACTIVE" | "CANCELLED" = "ACTIVE",
) {
  await db
    .update(schema.subscriptions)
    .set({
      plan,
      status,
      starts_at: now(),
      expires_at: days === null ? null : new Date(Date.now() + days * 86_400_000).toISOString(),
      updated_at: now(),
    })
    .where(eq(schema.subscriptions.user_id, userId));
}

/**
 * The course every test starts from:
 *
 *   Topic One (order 0)  ├── Lesson A, Lesson B, plus one unpublished draft
 *   Topic Two (order 1)  └── Lesson C
 */
interface Fixture {
  course: typeof schema.courses.$inferSelect;
  topicOne: typeof schema.course_topics.$inferSelect;
  topicTwo: typeof schema.course_topics.$inferSelect;
  lessonA: typeof schema.topic_lessons.$inferSelect;
  lessonB: typeof schema.topic_lessons.$inferSelect;
  draft: typeof schema.topic_lessons.$inferSelect;
  lessonC: typeof schema.topic_lessons.$inferSelect;
}

async function createFixture(): Promise<Fixture> {
  const course = await createCourse("Algebra Course");
  const topicOne = await createTopic(course.id, "Topic One", 0);
  const topicTwo = await createTopic(course.id, "Topic Two", 1);
  return {
    course,
    topicOne,
    topicTwo,
    lessonA: await createLesson(topicOne.id, "Lesson A", 0),
    lessonB: await createLesson(topicOne.id, "Lesson B", 1),
    draft: await createLesson(topicOne.id, "Draft", 2, false),
    lessonC: await createLesson(topicTwo.id, "Lesson C", 0),
  };
}

const topicPath = (f: Fixture, topicId: number) => `/courses/${f.course.id}/topics/${topicId}`;

/** Start → submit a homework attempt in one go, answering `correct` of them right. */
async function runHomework(f: Fixture, topicId: number, correct: number, token = studentToken) {
  const start = await post(`${topicPath(f, topicId)}/homework/start`, {
    headers: authHeaders(token),
  });
  const started = await start.json();
  const answers = started.question_ids.map((question_id: number, i: number) => ({
    question_id,
    answer: i < correct ? "A" : "B",
  }));
  const res = await post(`${topicPath(f, topicId)}/homework/${started.attempt_id}/submit`, {
    headers: authHeaders(token),
    json: { answers },
  });
  return { attemptId: started.attempt_id as number, started, submitted: await res.json() };
}

beforeEach(async () => {
  await cleanup();
  await cleanupCourses();
  admin_ = await testAdmin();
  adminToken = await tokenFor(admin_);
  student = await testStudent();
  studentToken = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupCourses();
});

/** The fixture rows out of a list that also holds this machine's real courses. */
const mine = (rows: any[]): any[] => rows.filter((r) => String(r.title).includes(MARK));

// ---------------------------------------------------------------------------------------------
// GET /courses
// ---------------------------------------------------------------------------------------------

describe("GET /courses", () => {
  test("requires a token", async () => {
    const res = await get("/courses");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ detail: "Not authenticated" });
  });

  test("lists published courses with a topic count", async () => {
    const f = await createFixture();
    const res = await get("/courses", asStudent());
    expect(res.status).toBe(200);

    const row = mine(await res.json()).find((c) => c.id === f.course.id);
    expect(row).toEqual({
      id: f.course.id,
      title: `Algebra Course ${MARK}`,
      description: "A fixture course",
      cover_color: f.course.cover_color,
      cover_image_url: null,
      order_index: 0,
      is_published: true,
      is_mock_course: false,
      is_book_course: false,
      coming_soon: false,
      topic_count: 2,
      unit_test_every: 5,
      window_skips_gate: false,
      show_in_app: true,
    });
  });

  test("hides unpublished courses from a student and shows them to an admin", async () => {
    const hidden = await createCourse("Hidden", { is_published: false });

    const asAnyone = mine(await (await get("/courses", asStudent())).json());
    expect(asAnyone.some((c) => c.id === hidden.id)).toBe(false);

    const asAdmin = mine(await (await get("/courses", admin())).json());
    expect(asAdmin.some((c) => c.id === hidden.id)).toBe(true);
  });

  test("the phone app lists only the courses switched on for it; a browser lists them all", async () => {
    const off = await createCourse("Not in app", { show_in_app: false });
    const on = await createCourse("In app");
    const ids = async (headers: Record<string, string>) =>
      mine(await (await get("/courses", { headers: { ...authHeaders(studentToken), ...headers } })).json()).map(
        (c) => c.id,
      );
    const browser = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/131.0 Safari/537.36";

    // A new build says so; an old Android or iOS build only has its HTTP stack's user agent.
    for (const headers of <Record<string, string>[]>[
      { "X-Client": "app" },
      { "User-Agent": "okhttp/4.12.0" },
      { "User-Agent": "SAT%20Islomxon/5 CFNetwork/1568.100.1 Darwin/24.0.0" },
    ]) {
      const list = await ids(headers);
      expect(list).toContain(on.id);
      expect(list).not.toContain(off.id);
    }
    expect(await ids({ "User-Agent": browser })).toContain(off.id);
    // The admin is hidden the same courses in the app: it is the app being switched, not the role.
    const asAdminInApp = mine(
      await (await get("/courses", { headers: { ...authHeaders(adminToken), "X-Client": "app" } })).json(),
    ).map((c) => c.id);
    expect(asAdminInApp).not.toContain(off.id);
  });

  test("an admin switches a course off for the app", async () => {
    const course = await createCourse("Switch me");
    const res = await patch(`/courses/${course.id}`, { ...admin(), json: { show_in_app: false } });
    expect(res.status).toBe(200);
    expect((await res.json()).show_in_app).toBe(false);
  });

  test("orders by order_index", async () => {
    const second = await createCourse("Second", { order_index: 5 });
    const first = await createCourse("First", { order_index: 1 });
    const ids = mine(await (await get("/courses", asStudent())).json()).map((c) => c.id);
    expect(ids.indexOf(first.id)).toBeLessThan(ids.indexOf(second.id));
  });
});

// ---------------------------------------------------------------------------------------------
// GET /courses/{course_id}
// ---------------------------------------------------------------------------------------------

describe("GET /courses/{course_id}", () => {
  test("404 for an unknown course", async () => {
    const res = await get("/courses/99999999", asStudent());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Course not found" });
  });

  test("422 for a non-numeric id", async () => {
    const res = await get("/courses/abc", asStudent());
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].type).toBe("int_parsing");
  });

  test("lesson_count counts drafts too, and pool_count the pool", async () => {
    const f = await createFixture();
    const [q] = await createQuestions(1);
    await addToPool(f.topicOne.id, [q!.id]);

    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(body.topic_count).toBe(2);
    expect(body.is_enrolled).toBe(false);
    // Three lessons in topic one, one of them an unpublished draft — all three are counted.
    expect(body.topics[0]).toMatchObject({
      id: f.topicOne.id,
      title: "Topic One",
      lesson_count: 3,
      pool_count: 1,
      is_accessible: true,
      is_paywall_locked: false,
    });
  });

  test("the second topic is paywalled for a student who is not enrolled", async () => {
    const f = await createFixture();
    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(body.topics[1]).toMatchObject({ is_accessible: false, is_paywall_locked: true });
  });

  test("an enrolled student passes the paywall but not an unfinished homework gate", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);
    const qs = await createQuestions(4);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    const locked = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(locked.is_enrolled).toBe(true);
    // Topic one has homework and it has not been passed, so topic two stays shut.
    expect(locked.topics[1]).toMatchObject({ is_accessible: false, is_paywall_locked: false });

    await runHomework(f, f.topicOne.id, 3); // 3/4 = 75% ≥ 70
    const open = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(open.topics[1].is_accessible).toBe(true);
  });

  test("a topic whose predecessor has no homework at all is open", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);
    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(body.topics[1].is_accessible).toBe(true);
  });

  test("an admin sees every topic open and is reported as enrolled", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    const body = await (await get(`/courses/${f.course.id}`, admin())).json();
    expect(body.is_enrolled).toBe(true);
    expect(body.topics.map((t: any) => t.is_accessible)).toEqual([true, true]);
    expect(body.topics.every((t: any) => t.is_paywall_locked === false)).toBe(true);
  });

  /*
   * The plan gates. Before these, `is_enrolled` and the topic paywall read only
   * `course_enrollments` — which nothing but an admin can write — so somebody who had just
   * paid for Standard or Pro saw the same single free topic as somebody who had paid nothing.
   * Both paid tiers are sold as "barcha video kurslar", so both open every course.
   */
  test("a paid plan opens every topic without an enrollment row", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    await grantPlan(student.id, "BASIC");

    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    // No course_enrollments row exists — is_enrolled is the access answer, which is what all
    // three clients read it as, and what decides whether they show the "write to us" card.
    expect(body.is_enrolled).toBe(true);
    expect(body.topics.every((t: any) => t.is_paywall_locked === false)).toBe(true);
    // The homework ladder is untouched by paying: topic one's homework is still unfinished.
    expect(body.topics[1].is_accessible).toBe(false);
  });

  test("Pro opens the same topics Standard does", async () => {
    const f = await createFixture();
    await grantPlan(student.id, "PREMIUM");
    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(body.is_enrolled).toBe(true);
    expect(body.topics.map((t: any) => t.is_accessible)).toEqual([true, true]);
  });

  test("an open-ended paid plan counts — a null expires_at is 'never', not 'expired'", async () => {
    const f = await createFixture();
    await grantPlan(student.id, "PREMIUM", null);
    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(body.is_enrolled).toBe(true);
  });

  test("a lapsed or cancelled paid plan does not open the course", async () => {
    const f = await createFixture();

    await grantPlan(student.id, "PREMIUM", -1);
    const lapsed = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(lapsed.is_enrolled).toBe(false);
    expect(lapsed.topics[1]).toMatchObject({ is_accessible: false, is_paywall_locked: true });

    // Nothing in the API ever moves a row to EXPIRED, so the date above is the gate that
    // matters — but a cancelled row must not open the course either.
    await grantPlan(student.id, "PREMIUM", 30, "CANCELLED");
    const cancelled = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(cancelled.is_enrolled).toBe(false);
  });

  test("an unexpired FREE row opens nothing — the plan is half the predicate", async () => {
    const f = await createFixture();
    await grantPlan(student.id, "FREE", 30);
    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(body.is_enrolled).toBe(false);
    expect(body.topics[1].is_paywall_locked).toBe(true);
  });

  test("a group enrollment counts as enrollment", async () => {
    const f = await createFixture();
    const teacher = await createUser({ email: "grp-teacher@test.com", role: "TEACHER", subscription: false });
    const [group] = await db
      .insert(schema.teacher_groups)
      .values({ teacher_id: teacher.id, name: `Group ${MARK}`, is_active: true })
      .returning();
    await db
      .insert(schema.group_enrollments)
      .values({ group_id: group!.id, student_id: student.id, is_active: true });
    await db
      .insert(schema.group_course_links)
      .values({ group_id: group!.id, course_id: f.course.id, unlocked_lesson_count: 0 });

    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(body.is_enrolled).toBe(true);
  });

  test("each topic carries the pupil's best homework, floored, for the lock message", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);
    const qs = await createQuestions(3);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    const before = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(before.topics.map((t: any) => t.homework_best_pct)).toEqual([null, null]);

    await runHomework(f, f.topicOne.id, 2); // 2/3 = 66.7%: floored, and still short of 70
    const after = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(after.topics[0].homework_best_pct).toBe(66);
    expect(after.topics[1].is_accessible).toBe(false);

    // Nobody gates an admin, so there is nothing to explain and the field is not sent.
    const asAdmin = await (await get(`/courses/${f.course.id}`, admin())).json();
    expect(asAdmin.topics[0].homework_best_pct).toBeUndefined();
  });

  test("a group's 'Open up to' window opens a topic the 70% gate would keep shut, where the course says so", async () => {
    const f = await createFixture();
    await db.update(schema.courses).set({ window_skips_gate: true }).where(eq(schema.courses.id, f.course.id));
    const teacher = await createUser({ email: "grp-teacher@test.com", role: "TEACHER", subscription: false });
    const [group] = await db
      .insert(schema.teacher_groups)
      .values({ teacher_id: teacher.id, name: `Group ${MARK}`, is_active: true })
      .returning();
    await db
      .insert(schema.group_enrollments)
      .values({ group_id: group!.id, student_id: student.id, is_active: true });
    const qs = await createQuestions(4);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    // Topic one holds the first two published lessons (the draft does not count), so a window
    // of two stops before topic two and its homework gate still applies...
    await db
      .insert(schema.group_course_links)
      .values({ group_id: group!.id, course_id: f.course.id, unlocked_lesson_count: 2 });
    const short = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(short.topics[1]).toMatchObject({ is_accessible: false, is_paywall_locked: false });

    // ...and a window of three reaches Lesson C: the teacher opened it, so it is open.
    await db
      .update(schema.group_course_links)
      .set({ unlocked_lesson_count: 3 })
      .where(
        and(
          eq(schema.group_course_links.group_id, group!.id),
          eq(schema.group_course_links.course_id, f.course.id),
        ),
      );
    const long = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(long.topics[1].is_accessible).toBe(true);

    // A course that keeps the gate (the default, Math): the same window opens nothing past it.
    await db.update(schema.courses).set({ window_skips_gate: false }).where(eq(schema.courses.id, f.course.id));
    const kept = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(kept.topics[1]).toMatchObject({ is_accessible: false, opened_below_pass: false });
  });

  test("a pupil's own 'Open up to' opens a topic past the 70% gate, and says so", async () => {
    const f = await createFixture();
    await db.update(schema.courses).set({ window_skips_gate: true }).where(eq(schema.courses.id, f.course.id));
    const teacher = await createUser({ email: "grp-teacher@test.com", role: "TEACHER", subscription: false });
    const [group] = await db
      .insert(schema.teacher_groups)
      .values({ teacher_id: teacher.id, name: `Group ${MARK}`, is_active: true })
      .returning();
    await db
      .insert(schema.group_enrollments)
      .values({ group_id: group!.id, student_id: student.id, is_active: true });
    await db
      .insert(schema.group_course_links)
      .values({ group_id: group!.id, course_id: f.course.id, unlocked_lesson_count: 0 });
    const qs = await createQuestions(4);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    await runHomework(f, f.topicOne.id, 1); // 25%

    const shut = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(shut.topics[1]).toMatchObject({ is_accessible: false, opened_below_pass: false });

    // Opened for this pupil alone, past Lesson C: in, flagged as under 70% on the homework before.
    await db
      .insert(schema.group_student_unlocks)
      .values({ group_id: group!.id, student_id: student.id, course_id: f.course.id, unlocked_lesson_count: 3 });
    const open = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(open.topics[0].opened_below_pass).toBe(false);
    expect(open.topics[1]).toMatchObject({ is_accessible: true, opened_below_pass: true });

    // Once the pupil gets 70% the gate opens it by itself: no flag.
    await runHomework(f, f.topicOne.id, 3); // 75%
    const passed = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(passed.topics[1]).toMatchObject({ is_accessible: true, opened_below_pass: false });

    // Another pupil of the same group follows the group, which opened nothing.
    const other = await createUser({ email: "grp-other@test.com", role: "STUDENT", subscription: false });
    await db
      .insert(schema.group_enrollments)
      .values({ group_id: group!.id, student_id: other.id, is_active: true });
    const otherToken = await tokenFor(other);
    await runHomework(f, f.topicOne.id, 1, otherToken);
    const theirs = await (
      await get(`/courses/${f.course.id}`, { headers: authHeaders(otherToken) })
    ).json();
    expect(theirs.topics[1]).toMatchObject({ is_accessible: false, opened_below_pass: false });
  });
});

// ---------------------------------------------------------------------------------------------
// GET /courses/{course_id}/topics/{topic_id}
// ---------------------------------------------------------------------------------------------

describe("GET /courses/{course_id}/topics/{topic_id}", () => {
  test("404 when the topic belongs to another course", async () => {
    const f = await createFixture();
    const other = await createCourse("Other");
    const res = await get(`/courses/${other.id}/topics/${f.topicOne.id}`, asStudent());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Topic not found" });
  });

  test("422 names every bad path param at once", async () => {
    const res = await get("/courses/x/topics/y", asStudent());
    expect(res.status).toBe(422);
    const { detail } = await res.json();
    expect(detail.map((d: any) => d.loc)).toEqual([
      ["path", "course_id"],
      ["path", "topic_id"],
    ]);
  });

  test("lesson_count here counts published lessons only", async () => {
    const f = await createFixture();
    const body = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(body.lesson_count).toBe(2);
    expect(body.lessons.map((l: any) => l.title)).toEqual(["Lesson A", "Lesson B"]);
    expect(body.pool_count).toBe(0);
    // The paywall ladder is not applied here: these two stay at their schema defaults.
    expect(body.is_accessible).toBe(true);
    expect(body.is_paywall_locked).toBe(false);
  });

  test("an unenrolled student gets one free lesson and the rest locked", async () => {
    const f = await createFixture();
    const body = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(body.lessons.map((l: any) => [l.is_locked, l.is_accessible])).toEqual([
      [false, true],
      [true, false],
    ]);
  });

  test("an enrolled student gets every lesson", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);
    const body = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(body.lessons.every((l: any) => l.is_locked === false)).toBe(true);
  });

  test("a paid plan unlocks every lesson", async () => {
    const f = await createFixture();
    await grantPlan(student.id, "BASIC");
    const body = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(body.lessons.every((l: any) => l.is_locked === false)).toBe(true);
  });

  test("a lapsed paid plan is back to one free lesson", async () => {
    const f = await createFixture();
    await grantPlan(student.id, "PREMIUM", -1);
    const body = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(body.lessons.map((l: any) => l.is_locked)).toEqual([false, true]);
  });

  test("is_completed follows lesson_completions", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);
    await db
      .insert(schema.lesson_completions)
      .values({ user_id: student.id, lesson_id: f.lessonB.id, completed_at: now() });

    const body = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(body.lessons.map((l: any) => l.is_completed)).toEqual([false, true]);
  });

  test("a group's unlocked_lesson_count locks by flat position across the course", async () => {
    const f = await createFixture();
    const teacher = await createUser({ email: "grp-teacher@test.com", role: "TEACHER", subscription: false });
    const [group] = await db
      .insert(schema.teacher_groups)
      .values({ teacher_id: teacher.id, name: `Group ${MARK}`, is_active: true })
      .returning();
    await db
      .insert(schema.group_enrollments)
      .values({ group_id: group!.id, student_id: student.id, is_active: true });
    // Three published lessons in the course; unlock the first three... minus one.
    await db
      .insert(schema.group_course_links)
      .values({ group_id: group!.id, course_id: f.course.id, unlocked_lesson_count: 2 });

    const one = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(one.lessons.map((l: any) => l.is_locked)).toEqual([false, false]);

    // Topic two's only lesson sits at flat position 3 — one past the allowance.
    const two = await (await get(topicPath(f, f.topicTwo.id), asStudent())).json();
    expect(two.lessons.map((l: any) => l.is_locked)).toEqual([true]);

    // A pupil can be in a teacher's class AND a subscriber. The allowance is a teacher
    // handing out lessons a few at a time; a paid plan is the whole course, so it must not
    // be capped down to the class's count.
    await grantPlan(student.id, "PREMIUM");
    const paid = await (await get(topicPath(f, f.topicTwo.id), asStudent())).json();
    expect(paid.lessons.map((l: any) => l.is_locked)).toEqual([false]);
  });

  test("a pupil's own count widens the group's cap, and adds none where the group sets none", async () => {
    const f = await createFixture();
    const teacher = await createUser({ email: "grp-teacher@test.com", role: "TEACHER", subscription: false });
    const [group] = await db
      .insert(schema.teacher_groups)
      .values({ teacher_id: teacher.id, name: `Group ${MARK}`, is_active: true })
      .returning();
    await db
      .insert(schema.group_enrollments)
      .values({ group_id: group!.id, student_id: student.id, is_active: true });
    const linkWhere = and(
      eq(schema.group_course_links.group_id, group!.id),
      eq(schema.group_course_links.course_id, f.course.id),
    );
    await db
      .insert(schema.group_course_links)
      .values({ group_id: group!.id, course_id: f.course.id, unlocked_lesson_count: 2 });

    // The group stops at two; this pupil was given three, so Lesson C is theirs.
    await db
      .insert(schema.group_student_unlocks)
      .values({ group_id: group!.id, student_id: student.id, course_id: f.course.id, unlocked_lesson_count: 3 });
    const two = await (await get(topicPath(f, f.topicTwo.id), asStudent())).json();
    expect(two.lessons.map((l: any) => l.is_locked)).toEqual([false]);

    // A group at 0 caps nothing; an own count of one must not start capping at one.
    await db.update(schema.group_course_links).set({ unlocked_lesson_count: 0 }).where(linkWhere);
    await db
      .update(schema.group_student_unlocks)
      .set({ unlocked_lesson_count: 1 })
      .where(eq(schema.group_student_unlocks.student_id, student.id));
    const one = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(one.lessons.map((l: any) => l.is_locked)).toEqual([false, false]);
  });
});

// ---------------------------------------------------------------------------------------------
// POST .../lessons/{lesson_id}/complete
// ---------------------------------------------------------------------------------------------

describe("POST .../lessons/{lesson_id}/complete", () => {
  const completePath = (f: Fixture, lessonId: number) =>
    `${topicPath(f, f.topicOne.id)}/lessons/${lessonId}/complete`;

  test("awards ten coins the first time and nothing after", async () => {
    const f = await createFixture();

    const first = await post(completePath(f, f.lessonA.id), asStudent());
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body.points_earned).toBe(10);
    // A bare dict, so the datetime goes out as isoformat() — "+00:00", not "Z".
    expect(body.completed_at).toMatch(/\+00:00$/);

    const again = await post(completePath(f, f.lessonA.id), asStudent());
    expect(await again.json()).toEqual({ completed_at: body.completed_at, points_earned: 0 });

    const after = await db.query.users.findFirst({ where: eq(schema.users.id, student.id) });
    expect(after!.total_points).toBe(10);
    expect(after!.level).toBe(1);
  });

  test("level is capped at fifty", async () => {
    const f = await createFixture();
    await db.update(schema.users).set({ total_points: 9999 }).where(eq(schema.users.id, student.id));
    await post(completePath(f, f.lessonA.id), asStudent());
    const after = await db.query.users.findFirst({ where: eq(schema.users.id, student.id) });
    expect(after!.total_points).toBe(10009);
    expect(after!.level).toBe(50);
  });

  test("the course and topic in the path are ignored entirely", async () => {
    const f = await createFixture();
    const other = await createCourse("Other");
    // A lesson from topic one, completed through a URL naming another course and topic two.
    const res = await post(
      `/courses/${other.id}/topics/${f.topicTwo.id}/lessons/${f.lessonA.id}/complete`,
      asStudent(),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).points_earned).toBe(10);
  });

  test("an unknown lesson is an unhandled foreign key violation, not a 404", async () => {
    const f = await createFixture();
    const res = await post(completePath(f, 99999999), asStudent());
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toStartWith("text/plain");
    // The failed insert must not have paid out.
    const after = await db.query.users.findFirst({ where: eq(schema.users.id, student.id) });
    expect(after!.total_points).toBe(0);
  });
});

// ---------------------------------------------------------------------------------------------
// POST .../homework/start
// ---------------------------------------------------------------------------------------------

describe("POST .../homework/start", () => {
  test("400 when the pool is empty", async () => {
    const f = await createFixture();
    const res = await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent());
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      detail: "No questions in homework pool for this topic",
    });
  });

  test("samples at most twenty questions", async () => {
    const f = await createFixture();
    const qs = await createQuestions(25);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    const body = await (await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())).json();
    expect(body.total).toBe(20);
    expect(body.topic_id).toBe(f.topicOne.id);
    expect(new Set(body.question_ids).size).toBe(20);

    const attempt = await db.query.homework_attempts.findFirst({
      where: eq(schema.homework_attempts.id, body.attempt_id),
    });
    expect(attempt!.question_ids_used).toEqual(body.question_ids);
    expect(attempt!.completed_at).toBeNull();
  });

  test("blank questions are excluded from the selection", async () => {
    const f = await createFixture();
    const good = (await createQuestions(5)).map((q) => q.id);
    const blank = (await createQuestions(5, { question_text: "", options: null })).map((q) => q.id);
    await addToPool(f.topicOne.id, [...good, ...blank]);

    const res = await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total).toBe(5);
    expect(new Set(body.question_ids)).toEqual(new Set(good));
  });

  test("an all-blank pool is a 400, not a blank homework", async () => {
    const f = await createFixture();
    const blank = (await createQuestions(5, { question_text: "", options: null })).map((q) => q.id);
    await addToPool(f.topicOne.id, blank);

    const res = await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent());
    expect(res.status).toBe(400);
    expect((await res.json()).detail.toLowerCase()).toContain("no questions");
  });

  test("403 past the free window, 404 for a topic of another course", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicTwo.id, qs.map((q) => q.id));

    const blocked = await post(`${topicPath(f, f.topicTwo.id)}/homework/start`, asStudent());
    expect(blocked.status).toBe(403);
    expect(await blocked.json()).toEqual({ detail: "Not enrolled in this course" });

    const other = await createCourse("Other");
    const missing = await post(
      `/courses/${other.id}/topics/${f.topicTwo.id}/homework/start`,
      asStudent(),
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ detail: "Topic not found" });
  });

  test("a paid plan starts homework past the free window", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicTwo.id, qs.map((q) => q.id));
    await grantPlan(student.id, "BASIC");

    const res = await post(`${topicPath(f, f.topicTwo.id)}/homework/start`, asStudent());
    expect(res.status).toBe(200);
  });

  test("a lapsed paid plan is still 403 past the free window", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicTwo.id, qs.map((q) => q.id));
    await grantPlan(student.id, "PREMIUM", -1);

    const res = await post(`${topicPath(f, f.topicTwo.id)}/homework/start`, asStudent());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Not enrolled in this course" });
  });

  test("an admin starts homework on any topic without enrolling", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicTwo.id, qs.map((q) => q.id));
    const res = await post(`${topicPath(f, f.topicTwo.id)}/homework/start`, admin());
    expect(res.status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------
// GET .../homework/{attempt_id}/questions
// ---------------------------------------------------------------------------------------------

describe("GET .../homework/{attempt_id}/questions", () => {
  test("follows the stored order and carries the passage text", async () => {
    const f = await createFixture();
    const [passage] = await db
      .insert(schema.passages)
      .values({ content: `A short passage ${MARK}`, created_at: now(), updated_at: now() })
      .returning();
    const qs = await createQuestions(3, { passage_id: passage!.id });
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    const started = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())
    ).json();

    const res = await get(
      `${topicPath(f, f.topicOne.id)}/homework/${started.attempt_id}/questions`,
      asStudent(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((q: any) => q.id)).toEqual(started.question_ids);
    expect(body[0]).toEqual({
      id: started.question_ids[0],
      question_text: expect.stringContaining("What is 2+2?"),
      question_type: "multiple_choice_math",
      options: GOOD_OPTIONS,
      question_image_url: null,
      passage: { text: `A short passage ${MARK}` },
    });
  });

  test("404 for someone else's attempt", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    const started = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())
    ).json();

    const res = await get(
      `${topicPath(f, f.topicOne.id)}/homework/${started.attempt_id}/questions`,
      admin(),
    );
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Attempt not found" });
  });

  test("a question deleted since the attempt started drops out of the list", async () => {
    const f = await createFixture();
    const qs = await createQuestions(3);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    const started = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())
    ).json();

    await db.delete(schema.questions).where(eq(schema.questions.id, started.question_ids[0]));
    const body = await (
      await get(`${topicPath(f, f.topicOne.id)}/homework/${started.attempt_id}/questions`, asStudent())
    ).json();
    expect(body.map((q: any) => q.id)).toEqual(started.question_ids.slice(1));
  });
});

// ---------------------------------------------------------------------------------------------
// POST .../homework/{attempt_id}/submit
// ---------------------------------------------------------------------------------------------

describe("POST .../homework/{attempt_id}/submit", () => {
  test("scores, completes every published lesson, and refuses a second submit", async () => {
    const f = await createFixture();
    const qs = await createQuestions(4);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    const { attemptId, submitted } = await runHomework(f, f.topicOne.id, 3);
    expect(submitted).toEqual({
      attempt_id: attemptId,
      score_correct: 3,
      score_total: 4,
      percentage: 75,
    });

    // Finishing the homework marks the topic's published lessons complete — not the draft.
    const completions = await db
      .select()
      .from(schema.lesson_completions)
      .where(eq(schema.lesson_completions.user_id, student.id));
    expect(new Set(completions.map((c) => c.lesson_id))).toEqual(
      new Set([f.lessonA.id, f.lessonB.id]),
    );

    const again = await post(`${topicPath(f, f.topicOne.id)}/homework/${attemptId}/submit`, {
      ...asStudent(),
      json: { answers: [] },
    });
    expect(again.status).toBe(404);
    expect(await again.json()).toEqual({ detail: "Attempt not found or already submitted" });
  });

  test("an already-complete lesson is not completed twice", async () => {
    const f = await createFixture();
    await db
      .insert(schema.lesson_completions)
      .values({ user_id: student.id, lesson_id: f.lessonA.id, completed_at: now() });
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    await runHomework(f, f.topicOne.id, 2);
    const completions = await db
      .select()
      .from(schema.lesson_completions)
      .where(eq(schema.lesson_completions.user_id, student.id));
    expect(completions.length).toBe(2);
  });

  test("an answer matching the option's text counts, for older imports", async () => {
    const f = await createFixture();
    // correct_answer holds the option *text*, not its id — the fallback path.
    const [q] = await createQuestions(1, { correct_answer: ["1"] });
    await addToPool(f.topicOne.id, [q!.id]);

    const started = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())
    ).json();
    const res = await post(
      `${topicPath(f, f.topicOne.id)}/homework/${started.attempt_id}/submit`,
      { ...asStudent(), json: { answers: [{ question_id: q!.id, answer: "A" }] } },
    );
    expect((await res.json()).score_correct).toBe(1);
  });

  test("an unanswered question is neither right nor wrong but still counts", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    const started = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())
    ).json();
    const body = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/${started.attempt_id}/submit`, {
        ...asStudent(),
        json: {
          answers: [
            { question_id: started.question_ids[0], answer: "A" },
            { question_id: started.question_ids[1], answer: null },
          ],
        },
      })
    ).json();
    expect(body).toMatchObject({ score_correct: 1, score_total: 2, percentage: 50 });
  });

  test("an answer whose question is gone writes no row but still counts in the total", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    const started = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())
    ).json();
    const body = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/${started.attempt_id}/submit`, {
        ...asStudent(),
        json: {
          answers: [
            { question_id: started.question_ids[0], answer: "A" },
            { question_id: 99999999, answer: "A" },
          ],
        },
      })
    ).json();
    expect(body).toMatchObject({ score_correct: 1, score_total: 2, percentage: 50 });

    const rows = await db
      .select()
      .from(schema.homework_answers)
      .where(eq(schema.homework_answers.attempt_id, started.attempt_id));
    expect(rows.length).toBe(1);
  });

  test("an empty answer list scores zero out of zero", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    const started = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())
    ).json();

    const body = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/${started.attempt_id}/submit`, {
        ...asStudent(),
        json: { answers: [] },
      })
    ).json();
    expect(body).toMatchObject({ score_correct: 0, score_total: 0, percentage: 0 });
  });

  test("the topic in the path must match the attempt's", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    const started = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())
    ).json();

    const res = await post(
      `${topicPath(f, f.topicTwo.id)}/homework/${started.attempt_id}/submit`,
      { ...asStudent(), json: { answers: [] } },
    );
    expect(res.status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------
// GET .../homework/attempts and .../review
// ---------------------------------------------------------------------------------------------

describe("GET .../homework/attempts", () => {
  test("counts wrong and unanswered separately and reports a pass", async () => {
    const f = await createFixture();
    const qs = await createQuestions(4);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));

    const started = await (
      await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent())
    ).json();
    await post(`${topicPath(f, f.topicOne.id)}/homework/${started.attempt_id}/submit`, {
      ...asStudent(),
      json: {
        answers: [
          { question_id: started.question_ids[0], answer: "A" },
          { question_id: started.question_ids[1], answer: "A" },
          { question_id: started.question_ids[2], answer: "B" },
          { question_id: started.question_ids[3], answer: null },
        ],
      },
    });

    const body = await (
      await get(`${topicPath(f, f.topicOne.id)}/homework/attempts`, asStudent())
    ).json();
    expect(body.length).toBe(1);
    expect(body[0]).toEqual({
      attempt_id: started.attempt_id,
      score_correct: 2,
      score_total: 4,
      score_wrong: 1,
      score_unanswered: 1,
      percentage: 50,
      time_spent_seconds: expect.any(Number),
      completed_at: expect.stringMatching(/Z$/),
      passed: false,
    });
    expect(body[0].time_spent_seconds).toBeGreaterThanOrEqual(0);
  });

  test("an unfinished attempt is not listed", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent());

    const body = await (
      await get(`${topicPath(f, f.topicOne.id)}/homework/attempts`, asStudent())
    ).json();
    expect(body).toEqual([]);
  });
});

describe("GET .../homework/{attempt_id}/review", () => {
  test("echoes the path's topic and lists every answer with its key", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    const { attemptId, started } = await runHomework(f, f.topicOne.id, 1);

    const res = await get(
      `${topicPath(f, f.topicOne.id)}/homework/${attemptId}/review`,
      asStudent(),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      attempt_id: attemptId,
      topic_id: f.topicOne.id,
      score_correct: 1,
      score_total: 2,
      percentage: 50,
    });
    expect(body.completed_at).toMatch(/Z$/);
    expect(body.answers.map((a: any) => a.question_id)).toEqual(started.question_ids);
    expect(body.answers[0]).toEqual({
      question_id: started.question_ids[0],
      user_answer: "A",
      is_correct: true,
      correct_answer: ["A"],
      question_text: expect.stringContaining("What is 2+2?"),
      question_image_url: null,
      options: GOOD_OPTIONS,
      question_type: "multiple_choice_math",
      explanation: "Because it is.",
    });
  });

  test("the topic is never checked, so a wrong one is echoed back unchanged", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    const { attemptId } = await runHomework(f, f.topicOne.id, 2);

    const body = await (
      await get(`${topicPath(f, f.topicTwo.id)}/homework/${attemptId}/review`, asStudent())
    ).json();
    expect(body.topic_id).toBe(f.topicTwo.id);
    expect(body.attempt_id).toBe(attemptId);
  });

  test("404 for someone else's attempt", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    const { attemptId } = await runHomework(f, f.topicOne.id, 2);

    const res = await get(`${topicPath(f, f.topicOne.id)}/homework/${attemptId}/review`, admin());
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Attempt not found" });
  });
});

// ---------------------------------------------------------------------------------------------
// Admin: courses, topics, lessons
// ---------------------------------------------------------------------------------------------

describe("admin course CRUD", () => {
  test("POST creates with the brand navy default", async () => {
    const res = await post("/courses", { ...admin(), json: { title: `Fresh ${MARK}` } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      id: expect.any(Number),
      title: `Fresh ${MARK}`,
      description: null,
      cover_color: "#00356B",
      cover_image_url: null,
      order_index: 0,
      is_published: true,
      is_mock_course: false,
      is_book_course: false,
      coming_soon: false,
      topic_count: 0,
      unit_test_every: 5,
      window_skips_gate: false,
      show_in_app: true,
    });
  });

  test("POST 403 for a student, 422 without a title", async () => {
    expect((await post("/courses", { ...asStudent(), json: { title: "x" } })).status).toBe(403);
    const res = await post("/courses", { ...admin(), json: {} });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["body", "title"]);
  });

  test("PATCH ignores nulls and leaves updated_at alone on an empty patch", async () => {
    const f = await createFixture();
    const before = await db.query.courses.findFirst({ where: eq(schema.courses.id, f.course.id) });

    const nulls = await patch(`/courses/${f.course.id}`, {
      ...admin(),
      json: { title: null, description: null },
    });
    expect((await nulls.json()).title).toBe(`Algebra Course ${MARK}`);
    const untouched = await db.query.courses.findFirst({ where: eq(schema.courses.id, f.course.id) });
    expect(untouched!.updated_at).toBe(before!.updated_at);

    const res = await patch(`/courses/${f.course.id}`, {
      ...admin(),
      json: { title: `Renamed ${MARK}`, is_published: false },
    });
    expect(await res.json()).toMatchObject({
      title: `Renamed ${MARK}`,
      is_published: false,
      topic_count: 2,
    });
  });

  // "Coming soon" is deliberately *not* unpublishing: the course keeps showing up in the
  // student list, and the web client is the thing that blurs it.
  test("PATCH coming_soon keeps the course in the student listing", async () => {
    const f = await createFixture();
    const res = await patch(`/courses/${f.course.id}`, {
      ...admin(),
      json: { coming_soon: true },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ coming_soon: true, is_published: true });

    const row = mine(await (await get("/courses", asStudent())).json()).find(
      (c) => c.id === f.course.id,
    );
    expect(row!.coming_soon).toBe(true);

    const off = await patch(`/courses/${f.course.id}`, { ...admin(), json: { coming_soon: false } });
    expect(await off.json()).toMatchObject({ coming_soon: false });
  });

  test("PATCH 404, DELETE 204 then 404", async () => {
    const f = await createFixture();
    expect((await patch("/courses/99999999", { ...admin(), json: { title: "x" } })).status).toBe(404);

    const gone = await del(`/courses/${f.course.id}`, admin());
    expect(gone.status).toBe(204);
    expect(gone.headers.get("content-type")).toBe("application/json");
    expect(await gone.text()).toBe("");
    expect((await del(`/courses/${f.course.id}`, admin())).status).toBe(404);
  });
});

describe("admin topic and lesson CRUD", () => {
  test("topics: create 201, patch, delete, and 404s", async () => {
    const f = await createFixture();
    const created = await post(`/courses/${f.course.id}/topics`, {
      ...admin(),
      json: { title: "Topic Three", order_index: 2 },
    });
    expect(created.status).toBe(201);
    const topic = await created.json();
    expect(topic).toEqual({
      id: expect.any(Number),
      course_id: f.course.id,
      title: "Topic Three",
      description: null,
      order_index: 2,
      lesson_count: 0,
      pool_count: 0,
      is_accessible: true,
      is_paywall_locked: false,
    });

    const patched = await patch(`/courses/${f.course.id}/topics/${f.topicOne.id}`, {
      ...admin(),
      json: { title: "Renamed", order_index: null },
    });
    expect(await patched.json()).toMatchObject({
      title: "Renamed",
      order_index: 0,
      lesson_count: 3,
    });

    expect((await del(`/courses/${f.course.id}/topics/${topic.id}`, admin())).status).toBe(204);
    expect((await del(`/courses/${f.course.id}/topics/${topic.id}`, admin())).status).toBe(404);
    expect(
      (await post("/courses/99999999/topics", { ...admin(), json: { title: "x" } })).status,
    ).toBe(404);
  });

  test("lessons: create 201 with the three schema-default flags", async () => {
    const f = await createFixture();
    const res = await post(`${topicPath(f, f.topicOne.id)}/lessons`, {
      ...admin(),
      json: { title: "Lesson D", video_url: "https://v/1", order_index: 3 },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      id: expect.any(Number),
      topic_id: f.topicOne.id,
      title: "Lesson D",
      video_url: "https://v/1",
      description: null,
      duration_minutes: null,
      order_index: 3,
      is_published: true,
      is_locked: false,
      is_completed: false,
      is_accessible: true,
    });
  });

  test("lessons: the course id in the path is never checked", async () => {
    const f = await createFixture();
    const other = await createCourse("Other");
    const res = await patch(
      `/courses/${other.id}/topics/${f.topicOne.id}/lessons/${f.lessonA.id}`,
      { ...admin(), json: { title: "Through the wrong course" } },
    );
    expect(res.status).toBe(200);
    expect((await res.json()).title).toBe("Through the wrong course");
  });

  test("lessons: 404 through the wrong topic, 204 on delete", async () => {
    const f = await createFixture();
    expect(
      (
        await patch(`${topicPath(f, f.topicTwo.id)}/lessons/${f.lessonA.id}`, {
          ...admin(),
          json: { title: "x" },
        })
      ).status,
    ).toBe(404);
    expect((await del(`${topicPath(f, f.topicOne.id)}/lessons/${f.lessonA.id}`, admin())).status).toBe(204);
    expect((await del(`${topicPath(f, f.topicOne.id)}/lessons/${f.lessonA.id}`, admin())).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------
// Admin: the homework pool
// ---------------------------------------------------------------------------------------------

describe("homework pool", () => {
  test("POST 201, duplicate 400, unknown question 404", async () => {
    const f = await createFixture();
    const [q] = await createQuestions(1);

    const res = await post(`${topicPath(f, f.topicOne.id)}/pool`, {
      ...admin(),
      json: { question_id: q!.id },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ message: "Added to pool", question_id: q!.id });

    const dup = await post(`${topicPath(f, f.topicOne.id)}/pool`, {
      ...admin(),
      json: { question_id: q!.id },
    });
    expect(dup.status).toBe(400);
    expect(await dup.json()).toEqual({ detail: "Question already in pool" });

    const missing = await post(`${topicPath(f, f.topicOne.id)}/pool`, {
      ...admin(),
      json: { question_id: 99999999 },
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ detail: "Question not found" });
  });

  test("GET cuts the stem to a hundred characters, ordered by question id", async () => {
    const f = await createFixture();
    const qs = await createQuestions(3, { question_text: "x".repeat(250) });
    await addToPool(f.topicOne.id, [qs[2]!.id, qs[0]!.id, qs[1]!.id]);

    const body = await (await get(`${topicPath(f, f.topicOne.id)}/pool`, admin())).json();
    expect(body.map((r: any) => r.question_id)).toEqual(qs.map((q) => q.id));
    expect(body[0].question_text).toBe("x".repeat(100));
  });

  test("POST /pool/bulk counts added, skipped and missing — and dedupes within one request", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, [qs[0]!.id]);

    const res = await post(`${topicPath(f, f.topicOne.id)}/pool/bulk`, {
      ...admin(),
      json: { question_ids: [qs[0]!.id, qs[1]!.id, qs[1]!.id, 99999999] },
    });
    expect(res.status).toBe(201);
    // qs[0] already there; qs[1] added then skipped on its repeat; the last one does not exist.
    expect(await res.json()).toEqual({ added: 1, skipped: 2, not_found: 1 });
  });

  test("DELETE 204 then 404", async () => {
    const f = await createFixture();
    const [q] = await createQuestions(1);
    await addToPool(f.topicOne.id, [q!.id]);

    expect((await del(`${topicPath(f, f.topicOne.id)}/pool/${q!.id}`, admin())).status).toBe(204);
    const gone = await del(`${topicPath(f, f.topicOne.id)}/pool/${q!.id}`, admin());
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ detail: "Question not in pool" });
  });

  test("403 for a student on every pool route", async () => {
    const f = await createFixture();
    expect((await get(`${topicPath(f, f.topicOne.id)}/pool`, asStudent())).status).toBe(403);
    expect(
      (await post(`${topicPath(f, f.topicOne.id)}/pool`, { ...asStudent(), json: { question_id: 1 } }))
        .status,
    ).toBe(403);
    expect((await del(`${topicPath(f, f.topicOne.id)}/pool/1`, asStudent())).status).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------
// Admin: the AI question import
// ---------------------------------------------------------------------------------------------

describe("POST .../questions/import", () => {
  const item = (overrides: Record<string, unknown> = {}) => ({
    question_text: "What is 2+2?",
    question_type: "multiple_choice",
    options: GOOD_OPTIONS,
    correct_answer: ["A"],
    difficulty: "hard",
    domain: "algebra",
    explanation: "Four.",
    ...overrides,
  });

  test("creates the questions, pools them, and shuffles the answer key with the options", async () => {
    const f = await createFixture();
    const res = await post(`${topicPath(f, f.topicOne.id)}/questions/import`, {
      ...admin(),
      json: { questions: [item(), item({ question_text: "And 3+3?" })] },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      created: 2,
      added_to_pool: 2,
      errors: [],
      with_images: 0,
    });

    const pooled = await db
      .select()
      .from(schema.homework_pool)
      .where(eq(schema.homework_pool.topic_id, f.topicOne.id));
    expect(pooled.length).toBe(2);

    const rows = await db
      .select()
      .from(schema.questions)
      .where(eq(schema.questions.id, pooled[0]!.question_id));
    const q = rows[0]!;
    expect(q.difficulty).toBe("HARD");
    expect(q.domain).toBe("ALGEBRA");
    expect(q.question_type).toBe("MULTIPLE_CHOICE");
    // Shuffled, so the key moved with its option — but the pairing must have survived.
    const opts = q.options as { id: string; text: string }[];
    expect(opts.map((o) => o.id)).toEqual(["A", "B", "C", "D"]);
    const keyed = opts.find((o) => o.id === (q.correct_answer as string[])[0])!;
    expect(keyed.text).toBe("1");
  });

  test("a grid-in keeps its numeric key and stores [] for its missing options", async () => {
    const f = await createFixture();
    await post(`${topicPath(f, f.topicOne.id)}/questions/import`, {
      ...admin(),
      json: {
        questions: [
          item({
            question_type: "student_produced_response",
            options: null,
            correct_answer: ["7"],
          }),
        ],
      },
    });
    const [pooled] = await db
      .select()
      .from(schema.homework_pool)
      .where(eq(schema.homework_pool.topic_id, f.topicOne.id));
    const [q] = await db
      .select()
      .from(schema.questions)
      .where(eq(schema.questions.id, pooled!.question_id));
    expect(q!.options).toEqual([]);
    expect(q!.correct_answer).toEqual(["7"]);
  });

  test("an unknown question_type is one bad row, not a 422", async () => {
    const f = await createFixture();
    const body = await (
      await post(`${topicPath(f, f.topicOne.id)}/questions/import`, {
        ...admin(),
        json: { questions: [item({ question_type: "essay" }), item()] },
      })
    ).json();
    expect(body).toEqual({
      created: 1,
      added_to_pool: 1,
      errors: ["Q1: unknown question_type 'essay'"],
      with_images: 0,
    });
  });

  test("an unknown difficulty falls back to medium and an unknown domain to null", async () => {
    const f = await createFixture();
    await post(`${topicPath(f, f.topicOne.id)}/questions/import`, {
      ...admin(),
      json: { questions: [item({ difficulty: "impossible", domain: "astrology" })] },
    });
    const [pooled] = await db
      .select()
      .from(schema.homework_pool)
      .where(eq(schema.homework_pool.topic_id, f.topicOne.id));
    const [q] = await db
      .select()
      .from(schema.questions)
      .where(eq(schema.questions.id, pooled!.question_id));
    expect(q!.difficulty).toBe("MEDIUM");
    expect(q!.domain).toBeNull();
  });

  test("one passage is shared by every item that repeats its text", async () => {
    const f = await createFixture();
    const passage_text = `  Shared passage ${MARK}  `;
    await post(`${topicPath(f, f.topicOne.id)}/questions/import`, {
      ...admin(),
      json: { questions: [item({ passage_text }), item({ passage_text })] },
    });

    const pooled = await db
      .select()
      .from(schema.homework_pool)
      .where(eq(schema.homework_pool.topic_id, f.topicOne.id));
    const rows = await db
      .select()
      .from(schema.questions)
      .where(eq(schema.questions.module_id, (
        await db.select().from(schema.questions).where(eq(schema.questions.id, pooled[0]!.question_id))
      )[0]!.module_id));
    const passageIds = new Set(rows.map((r) => r.passage_id));
    expect(passageIds.size).toBe(1);
    expect([...passageIds][0]).not.toBeNull();

    const [passage] = await db
      .select()
      .from(schema.passages)
      .where(eq(schema.passages.id, rows[0]!.passage_id!));
    expect(passage!.content).toBe(`Shared passage ${MARK}`);
  });

  test("an empty list is a 201 with one error and no hidden test", async () => {
    const f = await createFixture();
    const res = await post(`${topicPath(f, f.topicOne.id)}/questions/import`, {
      ...admin(),
      json: { questions: [] },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      created: 0,
      added_to_pool: 0,
      errors: ["No questions provided"],
      with_images: 0,
    });
    const hidden = await db
      .select()
      .from(schema.tests)
      .where(like(schema.tests.title, "__import_c%__"));
    expect(hidden.length).toBe(0);
  });

  test("404 for a topic of another course, 403 for a student", async () => {
    const f = await createFixture();
    const other = await createCourse("Other");
    expect(
      (
        await post(`/courses/${other.id}/topics/${f.topicOne.id}/questions/import`, {
          ...admin(),
          json: { questions: [] },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await post(`${topicPath(f, f.topicOne.id)}/questions/import`, {
          ...asStudent(),
          json: { questions: [] },
        })
      ).status,
    ).toBe(403);
  });
});

// `POST .../import-pdf` is not this module's route: it renders PDF pages with PyMuPDF, so it
// is forwarded to the OCR sidecar (api/src/modules/ocr/routes.ts). Its behaviour — forwarded on
// POST, 405 on anything else, and never shadowing the ported course routes around it — is
// covered in test/ocr.test.ts, which stands up a stub sidecar to answer it.

// ---------------------------------------------------------------------------------------------
// Admin: enrollments and progress
// ---------------------------------------------------------------------------------------------

describe("enrollments", () => {
  test("POST 201, duplicate 400, DELETE 204 then 404", async () => {
    const f = await createFixture();
    const res = await post(`/courses/${f.course.id}/enroll`, {
      ...admin(),
      json: { user_id: student.id },
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      message: "Enrolled",
      user_id: student.id,
      course_id: f.course.id,
    });

    const row = await db.query.course_enrollments.findFirst({
      where: and(
        eq(schema.course_enrollments.user_id, student.id),
        eq(schema.course_enrollments.course_id, f.course.id),
      ),
    });
    expect(row!.enrolled_by_admin_id).toBe(admin_.id);

    const dup = await post(`/courses/${f.course.id}/enroll`, {
      ...admin(),
      json: { user_id: student.id },
    });
    expect(dup.status).toBe(400);
    expect(await dup.json()).toEqual({ detail: "User already enrolled" });

    expect((await del(`/courses/${f.course.id}/enroll/${student.id}`, admin())).status).toBe(204);
    const gone = await del(`/courses/${f.course.id}/enroll/${student.id}`, admin());
    expect(gone.status).toBe(404);
    expect(await gone.json()).toEqual({ detail: "Enrollment not found" });
  });

  test("an unknown user is an unhandled foreign key violation", async () => {
    const f = await createFixture();
    const res = await post(`/courses/${f.course.id}/enroll`, {
      ...admin(),
      json: { user_id: 99999999 },
    });
    expect(res.status).toBe(500);
  });

  test("GET /enrollments is a bare dict list with +00:00 timestamps", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);

    const res = await get(`/courses/${f.course.id}/enrollments`, admin());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.length).toBe(1);
    expect(body[0]).toEqual({
      user_id: student.id,
      full_name: "Test Student",
      email: "student@test.com",
      enrolled_at: expect.stringMatching(/\+00:00$/),
    });
  });

  test("403 for a student", async () => {
    const f = await createFixture();
    expect((await get(`/courses/${f.course.id}/enrollments`, asStudent())).status).toBe(403);
    expect(
      (await post(`/courses/${f.course.id}/enroll`, { ...asStudent(), json: { user_id: 1 } })).status,
    ).toBe(403);
  });
});

describe("GET /courses/{course_id}/progress", () => {
  test("reports per-topic progress and a finished homework completes the topic", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);
    const qs = await createQuestions(4);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    await runHomework(f, f.topicOne.id, 3);

    const res = await get(`/courses/${f.course.id}/progress`, admin());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.length).toBe(1);

    const row = body[0];
    expect(row).toMatchObject({
      user_id: student.id,
      full_name: "Test Student",
      email: "student@test.com",
      // Three published lessons in the course; the homework completed topic one's two.
      total_lessons: 3,
      total_lessons_completed: 2,
      current_topic_title: "Topic Two",
      status: "active",
    });
    expect(row.enrolled_at).toMatch(/Z$/);
    expect(row.topics).toEqual([
      {
        topic_id: f.topicOne.id,
        title: "Topic One",
        lessons_completed: 2,
        lessons_total: 2,
        last_completed_at: expect.stringMatching(/Z$/),
        homework_score: 75,
      },
      {
        topic_id: f.topicTwo.id,
        title: "Topic Two",
        lessons_completed: 0,
        lessons_total: 1,
        last_completed_at: null,
        homework_score: null,
      },
    ]);
  });

  test("a student with nothing done is inactive, and the homework average is rounded", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);

    const idle = (await (await get(`/courses/${f.course.id}/progress`, admin())).json())[0];
    expect(idle).toMatchObject({
      status: "inactive",
      last_activity: null,
      total_lessons_completed: 0,
      current_topic_title: "Topic One",
    });

    const qs = await createQuestions(3);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    await runHomework(f, f.topicOne.id, 1); // 33.333…%
    await runHomework(f, f.topicOne.id, 2); // 66.666…%

    const busy = (await (await get(`/courses/${f.course.id}/progress`, admin())).json())[0];
    // mean(33.333…, 66.666…) = 50.0 exactly.
    expect(busy.topics[0].homework_score).toBe(50);
  });

  test("inactive sorts before slow, and slow before active", async () => {
    const f = await createFixture();
    const other = await createUser({ email: "second@test.com", full_name: "Second Student" });
    await enroll(student.id, f.course.id);
    await enroll(other.id, f.course.id);

    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    await runHomework(f, f.topicOne.id, 2); // student is now active

    const body = await (await get(`/courses/${f.course.id}/progress`, admin())).json();
    expect(body.map((r: any) => [r.email, r.status])).toEqual([
      ["second@test.com", "inactive"],
      ["student@test.com", "active"],
    ]);
  });

  test("403 for a student", async () => {
    const f = await createFixture();
    expect((await get(`/courses/${f.course.id}/progress`, asStudent())).status).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------------------------

describe("routing", () => {
  test("the admin shuffle route is reachable and is not swallowed by /{course_id}", async () => {
    // It is never *called* here — it would rewrite every pooled question in the database.
    // A student's 403 proves the path resolves to the admin route, not to GET /{course_id}.
    const res = await post("/courses/admin/shuffle-pool-options", asStudent());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Insufficient permissions" });
  });

  test("a trailing slash redirects with 307", async () => {
    const res = await get("/courses/", asStudent());
    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toEndWith("/api/v1/courses");
  });

  test("a wrong method is a 405 with an Allow header", async () => {
    const f = await createFixture();
    const res = await del(`/courses/${f.course.id}/enrollments`, admin());
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("GET, HEAD");
  });
});

// ---------------------------------------------------------------------------------------------
// Custom topic orders
// ---------------------------------------------------------------------------------------------

describe("custom topic orders", () => {
  const ordersPath = (f: Fixture) => `/courses/${f.course.id}/topic-orders`;
  const ids = (body: any): number[] => body.topics.map((t: any) => t.id);

  /** Topic Two first, then Topic One, for `userIds`. */
  async function swapFor(f: Fixture, userIds: number[], name = "Swapped") {
    const res = await post(ordersPath(f), {
      ...admin(),
      json: { name, topic_ids: [f.topicTwo.id, f.topicOne.id], user_ids: userIds },
    });
    expect(res.status).toBe(201);
    return res.json();
  }

  test("a pupil in an order walks the topics in that order; everyone else keeps the default", async () => {
    const f = await createFixture();
    const other = await createUser({ email: "order-other@test.com" });
    await swapFor(f, [student.id]);

    const mine = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(ids(mine)).toEqual([f.topicTwo.id, f.topicOne.id]);
    // The free topic is the first one this pupil walks, not the lowest order_index.
    expect(mine.topics[0]).toMatchObject({ is_accessible: true, is_paywall_locked: false });
    expect(mine.topics[1]).toMatchObject({ is_accessible: false, is_paywall_locked: true });

    const theirs = await (
      await get(`/courses/${f.course.id}`, { headers: authHeaders(await tokenFor(other)) })
    ).json();
    expect(ids(theirs)).toEqual([f.topicOne.id, f.topicTwo.id]);

    // An admin edits the course, so always sees its real order.
    const asAdmin = await (await get(`/courses/${f.course.id}`, admin())).json();
    expect(ids(asAdmin)).toEqual([f.topicOne.id, f.topicTwo.id]);
  });

  test("a topic the order leaves out goes to the end", async () => {
    const f = await createFixture();
    const third = await createTopic(f.course.id, "Topic Three", 2);
    const res = await post(ordersPath(f), {
      ...admin(),
      json: { name: "Partial", topic_ids: [third.id], user_ids: [student.id] },
    });
    expect(res.status).toBe(201);
    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(ids(body)).toEqual([third.id, f.topicOne.id, f.topicTwo.id]);
  });

  test("the 70% homework gate follows the pupil's order", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);
    const qs = await createQuestions(4);
    // Homework on Topic Two, which this pupil walks first.
    await addToPool(f.topicTwo.id, qs.map((q) => q.id));
    await swapFor(f, [student.id]);

    const locked = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(locked.topics[1]).toMatchObject({ id: f.topicOne.id, is_accessible: false });

    await runHomework(f, f.topicTwo.id, 3);
    const open = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(open.topics[1]).toMatchObject({ id: f.topicOne.id, is_accessible: true });
  });

  test("the free homework is the first topic in the pupil's order", async () => {
    const f = await createFixture();
    const qs = await createQuestions(2);
    await addToPool(f.topicOne.id, qs.map((q) => q.id));
    await addToPool(f.topicTwo.id, qs.map((q) => q.id));
    await swapFor(f, [student.id]);

    const two = await post(`${topicPath(f, f.topicTwo.id)}/homework/start`, asStudent());
    expect(two.status).toBe(200);
    const one = await post(`${topicPath(f, f.topicOne.id)}/homework/start`, asStudent());
    expect(one.status).toBe(403);
  });

  test("a group's lesson allowance counts along the pupil's order", async () => {
    const f = await createFixture();
    const teacher = await createUser({ email: "order-teacher@test.com", role: "TEACHER", subscription: false });
    const [group] = await db
      .insert(schema.teacher_groups)
      .values({ teacher_id: teacher.id, name: `Group ${MARK}`, is_active: true })
      .returning();
    await db
      .insert(schema.group_enrollments)
      .values({ group_id: group!.id, student_id: student.id, is_active: true });
    await db
      .insert(schema.group_course_links)
      .values({ group_id: group!.id, course_id: f.course.id, unlocked_lesson_count: 2 });
    await swapFor(f, [student.id]);

    // Lesson C is now lesson 1, so Topic One's two lessons are 2 and 3.
    const two = await (await get(topicPath(f, f.topicTwo.id), asStudent())).json();
    expect(two.lessons.map((l: any) => l.is_locked)).toEqual([false]);
    const one = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(one.lessons.map((l: any) => l.is_locked)).toEqual([false, true]);
  });

  test("an order connected to a group steers its pupils, their allowance and the teacher's views", async () => {
    const f = await createFixture();
    const teacher = await createUser({ email: "order-group-teacher@test.com", role: "TEACHER", subscription: false });
    const [group] = await db
      .insert(schema.teacher_groups)
      .values({ teacher_id: teacher.id, name: `Group ${MARK}`, is_active: true, course_id: f.course.id })
      .returning();
    await db
      .insert(schema.group_enrollments)
      .values({ group_id: group!.id, student_id: student.id, is_active: true });
    await db
      .insert(schema.group_course_links)
      .values({ group_id: group!.id, course_id: f.course.id, unlocked_lesson_count: 2 });
    const order = await swapFor(f, [], "Group order");
    const put = await call("PUT", `/courses/${f.course.id}/order-groups/${group!.id}`, {
      ...admin(),
      json: { order_id: order.id },
    });
    expect(put.status).toBe(200);

    const mine = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(ids(mine)).toEqual([f.topicTwo.id, f.topicOne.id]);
    // The allowance of two counts along that walk: Lesson C, then Lesson A.
    const two = await (await get(topicPath(f, f.topicTwo.id), asStudent())).json();
    expect(two.lessons.map((l: any) => l.is_locked)).toEqual([false]);
    const one = await (await get(topicPath(f, f.topicOne.id), asStudent())).json();
    expect(one.lessons.map((l: any) => l.is_locked)).toEqual([false, true]);

    // The teacher's lesson picker numbers the lessons the way the pupils meet them.
    const asTeacher = { headers: authHeaders(await tokenFor(teacher)) };
    const picker = await (await get(`/teacher/groups/${group!.id}/course-lessons`, asTeacher)).json();
    expect(picker.map((l: any) => [l.position, l.lesson_title])).toEqual([
      [1, "Lesson C"],
      [2, "Lesson A"],
      [3, "Lesson B"],
    ]);

    // And the group's analytics measure the same window.
    const before = await (await get(`/teacher/groups/${group!.id}/analytics`, asTeacher)).json();
    expect(before[0].courses[0]).toMatchObject({ total_lessons: 2, lessons_completed: 0, current_topic: "Topic Two" });
    await db
      .insert(schema.lesson_completions)
      .values({ user_id: student.id, lesson_id: f.lessonC.id, completed_at: now() });
    const after = await (await get(`/teacher/groups/${group!.id}/analytics`, asTeacher)).json();
    expect(after[0].courses[0]).toMatchObject({ lessons_completed: 1, current_topic: "Topic One" });

    // The group's course card says where the window ends, along the same walk.
    const reach = async () =>
      (await (await get(`/teacher/groups/${group!.id}/courses`, asTeacher)).json())[0];
    expect(await reach()).toMatchObject({
      unlocked_lesson_count: 2,
      total_lessons: 3,
      unlocked_through: { topic_title: "Topic One", lesson_title: "Lesson A" },
    });

    // Disconnecting the order puts everyone back on the course's own order.
    await call("PUT", `/courses/${f.course.id}/order-groups/${group!.id}`, {
      ...admin(),
      json: { order_id: null },
    });
    const back = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(ids(back)).toEqual([f.topicOne.id, f.topicTwo.id]);
    expect((await reach()).unlocked_through).toEqual({ topic_title: "Topic One", lesson_title: "Lesson B" });
  });

  test("progress names the first unfinished topic along the pupil's order", async () => {
    const f = await createFixture();
    await enroll(student.id, f.course.id);
    await swapFor(f, [student.id]);
    const [row] = await (await get(`/courses/${f.course.id}/progress`, admin())).json();
    expect(row.current_topic_title).toBe("Topic Two");
    // The grid keeps the course's own order so the columns line up across pupils.
    expect(row.topics.map((t: any) => t.topic_id)).toEqual([f.topicOne.id, f.topicTwo.id]);
  });

  test("an admin lists, edits and deletes orders; a pupil moves between them", async () => {
    const f = await createFixture();
    const first = await swapFor(f, [student.id], "First");
    expect(first).toMatchObject({
      course_id: f.course.id,
      name: "First",
      topic_ids: [f.topicTwo.id, f.topicOne.id],
      students: [{ user_id: student.id, email: student.email }],
    });

    // Putting the pupil in a second order takes them out of the first.
    const second = await swapFor(f, [student.id], "Second");
    const listed = await (await get(ordersPath(f), admin())).json();
    expect(listed.map((o: any) => [o.name, o.students.length])).toEqual([
      ["First", 0],
      ["Second", 1],
    ]);

    const renamed = await patch(`${ordersPath(f)}/${second.id}`, {
      ...admin(),
      json: { name: "Renamed", topic_ids: [f.topicOne.id, f.topicTwo.id], user_ids: [] },
    });
    expect(renamed.status).toBe(200);
    expect(await renamed.json()).toMatchObject({
      name: "Renamed",
      topic_ids: [f.topicOne.id, f.topicTwo.id],
      students: [],
    });

    expect((await del(`${ordersPath(f)}/${first.id}`, admin())).status).toBe(204);
    expect((await del(`${ordersPath(f)}/${first.id}`, admin())).status).toBe(404);
    expect(
      (await patch(`${ordersPath(f)}/${first.id}`, { ...admin(), json: { name: "x" } })).status,
    ).toBe(404);
    expect((await get("/courses/99999999/topic-orders", admin())).status).toBe(404);
  });

  test("refuses a repeated topic, another course's topic and an unknown pupil", async () => {
    const f = await createFixture();
    const other = await createCourse("Other");
    const foreign = await createTopic(other.id, "Foreign", 0);

    const twice = await post(ordersPath(f), {
      ...admin(),
      json: { name: "x", topic_ids: [f.topicOne.id, f.topicOne.id] },
    });
    expect(twice.status).toBe(400);
    expect(await twice.json()).toEqual({ detail: "A topic appears twice" });

    const stray = await post(ordersPath(f), {
      ...admin(),
      json: { name: "x", topic_ids: [foreign.id] },
    });
    expect(stray.status).toBe(400);
    expect(await stray.json()).toEqual({ detail: "A topic does not belong to this course" });

    const ghost = await post(ordersPath(f), {
      ...admin(),
      json: { name: "x", topic_ids: [f.topicOne.id], user_ids: [99999999] },
    });
    expect(ghost.status).toBe(400);
    expect(await ghost.json()).toEqual({ detail: "A student does not exist" });

    const blank = await post(ordersPath(f), { ...admin(), json: { name: "  ", topic_ids: [] } });
    expect(blank.status).toBe(422);
  });

  test("a student cannot read or change orders", async () => {
    const f = await createFixture();
    expect((await get(ordersPath(f), asStudent())).status).toBe(403);
    expect(
      (await post(ordersPath(f), { ...asStudent(), json: { name: "x", topic_ids: [] } })).status,
    ).toBe(403);
  });
});
