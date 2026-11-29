/**
 * The offline teacher (src/lib/offlineTeacher.ts): an account an admin makes for somebody who
 * teaches an in-person class. It gets Pro for as long as the role lasts, written as an ordinary
 * subscriptions row marked `payment_provider = 'staff'`, and every published lesson open with no
 * homework gate, no paywall, no group allowance and no easy → medium → hard order in a book.
 *
 * Fixture courses carry `[bun-test-ot]` in the title so cleanup finds them; everything under a
 * course cascades with it.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { subscriptionStats } from "../src/modules/analytics/subscriptionStats";
import {
  authHeaders,
  cleanup,
  get,
  patch,
  post,
  testAdmin,
  testStudent,
  tokenFor,
  type DbUser,
} from "./helpers";

const MARK = "[bun-test-ot]";
const now = () => new Date().toISOString();

let admin: DbUser;
let adminToken: string;
const asAdmin = () => ({ headers: authHeaders(adminToken) });
const as = async (u: DbUser) => ({ headers: authHeaders(await tokenFor(u)) });

const subOf = (userId: number) =>
  db.query.subscriptions.findFirst({ where: eq(schema.subscriptions.user_id, userId) });

async function cleanupCourses() {
  await db.delete(schema.courses).where(like(schema.courses.title, `%${MARK}`));
  await db.delete(schema.tests).where(like(schema.tests.title, `%${MARK}`));
}

/** An offline teacher made the way the admin panel makes one. */
async function makeOfflineTeacher(email = "offline@test.com"): Promise<DbUser> {
  const res = await post("/users", {
    ...asAdmin(),
    json: { email, password: "Test1234!", full_name: "Offline Teacher", role: "offline_teacher" },
  });
  expect(res.status).toBe(201);
  const body = await res.json();
  return (await db.query.users.findFirst({ where: eq(schema.users.id, body.id) }))!;
}

beforeEach(async () => {
  await cleanup();
  await cleanupCourses();
  admin = await testAdmin();
  adminToken = await tokenFor(admin);
});

afterAll(async () => {
  await cleanup();
  await cleanupCourses();
});

// ---------------------------------------------------------------------------------------------
// The role and its Pro
// ---------------------------------------------------------------------------------------------

describe("the role gives Pro", () => {
  test("an account created as an offline teacher starts on Pro with no expiry", async () => {
    const teacher = await makeOfflineTeacher();
    expect(teacher.role).toBe("OFFLINE_TEACHER");

    const sub = await subOf(teacher.id);
    expect(sub).toMatchObject({
      plan: "PREMIUM",
      status: "ACTIVE",
      expires_at: null,
      payment_provider: "staff",
      payment_reference: "role:offline_teacher",
    });

    // What every client reads: the role, and the plan on /users/:id.
    const detail = await (await get(`/users/${teacher.id}`, asAdmin())).json();
    expect(detail.role).toBe("offline_teacher");
    expect(detail.subscription.plan).toBe("premium");

    // And the account can sign in to the student area like a pupil.
    const me = await (await get("/auth/me", await as(teacher))).json();
    expect(me.role).toBe("offline_teacher");
  });

  test("a pupil made an offline teacher gets Pro; made a pupil again, goes back to Free", async () => {
    const student = await testStudent();
    expect((await subOf(student.id))!.plan).toBe("FREE");

    const up = await patch(`/users/${student.id}`, { ...asAdmin(), json: { role: "offline_teacher" } });
    expect(up.status).toBe(200);
    expect((await up.json()).role).toBe("offline_teacher");
    expect(await subOf(student.id)).toMatchObject({ plan: "PREMIUM", payment_provider: "staff", expires_at: null });

    const down = await patch(`/users/${student.id}`, { ...asAdmin(), json: { role: "student" } });
    expect(down.status).toBe(200);
    expect(await subOf(student.id)).toMatchObject({
      plan: "FREE",
      status: "ACTIVE",
      expires_at: null,
      payment_provider: null,
      payment_reference: null,
    });
  });

  test("leaving the role never takes away access somebody was granted by hand", async () => {
    const teacher = await makeOfflineTeacher();
    const expires = new Date(Date.now() + 30 * 86_400_000).toISOString();
    const grant = await post("/users/grant-subscription", {
      ...asAdmin(),
      json: { email: teacher.email, plan: "basic", expires_at: expires },
    });
    expect(grant.status).toBe(200);

    await patch(`/users/${teacher.id}`, { ...asAdmin(), json: { role: "student" } });
    const sub = (await subOf(teacher.id))!;
    expect(sub.plan).toBe("BASIC");
    expect(sub.payment_provider).toBe("manual");
  });

  test("an edit that leaves the role alone leaves the subscription alone", async () => {
    const teacher = await makeOfflineTeacher();
    const before = (await subOf(teacher.id))!;
    await patch(`/users/${teacher.id}`, { ...asAdmin(), json: { full_name: "Renamed" } });
    const after = (await subOf(teacher.id))!;
    expect(after.updated_at).toBe(before.updated_at);
  });

  test("other roles are untouched: a teacher made by the admin stays on Free", async () => {
    const res = await post("/users", {
      ...asAdmin(),
      json: { email: "classroom@test.com", password: "Test1234!", role: "teacher" },
    });
    expect(res.status).toBe(201);
    expect((await subOf((await res.json()).id))!.plan).toBe("FREE");
  });

  test("the role's Pro is not a sale: subscription stats leave it out", async () => {
    const NOW = new Date();
    const before = await subscriptionStats(NOW);
    await makeOfflineTeacher();
    const after = await subscriptionStats(NOW);
    expect(after.currently_paid).toBe(before.currently_paid);
    expect(after.active.total).toBe(before.active.total);
  });
});

// ---------------------------------------------------------------------------------------------
// Every lesson open
// ---------------------------------------------------------------------------------------------

async function createCourse(isBook = false) {
  const stamp = now();
  const [course] = await db
    .insert(schema.courses)
    .values({
      title: `${isBook ? "Book" : "Course"} ${MARK}`,
      description: "fixture",
      order_index: 0,
      is_published: true,
      is_book_course: isBook,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  return course!;
}

async function createTopic(courseId: number, order: number) {
  const stamp = now();
  const [topic] = await db
    .insert(schema.course_topics)
    .values({
      course_id: courseId,
      title: `Topic ${order}`,
      description: null,
      order_index: order,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  return topic!;
}

async function createLesson(topicId: number, order: number) {
  const stamp = now();
  await db.insert(schema.topic_lessons).values({
    topic_id: topicId,
    title: `Lesson ${order}`,
    video_url: `https://videos.example/${order}`,
    description: null,
    duration_minutes: 10,
    order_index: order,
    is_published: true,
    created_at: stamp,
    updated_at: stamp,
  });
}

/** A homework pool on `topicId`, so the 70% gate applies to the topic after it. */
async function addPool(topicId: number, count: number) {
  const stamp = now();
  const [t] = await db
    .insert(schema.tests)
    .values({
      title: `Pool bank ${MARK}`,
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
      test_id: t!.id,
      section: "MATH",
      module: "MODULE_1",
      difficulty: "STANDARD",
      time_limit_minutes: 35,
      order_index: 0,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();
  const qs = await db
    .insert(schema.questions)
    .values(
      Array.from({ length: count }, (_, i) => ({
        module_id: mod!.id,
        question_number: i + 1,
        question_text: `What is 2+2? (${i})`,
        question_type: "MULTIPLE_CHOICE_MATH" as const,
        options: [
          { id: "A", text: "4", image_url: null },
          { id: "B", text: "5", image_url: null },
        ],
        correct_answer: ["A"],
        explanation: "Because.",
        difficulty: "MEDIUM" as const,
        domain: "ADVANCED_MATH" as const,
        times_answered: 0,
        times_correct: 0,
        created_at: stamp,
        updated_at: stamp,
      })),
    )
    .returning();
  await db
    .insert(schema.homework_pool)
    .values(qs.map((q, i) => ({ topic_id: topicId, question_id: q.id, order_index: i })));
}

/** Three topics, two lessons each, homework on every topic. */
async function createGatedCourse() {
  const course = await createCourse();
  const topics = [await createTopic(course.id, 0), await createTopic(course.id, 1), await createTopic(course.id, 2)];
  for (const t of topics) {
    await createLesson(t.id, 0);
    await createLesson(t.id, 1);
    await addPool(t.id, 2);
  }
  return { course, topics };
}

describe("every lesson is open", () => {
  test("a course: no paywall, no 70% gate, and the client is told it has full access", async () => {
    const { course } = await createGatedCourse();

    // The baseline: a pupil on Free is stopped after the first topic.
    const pupil = await testStudent();
    const locked = await (await get(`/courses/${course.id}`, await as(pupil))).json();
    expect(locked.topics.map((t: any) => t.is_accessible)).toEqual([true, false, false]);

    const teacher = await makeOfflineTeacher();
    const res = await get(`/courses/${course.id}`, await as(teacher));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.is_enrolled).toBe(true);
    expect(body.topics.map((t: any) => [t.is_accessible, t.is_paywall_locked])).toEqual([
      [true, false],
      [true, false],
      [true, false],
    ]);
  });

  test("the gate is the role's, not the plan's: a Pro pupil is still held at 70%", async () => {
    const { course } = await createGatedCourse();
    const pupil = await testStudent();
    await db
      .update(schema.subscriptions)
      .set({ plan: "PREMIUM", status: "ACTIVE", expires_at: null })
      .where(eq(schema.subscriptions.user_id, pupil.id));
    const body = await (await get(`/courses/${course.id}`, await as(pupil))).json();
    expect(body.topics.map((t: any) => t.is_accessible)).toEqual([true, false, false]);
  });

  test("a topic's lessons are all unlocked, the last topic's too", async () => {
    const { course, topics } = await createGatedCourse();
    const teacher = await makeOfflineTeacher();
    const body = await (await get(`/courses/${course.id}/topics/${topics[2]!.id}`, await as(teacher))).json();
    expect(body.lessons.map((l: any) => l.is_locked)).toEqual([false, false]);
  });

  test("homework starts on any topic without enrolling", async () => {
    const { course, topics } = await createGatedCourse();
    const teacher = await makeOfflineTeacher();
    const res = await post(`/courses/${course.id}/topics/${topics[2]!.id}/homework/start`, await as(teacher));
    expect(res.status).toBe(200);
  });

  test("unpublished courses stay hidden: the role opens lessons, it does not edit", async () => {
    const draft = await createCourse();
    await db.update(schema.courses).set({ is_published: false }).where(eq(schema.courses.id, draft.id));
    const teacher = await makeOfflineTeacher();
    const list = await (await get("/courses", await as(teacher))).json();
    const ids = (Array.isArray(list) ? list : list.items ?? list.courses ?? []).map((c: any) => c.id);
    expect(ids).not.toContain(draft.id);
  });

  test("a book: medium and hard lessons are open before the easy ones are done", async () => {
    const book = await createCourse(true);
    const chapter = await createTopic(book.id, 0);
    const stamp = now();
    const [unit] = await db
      .insert(schema.book_units)
      .values({ topic_id: chapter.id, title: "Unit", description: null, order_index: 0, created_at: stamp, updated_at: stamp })
      .returning();
    for (const [i, difficulty] of ["easy", "medium", "hard"].entries()) {
      await db.insert(schema.book_lessons).values({
        unit_id: unit!.id,
        title: difficulty,
        difficulty,
        video_url: null,
        text_content: "Body",
        task_json: null,
        order_index: i,
        is_published: true,
        created_at: stamp,
        updated_at: stamp,
      });
    }
    const locks = async (u: DbUser) => {
      const body = await (await get(`/books/${book.id}`, await as(u))).json();
      return body.chapters[0].units[0].lessons.map((l: any) => l.is_locked);
    };

    expect(await locks(await testStudent())).toEqual([false, true, true]);
    expect(await locks(await makeOfflineTeacher())).toEqual([false, false, false]);
  });
});

