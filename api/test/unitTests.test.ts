/**
 * Course unit tests (src/modules/courses/unitTests.ts): the admin routes, the gate that opens a
 * unit test with the lesson it follows, the one-module config POST /attempts forces on it, and
 * the catalogue routes that must not list it.
 *
 * Fixture courses carry `[bun-test-ut]` in the title; their unit tests cascade with them.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { authHeaders, cleanup, del, get, patch, post, testAdmin, testStudent, tokenFor, type DbUser } from "./helpers";

const MARK = "[bun-test-ut]";

let adminToken: string;
let studentToken: string;
let student: DbUser;

const asAdmin = () => ({ headers: authHeaders(adminToken) });
const asStudent = () => ({ headers: authHeaders(studentToken) });
const now = () => new Date().toISOString();

async function cleanupCourses() {
  await db.delete(schema.courses).where(like(schema.courses.title, `%${MARK}`));
  await db.delete(schema.tests).where(like(schema.tests.title, `%${MARK}`));
}

async function createCourse(title: string) {
  const [course] = await db
    .insert(schema.courses)
    .values({
      title: `${title} ${MARK}`,
      description: "A fixture course",
      order_index: 0,
      is_published: true,
      created_at: now(),
      updated_at: now(),
    })
    .returning();
  return course!;
}

async function createTopic(courseId: number, title: string, order: number) {
  const [topic] = await db
    .insert(schema.course_topics)
    .values({ course_id: courseId, title, description: null, order_index: order, created_at: now(), updated_at: now() })
    .returning();
  return topic!;
}

async function createLesson(topicId: number, title: string, order: number, isPublished = true) {
  const [lesson] = await db
    .insert(schema.topic_lessons)
    .values({
      topic_id: topicId,
      title,
      video_url: null,
      description: `${title} is about linear equations.`,
      duration_minutes: 10,
      order_index: order,
      is_published: isPublished,
      created_at: now(),
      updated_at: now(),
    })
    .returning();
  return lesson!;
}

/**
 *   Topic One (order 0)  ├── Lesson A, Lesson B, plus one unpublished draft
 *   Topic Two (order 1)  └── Lesson C
 */
async function createFixture() {
  const course = await createCourse("Unit Test Course");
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
type Fixture = Awaited<ReturnType<typeof createFixture>>;

const base = (f: Fixture) => `/courses/admin/${f.course.id}/unit-tests`;

function question(n: number) {
  return {
    question_number: n,
    question_type: "multiple_choice_math",
    question_text: `If 2x + 3 = ${2 * n + 3}, what is x? (${n})`,
    options: [
      { id: "A", text: String(n) },
      { id: "B", text: String(n + 1) },
      { id: "C", text: String(n + 2) },
      { id: "D", text: String(n + 3) },
    ],
    correct_answer: "A",
    domain: "algebra",
    difficulty: "medium",
    explanation: `Subtract 3 and divide by 2: x = ${n}.`,
  };
}

function doc(modules = 1, questions = 3) {
  return {
    title: `Unit check ${MARK}`,
    modules: Array.from({ length: modules }, (_, m) => ({
      section: "math",
      module: `module_${m + 1}`,
      time_limit_minutes: 15,
      questions: Array.from({ length: questions }, (_, i) => question(i + 1)),
    })),
  };
}

/** Imports a unit test after `lessonId` and publishes it straight in the database. */
async function publishedUnitTest(f: Fixture, lessonId: number): Promise<number> {
  const res = await post(`${base(f)}/import`, { ...asAdmin(), json: { after_lesson_id: lessonId, document: doc() } });
  expect(res.status).toBe(201);
  const { test_id } = await res.json();
  await db.update(schema.tests).set({ is_published: true }).where(eq(schema.tests.id, test_id));
  return test_id as number;
}

async function enroll(userId: number, courseId: number) {
  await db.insert(schema.course_enrollments).values({ user_id: userId, course_id: courseId, enrolled_at: now() });
}

beforeEach(async () => {
  await cleanup();
  await cleanupCourses();
  const admin: DbUser = await testAdmin();
  adminToken = await tokenFor(admin);
  student = await testStudent();
  studentToken = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupCourses();
});

describe("admin routes", () => {
  test("list numbers the published lessons and suggests every 5 by default", async () => {
    const f = await createFixture();
    const res = await get(base(f), asAdmin());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.unit_test_every).toBe(5);
    expect(body.unit_tests).toEqual([]);
    expect(body.lessons.map((l: any) => [l.title, l.number])).toEqual([
      ["Lesson A", 1],
      ["Lesson B", 2],
      ["Draft", null],
      ["Lesson C", 3],
    ]);
  });

  test("a pupil cannot reach them", async () => {
    const f = await createFixture();
    expect((await get(base(f), asStudent())).status).toBe(403);
    expect((await post(base(f), { ...asStudent(), json: { after_lesson_id: f.lessonA.id } })).status).toBe(403);
  });

  test("create makes a one-module draft named after the lessons it covers", async () => {
    const f = await createFixture();
    const first = await post(base(f), {
      ...asAdmin(),
      json: { after_lesson_id: f.lessonB.id, section: "math", time_limit_minutes: 20 },
    });
    expect(first.status).toBe(201);
    const a = await first.json();
    expect(a).toMatchObject({
      title: "Unit test · lessons 1–2",
      is_published: false,
      after_lesson_id: f.lessonB.id,
      section: "math",
      module_count: 1,
      question_count: 0,
      time_limit_minutes: 20,
    });

    // The next one covers only what came after the first.
    const second = await (await post(base(f), { ...asAdmin(), json: { after_lesson_id: f.lessonC.id } })).json();
    expect(second.title).toBe("Unit test · lesson 3");

    const row = await db.query.tests.findFirst({ where: eq(schema.tests.id, a.id) });
    expect(row).toMatchObject({ unit_course_id: f.course.id, unit_after_lesson_id: f.lessonB.id, is_published: false });
  });

  test("create and import refuse a lesson from another course", async () => {
    const f = await createFixture();
    const other = await createFixture();
    const res = await post(base(f), { ...asAdmin(), json: { after_lesson_id: other.lessonA.id } });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("That lesson is not in this course");
    const imp = await post(`${base(f)}/import`, {
      ...asAdmin(),
      json: { after_lesson_id: other.lessonA.id, document: doc() },
    });
    expect(imp.status).toBe(400);
  });

  test("import takes exactly one module and lands as a draft in the course", async () => {
    const f = await createFixture();
    const two = await post(`${base(f)}/import`, {
      ...asAdmin(),
      json: { after_lesson_id: f.lessonA.id, document: doc(2) },
    });
    expect(two.status).toBe(400);
    expect((await two.json()).detail).toContain("this document has 2");

    const one = await post(`${base(f)}/import`, {
      ...asAdmin(),
      json: { after_lesson_id: f.lessonA.id, document: doc(1, 4) },
    });
    expect(one.status).toBe(201);
    const result = await one.json();
    expect(result.questions_created).toBe(4);
    const row = await db.query.tests.findFirst({ where: eq(schema.tests.id, result.test_id) });
    expect(row).toMatchObject({ unit_course_id: f.course.id, unit_after_lesson_id: f.lessonA.id, is_published: false });

    const listed = (await (await get(base(f), asAdmin())).json()).unit_tests;
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: result.test_id, question_count: 4, module_count: 1, section: "math" });
  });

  test("prompt names the lessons it covers and needs after_lesson_id", async () => {
    const f = await createFixture();
    const res = await get(`${base(f)}/prompt?after_lesson_id=${f.lessonB.id}&section=math&questions=12&minutes=20`, asAdmin());
    expect(res.status).toBe(200);
    const { prompt } = await res.json();
    expect(prompt).toContain("Lesson A");
    expect(prompt).toContain("Lesson B");
    expect(prompt).not.toContain("Lesson C");
    expect(prompt).toContain("12");

    expect((await get(`${base(f)}/prompt`, asAdmin())).status).toBe(422);
    expect((await get(`${base(f)}/prompt?after_lesson_id=abc`, asAdmin())).status).toBe(422);
  });

  test("patch moves and renames; delete removes it", async () => {
    const f = await createFixture();
    const created = await (await post(base(f), { ...asAdmin(), json: { after_lesson_id: f.lessonA.id } })).json();
    const moved = await patch(`${base(f)}/${created.id}`, {
      ...asAdmin(),
      json: { after_lesson_id: f.lessonC.id, title: `Topic check ${MARK}` },
    });
    expect(moved.status).toBe(200);
    expect(await moved.json()).toMatchObject({ after_lesson_id: f.lessonC.id, title: `Topic check ${MARK}` });

    // Another course's id in the path does not reach it.
    const other = await createFixture();
    expect((await del(`${base(other)}/${created.id}`, asAdmin())).status).toBe(404);

    expect((await del(`${base(f)}/${created.id}`, asAdmin())).status).toBe(204);
    expect(await db.query.tests.findFirst({ where: eq(schema.tests.id, created.id) })).toBeUndefined();
  });

  test("PATCH /courses/:id stores unit_test_every", async () => {
    const f = await createFixture();
    const res = await patch(`/courses/${f.course.id}`, { ...asAdmin(), json: { unit_test_every: 3 } });
    expect(res.status).toBe(200);
    expect((await res.json()).unit_test_every).toBe(3);
    expect((await (await get(base(f), asAdmin())).json()).unit_test_every).toBe(3);
  });
});

describe("the pupil's side", () => {
  test("the course page lists published unit tests and says why a shut one is shut", async () => {
    const f = await createFixture();
    const afterA = await publishedUnitTest(f, f.lessonA.id);
    const afterB = await publishedUnitTest(f, f.lessonB.id);
    const afterC = await publishedUnitTest(f, f.lessonC.id);
    // A draft is never listed.
    await post(base(f), { ...asAdmin(), json: { after_lesson_id: f.lessonA.id } });

    const body = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    const byId = new Map<number, any>(body.unit_tests.map((t: any) => [t.id, t]));
    expect(body.unit_tests).toHaveLength(3);
    expect(byId.get(afterA)).toMatchObject({
      is_accessible: true,
      locked_reason: null,
      topic_id: f.topicOne.id,
      question_count: 3,
      section: "math",
    });
    // Free pupil: one free lesson per topic, one free topic.
    expect(byId.get(afterB)).toMatchObject({ is_accessible: false, locked_reason: 'Opens with the lesson "Lesson B"' });
    expect(byId.get(afterC)).toMatchObject({
      is_accessible: false,
      locked_reason: "Unit tests need full access to the course",
    });
  });

  test("POST /attempts follows the same gate", async () => {
    const f = await createFixture();
    const afterA = await publishedUnitTest(f, f.lessonA.id);
    const afterB = await publishedUnitTest(f, f.lessonB.id);
    const afterC = await publishedUnitTest(f, f.lessonC.id);

    expect((await post("/attempts", { ...asStudent(), json: { test_id: afterA } })).status).toBe(201);
    const b = await post("/attempts", { ...asStudent(), json: { test_id: afterB } });
    expect(b.status).toBe(403);
    expect((await b.json()).detail).toBe('Opens with the lesson "Lesson B"');
    expect((await post("/attempts", { ...asStudent(), json: { test_id: afterC } })).status).toBe(403);

    // Enrolled, with no homework in Topic One to pass, the whole course is open.
    await enroll(student.id, f.course.id);
    expect((await post("/attempts", { ...asStudent(), json: { test_id: afterB } })).status).toBe(201);
    expect((await post("/attempts", { ...asStudent(), json: { test_id: afterC } })).status).toBe(201);
  });

  test("a unit test always runs as its one module at standard time", async () => {
    const f = await createFixture();
    const id = await publishedUnitTest(f, f.lessonA.id);
    const res = await post("/attempts", {
      ...asStudent(),
      json: { test_id: id, config: { scope: "full", time_multiplier: 1.5 } },
    });
    expect(res.status).toBe(201);
    const attempt = await res.json();
    const mod = await db.query.test_modules.findFirst({ where: eq(schema.test_modules.test_id, id) });
    const row = await db.query.test_attempts.findFirst({ where: eq(schema.test_attempts.id, attempt.id) });
    expect((row!.domain_breakdown as any)._config).toMatchObject({
      time_multiplier: 1,
      scope: "single_module",
      selected_module_id: mod!.id,
      filtered_module_ids: [mod!.id],
    });
  });

  test("an empty published unit test does not start", async () => {
    const f = await createFixture();
    const created = await (await post(base(f), { ...asAdmin(), json: { after_lesson_id: f.lessonA.id } })).json();
    await db.update(schema.tests).set({ is_published: true, title: `Empty ${MARK}` }).where(eq(schema.tests.id, created.id));
    const res = await post("/attempts", { ...asStudent(), json: { test_id: created.id } });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("This unit test has no questions yet");
  });

  test("unit tests stay out of the test catalogue, and GET /tests/:id keeps the gate", async () => {
    const f = await createFixture();
    const afterA = await publishedUnitTest(f, f.lessonA.id);
    const afterC = await publishedUnitTest(f, f.lessonC.id);

    const list = await (await get("/tests?page_size=100", asStudent())).json();
    expect(list.items.some((t: any) => t.id === afterA || t.id === afterC)).toBe(false);

    expect((await get(`/tests/${afterA}`, asStudent())).status).toBe(200);
    expect((await get(`/tests/${afterC}`, asStudent())).status).toBe(403);
    expect((await get(`/tests/${afterC}`, asAdmin())).status).toBe(200);
  });
});

describe("the random pool", () => {
  const LEVELS = ["easy", "medium", "hard"] as const;

  /** 12 Math questions, 4 at each difficulty. */
  function poolDoc() {
    const d = doc(1, 12);
    d.modules[0]!.questions = d.modules[0]!.questions.map((q, i) => ({ ...q, difficulty: LEVELS[i % 3]! }));
    return d;
  }

  async function poolTest(f: Fixture, pick: number | null): Promise<number> {
    const res = await post(`${base(f)}/import`, {
      ...asAdmin(),
      json: { after_lesson_id: f.lessonA.id, document: poolDoc(), pick_count: pick },
    });
    expect(res.status).toBe(201);
    const { test_id } = await res.json();
    await db.update(schema.tests).set({ is_published: true }).where(eq(schema.tests.id, test_id));
    return test_id as number;
  }

  test("drawFromPool keeps the pool's order and its mix of difficulty", async () => {
    const { drawFromPool } = await import("../src/modules/courses/unitTests");
    const pool = Array.from({ length: 50 }, (_, i) => ({ id: i + 1, difficulty: i < 15 ? "EASY" : i < 35 ? "MEDIUM" : "HARD" }));
    for (let run = 0; run < 20; run++) {
      const got = drawFromPool(pool, 30);
      expect(got.length).toBe(30);
      expect(new Set(got.map((q) => q.id)).size).toBe(30);
      expect(got.map((q) => q.id)).toEqual([...got.map((q) => q.id)].sort((a, b) => a - b));
      expect(got.filter((q) => q.difficulty === "EASY").length).toBe(9);
      expect(got.filter((q) => q.difficulty === "MEDIUM").length).toBe(12);
      expect(got.filter((q) => q.difficulty === "HARD").length).toBe(9);
    }
    expect(drawFromPool(pool, 50)).toBe(pool);
    expect(drawFromPool(pool, 80)).toBe(pool);
  });

  test("import with pick_count times the sitting at SAT pace for the questions served", async () => {
    const f = await createFixture();
    const id = await poolTest(f, 6);
    const list = await (await get(base(f), asAdmin())).json();
    // Math pace is 35 minutes for 22 questions: 6 of them is 9.5, so 10.
    expect(list.unit_tests.find((t: any) => t.id === id)).toMatchObject({ question_count: 12, pick_count: 6, time_limit_minutes: 10 });

    const course = await (await get(`/courses/${f.course.id}`, asStudent())).json();
    expect(course.unit_tests.find((t: any) => t.id === id)).toMatchObject({ question_count: 6, time_limit_minutes: 10 });
  });

  test("a sitting gets its own draw, keeps it on resume, and is marked out of what it was served", async () => {
    const f = await createFixture();
    const id = await poolTest(f, 6);

    const start = await post("/attempts", { ...asStudent(), json: { test_id: id } });
    expect(start.status).toBe(201);
    const attempt = await start.json();
    const row = await db.query.test_attempts.findFirst({ where: eq(schema.test_attempts.id, attempt.id) });
    const ids: number[] = (row!.domain_breakdown as any)._config.question_ids;
    expect(ids.length).toBe(6);

    const mod = await (await get(`/attempts/${attempt.id}/current-module`, asStudent())).json();
    expect(mod.question_count).toBe(6);
    expect(mod.time_limit_minutes).toBe(10);
    expect(mod.questions.map((q: any) => q.id)).toEqual(ids);
    const qs = await db.select().from(schema.questions).where(eq(schema.questions.module_id, mod.id));
    expect(new Set(qs.filter((q) => ids.includes(q.id)).map((q) => q.difficulty))).toEqual(new Set(["EASY", "MEDIUM", "HARD"]));

    // A refresh resumes the same attempt and the same paper.
    const again = await (await post("/attempts", { ...asStudent(), json: { test_id: id } })).json();
    expect(again.id).toBe(attempt.id);
    const modAgain = await (await get(`/attempts/${attempt.id}/current-module`, asStudent())).json();
    expect(modAgain.questions.map((q: any) => q.id)).toEqual(ids);

    // Every served question right, plus one the pupil was never served: 6 of 6.
    const notServed = qs.find((q) => !ids.includes(q.id))!;
    const answers = [...ids, notServed.id].map((qid) => ({ question_id: qid, answer: "A" }));
    const submit = await post(`/attempts/${attempt.id}/submit-module`, {
      ...asStudent(),
      json: { module_id: mod.id, answers, time_spent_seconds: 60 },
    });
    expect(submit.status).toBe(200);
    const result = await db.query.module_results.findFirst({ where: eq(schema.module_results.attempt_id, attempt.id) });
    expect(result).toMatchObject({ correct_count: 6, total_count: 6 });

    const review = await (await get(`/attempts/${attempt.id}/review`, asStudent())).json();
    expect(review.summary).toMatchObject({ total_correct: 6, total_questions: 6 });
  });

  test("patch sets or clears the pick and re-times; minutes given win", async () => {
    const f = await createFixture();
    const id = await poolTest(f, null);
    const url = `${base(f)}/${id}`;

    let t = await (await patch(url, { ...asAdmin(), json: { pick_count: 8 } })).json();
    expect(t).toMatchObject({ question_count: 12, pick_count: 8, time_limit_minutes: 13 });

    t = await (await patch(url, { ...asAdmin(), json: { pick_count: 8, time_limit_minutes: 25 } })).json();
    expect(t).toMatchObject({ pick_count: 8, time_limit_minutes: 25 });

    // Serve all again: 12 at Math pace is 19.
    t = await (await patch(url, { ...asAdmin(), json: { pick_count: null } })).json();
    expect(t).toMatchObject({ pick_count: null, time_limit_minutes: 19 });

    const start = await (await post("/attempts", { ...asStudent(), json: { test_id: id } })).json();
    const row = await db.query.test_attempts.findFirst({ where: eq(schema.test_attempts.id, start.id) });
    expect((row!.domain_breakdown as any)._config.question_ids).toBeUndefined();
    const mod = await (await get(`/attempts/${start.id}/current-module`, asStudent())).json();
    expect(mod.question_count).toBe(12);
  });

  test("the file prompt asks for every question of the file, tables and figures kept", async () => {
    const f = await createFixture();
    const res = await get(`${base(f)}/prompt?after_lesson_id=${f.lessonB.id}&section=reading_writing&minutes=36&source=file`, asAdmin());
    expect(res.status).toBe(200);
    const { prompt } = await res.json();
    expect(prompt).toContain("Include EVERY question in the file");
    expect(prompt).toContain("Do NOT skip questions");
    expect(prompt).toContain("[[TABLE");
    expect(prompt).toContain("[[FIGURE");
    expect(prompt).not.toContain("Write NEW, original questions");

    const write = (await (await get(`${base(f)}/prompt?after_lesson_id=${f.lessonB.id}`, asAdmin())).json()).prompt;
    expect(write).toContain("Write NEW, original questions");
    expect(write).not.toContain("Do NOT skip questions");
  });
});
