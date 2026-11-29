/**
 * Port of backend/tests/test_tests.py — the catalogue a student reads and the Test Builder an
 * admin writes with. Everything past the six original classes is new coverage for behaviour the
 * pytest suite never pinned down: the mock-course unlock ladder, the premium gate, the Pydantic
 * defaults that leak into the detail response, the `/tests/admin` route-order accident that
 * FastAPI answers with a 422, which PATCH reports a stale `updated_at` and which a fresh one,
 * the two unique constraints that surface as plain-text 500s, and the CSV export.
 */
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { db, schema, sql } from "../src/db/client";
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
  type SatFixture,
} from "./helpers";

let sat: SatFixture;
let token: string;
let studentId: number;

beforeEach(async () => {
  await cleanup();
  await cleanupSat();
  sat = await createFullSat();
  const student = await testStudent();
  studentId = student.id;
  token = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupSat();
});

const auth = () => authHeaders(token);

describe("listing the catalogue", () => {
  test("a signed-in student sees the published tests", async () => {
    const res = await get("/tests", { headers: auth() });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body).toHaveProperty("items");
    expect(body).toHaveProperty("total");
    expect(body.page).toBe(1);
    expect(body.page_size).toBe(100);

    const mine = body.items.find((t: any) => t.id === sat.test.id);
    expect(mine.title).toBe(sat.test.title);
    expect(mine.test_type).toBe("full_test");
    expect(mine.is_published).toBe(true);
  });

  test("the list is the only place module and question counts are real", async () => {
    const res = await get("/tests", { headers: auth() });
    const mine = (await res.json()).items.find((t: any) => t.id === sat.test.id);
    // 8 modules: 4 Reading & Writing (10 questions each) + 4 Math (8 each).
    expect(mine.module_count).toBe(8);
    expect(mine.total_questions).toBe(4 * 10 + 4 * 8);
    // The dashboard shows everything; the gate lives on the detail route.
    expect(mine.is_accessible).toBe(true);
  });

  test("unpublished tests never appear", async () => {
    const hidden = await createTest({ title: "Draft test [bun-test]", is_published: false });
    const body = await (await get("/tests", { headers: auth() })).json();
    expect(body.items.some((t: any) => t.id === hidden.id)).toBe(false);
  });

  test("filters narrow the list", async () => {
    await createTest({ title: "Math section [bun-test]", test_type: "SECTION_TEST", section: "MATH" });

    const byType = await (await get("/tests?test_type=section_test", { headers: auth() })).json();
    expect(byType.items.length).toBeGreaterThan(0);
    for (const t of byType.items) expect(t.test_type).toBe("section_test");

    const bySection = await (await get("/tests?section=math", { headers: auth() })).json();
    for (const t of bySection.items) expect(t.section).toBe("math");

    const free = await (await get("/tests?is_premium=false", { headers: auth() })).json();
    for (const t of free.items) expect(t.is_premium).toBe(false);
  });

  test("an unknown filter value is a 422, not an empty list", async () => {
    const res = await get("/tests?test_type=nonsense", { headers: auth() });
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("enum");
    expect(issue.loc).toEqual(["query", "test_type"]);
  });

  test("pagination reports the whole catalogue, not the page", async () => {
    const first = await (await get("/tests?page=1&page_size=1", { headers: auth() })).json();
    expect(first.items.length).toBe(1);
    expect(first.page_size).toBe(1);
    expect(first.total_pages).toBe(first.total);
    expect(first.total).toBeGreaterThanOrEqual(1);
  });

  test("page_size is capped at 2000 and page starts at 1", async () => {
    expect((await get("/tests?page_size=2001", { headers: auth() })).status).toBe(422);
    expect((await get("/tests?page=0", { headers: auth() })).status).toBe(422);
  });

  test("a query bool reads Pydantic's whole vocabulary, case-insensitively", async () => {
    for (const yes of ["true", "True", "1", "yes", "on", "t", "Y"]) {
      const body = await (await get(`/tests?is_premium=${yes}`, { headers: auth() })).json();
      expect(body.items.every((t: { is_premium: boolean }) => t.is_premium)).toBe(true);
    }
    for (const no of ["false", "FALSE", "0", "no", "Off", "f", "n"]) {
      const body = await (await get(`/tests?is_premium=${no}`, { headers: auth() })).json();
      expect(body.items.every((t: { is_premium: boolean }) => !t.is_premium)).toBe(true);
    }
  });

  test("anything else is a bool_parsing 422 — including an empty value", async () => {
    for (const bad of ["2", "maybe", "", "%20true"]) {
      const res = await get(`/tests?is_premium=${bad}`, { headers: auth() });
      expect(res.status).toBe(422);
      const issue = (await res.json()).detail[0];
      expect(issue.type).toBe("bool_parsing");
      expect(issue.msg).toBe("Input should be a valid boolean, unable to interpret input");
      expect(issue.loc).toEqual(["query", "is_premium"]);
    }
  });

  test("anonymous callers get 401", async () => {
    const res = await get("/tests");
    expect(res.status).toBe(401);
    expect((await res.json()).detail).toBe("Not authenticated");
  });
});

describe("the mock-exam course", () => {
  async function mockCourse(n: number) {
    const made = [];
    for (let i = 0; i < n; i++) {
      made.push(
        await createTest({ title: `Mock ${i + 1} [bun-test]`, in_mock_course: true, order_index: i }),
      );
    }
    return made;
  }

  test("the first mock is free and the rest are locked", async () => {
    const mocks = await mockCourse(3);
    const body = await (await get("/tests/mock-course", { headers: auth() })).json();

    expect(body.items.map((t: any) => t.id)).toEqual(mocks.map((t) => t.id));
    expect(body.items.map((t: any) => t.is_accessible)).toEqual([true, false, false]);
    // A single unpaginated page, whose size is the item count.
    expect(body.total).toBe(3);
    expect(body.page).toBe(1);
    expect(body.page_size).toBe(3);
    expect(body.total_pages).toBe(1);
  });

  test("an empty course still reports page_size 1", async () => {
    const body = await (await get("/tests/mock-course", { headers: auth() })).json();
    expect(body.items).toEqual([]);
    expect(body.total).toBe(0);
    expect(body.page_size).toBe(1);
  });

  test("a paid subscription unlocks every mock", async () => {
    await mockCourse(3);
    await db
      .update(schema.subscriptions)
      .set({ plan: "PREMIUM", status: "ACTIVE", expires_at: null })
      .where(eq(schema.subscriptions.user_id, studentId));

    const body = await (await get("/tests/mock-course", { headers: auth() })).json();
    expect(body.items.every((t: any) => t.is_accessible)).toBe(true);
  });

  test("an expired subscription does not", async () => {
    await mockCourse(2);
    await db
      .update(schema.subscriptions)
      .set({ plan: "PREMIUM", status: "ACTIVE", expires_at: "2020-01-01T00:00:00Z" })
      .where(eq(schema.subscriptions.user_id, studentId));

    const body = await (await get("/tests/mock-course", { headers: auth() })).json();
    expect(body.items.map((t: any) => t.is_accessible)).toEqual([true, false]);
  });

  test("a per-user grant unlocks exactly one mock", async () => {
    const mocks = await mockCourse(3);
    await db.insert(schema.user_test_access).values({ user_id: studentId, test_id: mocks[2]!.id });

    const body = await (await get("/tests/mock-course", { headers: auth() })).json();
    expect(body.items.map((t: any) => t.is_accessible)).toEqual([true, false, true]);
  });

  test("a group's unlocked_lesson_count unlocks a prefix of its folder", async () => {
    const mocks = await mockCourse(4);
    const teacher = await createUser({ email: "groupteacher@test.com", role: "TEACHER", subscription: false });
    const now = new Date().toISOString();
    const [group] = await db
      .insert(schema.teacher_groups)
      .values({ teacher_id: teacher.id, name: "Group [bun-test]", created_at: now, updated_at: now })
      .returning();
    await db
      .insert(schema.group_enrollments)
      .values({ group_id: group!.id, student_id: studentId, is_active: true, created_at: now, updated_at: now });
    const [course] = await db
      .insert(schema.courses)
      .values({ title: "Mock course [bun-test]", is_mock_course: true, created_at: now, updated_at: now })
      .returning();
    await db
      .update(schema.tests)
      .set({ mock_course_id: course!.id })
      .where(inArray(schema.tests.id, mocks.map((m) => m.id)));
    await db.insert(schema.group_course_links).values({
      group_id: group!.id,
      course_id: course!.id,
      unlocked_lesson_count: 3,
      created_at: now,
      updated_at: now,
    });

    const body = await (await get("/tests/mock-course", { headers: auth() })).json();
    expect(body.items.map((t: any) => t.is_accessible)).toEqual([true, true, true, false]);

    // A direct group grant reaches past the prefix.
    await db
      .insert(schema.group_test_access)
      .values({ group_id: group!.id, test_id: mocks[3]!.id, created_at: now, updated_at: now });
    const after = await (await get("/tests/mock-course", { headers: auth() })).json();
    expect(after.items.every((t: any) => t.is_accessible)).toBe(true);

    await db.delete(schema.courses).where(eq(schema.courses.id, course!.id));
    await db.delete(schema.teacher_groups).where(eq(schema.teacher_groups.id, group!.id));
  });

  describe("folders", () => {
    const now = () => new Date().toISOString();
    async function folder(title: string) {
      const [row] = await db
        .insert(schema.courses)
        .values({ title: `${title} [bun-test]`, is_mock_course: true, created_at: now(), updated_at: now() })
        .returning();
      return row!;
    }
    let made: number[] = [];
    afterEach(async () => {
      if (made.length) await db.delete(schema.courses).where(inArray(schema.courses.id, made));
      made = [];
    });

    /**
     * Two unfiled mocks and two filed in "2026 Mock Tests". Unfiled ones belong to the main
     * folder, the oldest mock course — "Mock Tests" here unless the database already has one.
     */
    async function twoFolders() {
      const created = await folder("Mock Tests");
      const y2026 = await folder("2026 Mock Tests");
      made.push(created.id, y2026.id);
      const [oldest] = await db
        .select({ id: schema.courses.id, title: schema.courses.title })
        .from(schema.courses)
        .where(eq(schema.courses.is_mock_course, true))
        .orderBy(schema.courses.id)
        .limit(1);
      const main = oldest!;
      const old1 = await createTest({ title: "Mock 1 [bun-test]", in_mock_course: true, order_index: 0 });
      const old2 = await createTest({ title: "Mock 2 [bun-test]", in_mock_course: true, order_index: 1 });
      const new1 = await createTest({
        title: "2026 Mock 1 [bun-test]", in_mock_course: true, order_index: 2, mock_course_id: y2026.id,
      });
      const new2 = await createTest({
        title: "2026 Mock 2 [bun-test]", in_mock_course: true, order_index: 3, mock_course_id: y2026.id,
      });
      return { main, y2026, old1, old2, new1, new2 };
    }

    test("each folder lists only its own tests, and unfiled ones stay in the main folder", async () => {
      const f = await twoFolders();

      const main = await (await get(`/tests/mock-course?course_id=${f.main.id}`, { headers: auth() })).json();
      expect(main.items.map((t: any) => t.id)).toEqual([f.old1.id, f.old2.id]);
      expect(main.items.every((t: any) => t.mock_course_id === f.main.id)).toBe(true);
      expect(main.folders).toEqual([{ id: f.main.id, title: f.main.title, test_count: 2 }]);

      const y = await (await get(`/tests/mock-course?course_id=${f.y2026.id}`, { headers: auth() })).json();
      expect(y.items.map((t: any) => t.id)).toEqual([f.new1.id, f.new2.id]);
      expect(y.total).toBe(2);
    });

    test("the whole list names every folder, and each folder has its own free first mock", async () => {
      const f = await twoFolders();
      const body = await (await get("/tests/mock-course", { headers: auth() })).json();
      expect(body.items.map((t: any) => [t.id, t.mock_course_id, t.is_accessible])).toEqual([
        [f.old1.id, f.main.id, true],
        [f.old2.id, f.main.id, false],
        [f.new1.id, f.y2026.id, true],
        [f.new2.id, f.y2026.id, false],
      ]);
      expect(body.folders.map((x: any) => x.id)).toEqual([f.main.id, f.y2026.id]);
    });

    test("enrolment and a group link open only their own folder", async () => {
      const f = await twoFolders();
      await db.insert(schema.course_enrollments).values({ user_id: studentId, course_id: f.y2026.id });
      let body = await (await get("/tests/mock-course", { headers: auth() })).json();
      expect(body.items.map((t: any) => t.is_accessible)).toEqual([true, false, true, true]);

      await db.delete(schema.course_enrollments).where(eq(schema.course_enrollments.user_id, studentId));
      const teacher = await createUser({ email: "folderteacher@test.com", role: "TEACHER", subscription: false });
      const [group] = await db
        .insert(schema.teacher_groups)
        .values({ teacher_id: teacher.id, name: "Folder group [bun-test]", created_at: now(), updated_at: now() })
        .returning();
      await db.insert(schema.group_enrollments).values({
        group_id: group!.id, student_id: studentId, is_active: true, created_at: now(), updated_at: now(),
      });
      await db.insert(schema.group_course_links).values({
        group_id: group!.id, course_id: f.main.id, unlocked_lesson_count: 2, created_at: now(), updated_at: now(),
      });
      body = await (await get("/tests/mock-course", { headers: auth() })).json();
      expect(body.items.map((t: any) => t.is_accessible)).toEqual([true, true, true, false]);
      await db.delete(schema.teacher_groups).where(eq(schema.teacher_groups.id, group!.id));
    });

    test("a course that is not a mock folder is a 404 on the list and a 400 on a test", async () => {
      const [plain] = await db
        .insert(schema.courses)
        .values({ title: "Plain course [bun-test]", created_at: now(), updated_at: now() })
        .returning();
      made.push(plain!.id);

      const list = await get(`/tests/mock-course?course_id=${plain!.id}`, { headers: auth() });
      expect(list.status).toBe(404);
      expect((await list.json()).detail).toBe("Mock folder not found");

      const res = await patch(`/tests/${sat.test.id}`, {
        headers: await adminAuth(),
        json: { mock_course_id: plain!.id },
      });
      expect(res.status).toBe(400);
    });

    test("an admin files a test into a folder with PATCH", async () => {
      const f = await twoFolders();
      const res = await patch(`/tests/${f.old2.id}`, {
        headers: await adminAuth(),
        json: { mock_course_id: f.y2026.id },
      });
      expect(res.status).toBe(200);
      expect((await res.json()).mock_course_id).toBe(f.y2026.id);

      const y = await (await get(`/tests/mock-course?course_id=${f.y2026.id}`, { headers: auth() })).json();
      expect(y.items.map((t: any) => t.id)).toContain(f.old2.id);
    });
  });
});

describe("reading one test", () => {
  test("the student view carries modules and their questions", async () => {
    const res = await get(`/tests/${sat.test.id}`, { headers: auth() });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.id).toBe(sat.test.id);
    expect(body.title).toBe(sat.test.title);
    expect(body.modules.length).toBe(8);

    const rwModule1 = body.modules.find((m: any) => m.section === "reading_writing" && m.module === "module_1");
    expect(rwModule1.difficulty).toBe("standard");
    expect(rwModule1.time_limit_minutes).toBe(32);
    expect(rwModule1.questions.length).toBe(10);
    expect(rwModule1.questions.map((q: any) => q.question_number)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    );
  });

  test("a question never leaks its answer, and always carries the option defaults", async () => {
    const body = await (await get(`/tests/${sat.test.id}`, { headers: auth() })).json();
    const question = body.modules[0].questions[0];

    expect(question).not.toHaveProperty("correct_answer");
    expect(question).not.toHaveProperty("explanation");
    expect(Object.keys(question).sort()).toEqual([
      "answer_constraints",
      "id",
      "options",
      "passage",
      "question_image_alt",
      "question_image_url",
      "question_number",
      "question_text",
      "question_type",
    ]);
    // The fixture writes options without image_alt; Pydantic re-validation puts it back.
    expect(question.options[0]).toEqual({ id: "A", text: "3", image_url: null, image_alt: null });
  });

  test("the first three reading questions carry the passage", async () => {
    const body = await (await get(`/tests/${sat.test.id}`, { headers: auth() })).json();
    const rw = body.modules.find((m: any) => m.section === "reading_writing");
    expect(rw.questions.slice(0, 3).every((q: any) => q.passage !== null)).toBe(true);
    expect(rw.questions[3].passage).toBeNull();

    const passage = rw.questions[0].passage;
    expect(passage.source).toBe("Science Weekly");
    expect(passage.author).toBe("Dr. Jane Smith");
    expect(passage.word_count).toBe(60);
    expect(passage.topic_tags).toEqual(["climate", "science", "research"]);
    expect(passage.figures).toBeNull();
  });

  test("Pydantic's defaults survive onto the detail response", async () => {
    const body = await (await get(`/tests/${sat.test.id}`, { headers: auth() })).json();
    // TestResponse declares all three with defaults and this endpoint returns the bare ORM
    // object, so the counts are 0 even though the list route reports 8 and 72.
    expect(body.module_count).toBe(0);
    expect(body.total_questions).toBe(0);
    expect(body.is_accessible).toBe(true);
    // TestModule has no question_count column, so every module reports 0 beside a full array.
    for (const module of body.modules) expect(module.question_count).toBe(0);
  });

  test("a missing test is a 404", async () => {
    const res = await get("/tests/99999", { headers: auth() });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");
  });

  test("a student cannot open an unpublished test, an admin can", async () => {
    const draft = await createTest({ title: "Draft detail [bun-test]", is_published: false });
    expect((await get(`/tests/${draft.id}`, { headers: auth() })).status).toBe(404);

    const admin = await createUser({ email: "admin@test.com", role: "ADMIN", subscription: false });
    const adminRes = await get(`/tests/${draft.id}`, { headers: authHeaders(await tokenFor(admin)) });
    expect(adminRes.status).toBe(200);
    expect((await adminRes.json()).id).toBe(draft.id);
  });

  test("a premium test needs an active paid subscription", async () => {
    const premium = await createTest({ title: "Premium [bun-test]", is_premium: true });

    const denied = await get(`/tests/${premium.id}`, { headers: auth() });
    expect(denied.status).toBe(403);
    expect((await denied.json()).detail).toBe("This test requires an active premium subscription");

    await db
      .update(schema.subscriptions)
      .set({ plan: "PREMIUM", status: "ACTIVE", expires_at: null })
      .where(eq(schema.subscriptions.user_id, studentId));
    expect((await get(`/tests/${premium.id}`, { headers: auth() })).status).toBe(200);
  });

  test("an admin skips the premium gate", async () => {
    const premium = await createTest({ title: "Premium admin [bun-test]", is_premium: true });
    const admin = await createUser({ email: "admin@test.com", role: "ADMIN", subscription: false });
    const res = await get(`/tests/${premium.id}`, { headers: authHeaders(await tokenFor(admin)) });
    expect(res.status).toBe(200);
  });

  /**
   * FastAPI declares GET /tests/{test_id} above GET /tests/admin, so "admin" is swallowed by
   * the path parameter and answered with Pydantic's int_parsing error. It is an accident of
   * declaration order, but it is the contract the admin UI has always been written against.
   */
  test("/tests/admin is captured by the {test_id} route", async () => {
    const res = await get("/tests/admin", { headers: auth() });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toEqual({
      type: "int_parsing",
      loc: ["path", "test_id"],
      msg: "Input should be a valid integer, unable to parse string as an integer",
      input: "admin",
    });
  });
});

describe("opening a mock by its code", () => {
  test("an active code resolves to the test", async () => {
    const mock = await createTest({
      title: "Coded mock [bun-test]",
      is_mock: true,
      mock_code: "BUNTEST1",
      mock_status: "active",
    });

    const res = await post("/tests/access-by-code", { headers: auth(), json: { code: "buntest1 " } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(mock.id);
    expect(body.mock_code).toBe("BUNTEST1");
    // This route fills the counts in; the test has no modules, so both are 0 either way.
    expect(body.module_count).toBe(0);
    expect(body.total_questions).toBe(0);
  });

  test("a draft code does not resolve", async () => {
    await createTest({
      title: "Draft mock [bun-test]",
      is_mock: true,
      mock_code: "BUNTEST2",
      mock_status: "draft",
    });
    const res = await post("/tests/access-by-code", { headers: auth(), json: { code: "BUNTEST2" } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Invalid or expired code");
  });

  test("a missing code is a 422", async () => {
    const res = await post("/tests/access-by-code", { headers: auth(), json: {} });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["body", "code"]);
  });

  /**
   * Sittings are the replacement for the single code above, and they resolve through the same
   * route so that one code entry box serves both. The legacy branch is tried first and is
   * untouched, so every code already printed and posted still answers exactly as it did.
   */
  async function sittingFor(
    test: { id: number },
    code: string,
    status: "draft" | "active" | "closed" = "active",
  ) {
    const now = new Date().toISOString();
    await db.insert(schema.mock_sessions).values({
      test_id: test.id,
      title: "234th school",
      code,
      max_participants: 30,
      seats_taken: 0,
      status,
      opened_at: status === "draft" ? null : now,
      created_at: now,
      updated_at: now,
    });
  }

  test("a sitting's code resolves to its test, with no legacy code on it at all", async () => {
    const test = await createTest({ title: "Sitting mock [bun-test]" });
    await sittingFor(test, "BUNSIT01");

    const res = await post("/tests/access-by-code", { headers: auth(), json: { code: " bunsit01 " } });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(test.id);
    expect(body.mock_code).toBeNull();
  });

  test("a draft sitting's code does not resolve", async () => {
    const test = await createTest({ title: "Draft sitting [bun-test]" });
    await sittingFor(test, "BUNSIT02", "draft");

    const res = await post("/tests/access-by-code", { headers: auth(), json: { code: "BUNSIT02" } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Invalid or expired code");
  });

  test("an unpublished test behind a live sitting is a mistake, not a half-open door", async () => {
    const test = await createTest({ title: "Unpublished sitting [bun-test]", is_published: false });
    await sittingFor(test, "BUNSIT03");

    const res = await post("/tests/access-by-code", { headers: auth(), json: { code: "BUNSIT03" } });
    expect(res.status).toBe(404);
  });
});

// =============================================================================================
// The Test Builder — port of test_tests.py's admin half, plus the behaviour it never pinned.
// =============================================================================================

/**
 * conftest.py's `test_admin` fixture. The student half of this file creates `admin@test.com`
 * inline in two of its own cases, so this reuses the row when it is already there rather than
 * colliding with the unique index on `email`.
 */
async function adminAuth(): Promise<Record<string, string>> {
  const found = await db.query.users.findFirst({
    where: eq(schema.users.email, "admin@test.com"),
  });
  return authHeaders(await tokenFor(found ?? (await testAdmin())));
}

/** The `updated_at` the API is currently reporting for a test — the value a PATCH may stale. */
async function testStamp(id: number): Promise<string> {
  const res = await get(`/tests/${id}`, { headers: await adminAuth() });
  return (await res.json()).updated_at;
}

/** A draft test with one math module and the questions handed in, written straight to the DB. */
async function draftWithQuestions(
  title: string,
  rows: { question_number: number; question_text: string; options: unknown }[],
  overrides: Partial<typeof schema.tests.$inferInsert> = {},
) {
  const now = new Date().toISOString();
  const [test] = await db
    .insert(schema.tests)
    .values({
      title: `${title} [bun-test]`,
      test_type: "MINI_TEST",
      is_published: false,
      is_premium: false,
      order_index: 0,
      created_at: now,
      updated_at: now,
      ...overrides,
    })
    .returning();
  const [module] = await db
    .insert(schema.test_modules)
    .values({
      test_id: test!.id,
      section: "MATH",
      module: "MODULE_1",
      difficulty: "STANDARD",
      time_limit_minutes: 35,
      order_index: 0,
      created_at: now,
      updated_at: now,
    })
    .returning();
  await db.insert(schema.questions).values(
    rows.map((r) => ({
      module_id: module!.id,
      question_number: r.question_number,
      question_text: r.question_text,
      question_type: "MULTIPLE_CHOICE" as const,
      options: r.options,
      correct_answer: ["A"],
      difficulty: "MEDIUM" as const,
      times_answered: 0,
      times_correct: 0,
      created_at: now,
      updated_at: now,
    })),
  );
  return { test: test!, module: module! };
}

describe("creating a test", () => {
  test("an admin gets a 201 and a test with nothing in it yet", async () => {
    const res = await post("/tests", {
      headers: await adminAuth(),
      json: {
        title: "New Practice Test [bun-test]",
        description: "A new test for practice",
        test_type: "section_test",
        section: "math",
        time_limit_minutes: 60,
        is_published: false,
      },
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.title).toBe("New Practice Test [bun-test]");
    expect(body.test_type).toBe("section_test");
    expect(body.section).toBe("math");
    expect(body.is_published).toBe(false);

    // TestCreate's own defaults for everything the body left out.
    expect(body.is_premium).toBe(false);
    expect(body.order_index).toBe(0);
    expect(body.is_mock).toBe(false);
    expect(body.mock_code).toBeNull();
    expect(body.mock_status).toBe("draft");
    expect(body.in_mock_course).toBe(false);
    // The three enrichment fields keep TestResponse's defaults: this route never counts.
    expect(body.module_count).toBe(0);
    expect(body.total_questions).toBe(0);
    expect(body.is_accessible).toBe(true);
    // `is_hero_test` is a column, never a response field.
    expect(body).not.toHaveProperty("is_hero_test");
  });

  test("the field order is Pydantic's, not the table's", async () => {
    const res = await post("/tests", {
      headers: await adminAuth(),
      json: { title: "Ordering [bun-test]", test_type: "mini_test" },
    });
    expect(Object.keys(await res.json())).toEqual([
      "created_at",
      "updated_at",
      "title",
      "description",
      "test_type",
      "section",
      "time_limit_minutes",
      "is_published",
      "is_premium",
      "order_index",
      "is_mock",
      "mock_code",
      "mock_status",
      "in_mock_course",
      "mock_course_id",
      "unit_course_id",
      "unit_after_lesson_id",
      "id",
      "module_count",
      "total_questions",
      "is_accessible",
    ]);
  });

  test("a student cannot create one", async () => {
    const res = await post("/tests", {
      headers: auth(),
      json: { title: "Unauthorized Test [bun-test]", test_type: "mini_test" },
    });
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Insufficient permissions");
  });

  test("an anonymous caller gets 401 before the role check", async () => {
    const res = await post("/tests", { json: { title: "Anon [bun-test]", test_type: "mini_test" } });
    expect(res.status).toBe(401);
    expect((await res.json()).detail).toBe("Not authenticated");
  });

  test("a missing test_type is a 422 about the body", async () => {
    const res = await post("/tests", {
      headers: await adminAuth(),
      json: { title: "No type [bun-test]" },
    });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["body", "test_type"]);
  });
});

describe("updating a test", () => {
  test("an admin can rename it and make it premium", async () => {
    const res = await patch(`/tests/${sat.test.id}`, {
      headers: await adminAuth(),
      json: { title: "Updated Test Title [bun-test]", is_premium: true },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.title).toBe("Updated Test Title [bun-test]");
    expect(body.is_premium).toBe(true);
  });

  /**
   * `get_db` commits in dependency teardown — after the response has been serialised — and this
   * handler never flushes, so the row gets a new `updated_at` that the client is never told
   * about. Every other PATCH in this module flushes or commits and reports the fresh one.
   */
  test("the response carries the timestamp from before the write", async () => {
    const before = await testStamp(sat.test.id);
    const res = await patch(`/tests/${sat.test.id}`, {
      headers: await adminAuth(),
      json: { title: "Stale stamp [bun-test]" },
    });

    expect((await res.json()).updated_at).toBe(before);
    expect(await testStamp(sat.test.id)).not.toBe(before);
  });

  test("a patch that changes nothing writes nothing", async () => {
    const before = await testStamp(sat.test.id);
    const res = await patch(`/tests/${sat.test.id}`, {
      headers: await adminAuth(),
      json: { title: sat.test.title, is_premium: false },
    });

    expect(res.status).toBe(200);
    // No UPDATE statement, so no onupdate, so the stored row still has the old timestamp.
    expect(await testStamp(sat.test.id)).toBe(before);
  });

  test("a missing test is a 404", async () => {
    const res = await patch("/tests/99999", { headers: await adminAuth(), json: { title: "x" } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");
  });

  test("a student cannot update one", async () => {
    const res = await patch(`/tests/${sat.test.id}`, { headers: auth(), json: { title: "nope" } });
    expect(res.status).toBe(403);
  });
});

describe("deleting a test", () => {
  test("an admin gets an empty 204 and the test is gone", async () => {
    const doomed = await createTest({ title: "Test to Delete [bun-test]", is_published: false });

    const res = await del(`/tests/${doomed.id}`, { headers: await adminAuth() });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    expect((await get(`/tests/${doomed.id}`, { headers: await adminAuth() })).status).toBe(404);
  });

  test("a missing test is a 404", async () => {
    const res = await del("/tests/99999", { headers: await adminAuth() });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");
  });
});

describe("modules", () => {
  test("creating one returns 201 and takes its test_id from the path", async () => {
    const empty = await createTest({ title: "Empty Test [bun-test]" });

    const res = await post(`/tests/${empty.id}/modules`, {
      headers: await adminAuth(),
      json: {
        section: "reading_writing",
        module: "module_1",
        difficulty: "standard",
        time_limit_minutes: 32,
        order_index: 10,
        // `module.test_id = test_id` runs after the model dump, so this is simply discarded.
        test_id: 99999,
      },
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.section).toBe("reading_writing");
    expect(body.module).toBe("module_1");
    expect(body.difficulty).toBe("standard");
    expect(body.time_limit_minutes).toBe(32);
    expect(body.order_index).toBe(10);
    expect(body.explanation_video_url).toBeNull();
    expect(body.test_id).toBe(empty.id);
    expect(Object.keys(body)).toEqual([
      "created_at",
      "updated_at",
      "section",
      "module",
      "difficulty",
      "time_limit_minutes",
      "order_index",
      "explanation_video_url",
      "id",
      "test_id",
    ]);
  });

  test("a missing test is a 404", async () => {
    const res = await post("/tests/99999/modules", {
      headers: await adminAuth(),
      json: { section: "math", module: "module_1", time_limit_minutes: 35 },
    });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");
  });

  /**
   * `uq_test_module_section_difficulty` has no handler behind it in FastAPI either: the
   * IntegrityError escapes the endpoint and Starlette answers a plain-text 500.
   */
  test("a duplicate (section, module, difficulty) is an unhandled 500", async () => {
    const empty = await createTest({ title: "Duplicate module [bun-test]" });
    const body = { section: "math", module: "module_1", time_limit_minutes: 35 };
    expect((await post(`/tests/${empty.id}/modules`, { headers: await adminAuth(), json: body })).status).toBe(201);

    const res = await post(`/tests/${empty.id}/modules`, { headers: await adminAuth(), json: body });
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("Internal Server Error");
  });

  test("updating one reports the fresh timestamp", async () => {
    const detail = await (
      await get(`/tests/${sat.test.id}`, { headers: await adminAuth() })
    ).json();
    const before = detail.modules.find((m: any) => m.id === sat.first.id).updated_at;

    const res = await patch(`/tests/modules/${sat.first.id}`, {
      headers: await adminAuth(),
      json: { time_limit_minutes: 40 },
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.time_limit_minutes).toBe(40);
    expect(body.updated_at).not.toBe(before);
  });

  test("an update that changes nothing leaves the timestamp alone", async () => {
    const first = await patch(`/tests/modules/${sat.first.id}`, {
      headers: await adminAuth(),
      json: { order_index: 7 },
    });
    const stamp = (await first.json()).updated_at;

    const again = await patch(`/tests/modules/${sat.first.id}`, {
      headers: await adminAuth(),
      json: { order_index: 7 },
    });
    expect((await again.json()).updated_at).toBe(stamp);
  });

  test("a missing module is a 404 on both writes", async () => {
    expect(
      (await patch("/tests/modules/99999", { headers: await adminAuth(), json: { order_index: 1 } }))
        .status,
    ).toBe(404);
    const res = await del("/tests/modules/99999", { headers: await adminAuth() });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Module not found");
  });

  test("deleting one takes its questions with it", async () => {
    const res = await del(`/tests/modules/${sat.first.id}`, { headers: await adminAuth() });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    const listed = await get(`/tests/modules/${sat.first.id}/questions`, {
      headers: await adminAuth(),
    });
    expect(await listed.json()).toEqual([]);
  });
});

describe("questions", () => {
  const mathModule = () => sat.modules.find((m) => m.section === "MATH")!;

  test("a multiple-choice question comes back in Pydantic's field order", async () => {
    const res = await post(`/tests/modules/${sat.first.id}/questions`, {
      headers: await adminAuth(),
      json: {
        question_number: 100,
        question_text: "What is the meaning of 'ubiquitous'?",
        question_type: "multiple_choice",
        options: [
          { id: "A", text: "Rare" },
          { id: "B", text: "Present everywhere" },
          { id: "C", text: "Ancient" },
          { id: "D", text: "Modern" },
        ],
        correct_answer: ["B"],
        explanation: "Ubiquitous means present everywhere.",
        difficulty: "medium",
        domain: "craft_and_structure",
        skill_tags: ["vocabulary"],
      },
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.question_text).toBe("What is the meaning of 'ubiquitous'?");
    expect(body.correct_answer).toEqual(["B"]);
    expect(body.module_id).toBe(sat.first.id);
    expect(body.domain).toBe("craft_and_structure");
    expect(body.skill_tags).toEqual(["vocabulary"]);
    expect(body.answer_constraints).toBeNull();
    expect(body.passage).toBeNull();
    expect(body.passage_id).toBeNull();
    // ORM defaults QuestionCreate has no field for.
    expect(body.times_answered).toBe(0);
    expect(body.times_correct).toBe(0);
    // QuestionOption re-validation fills the two image keys in on every option.
    expect(body.options[0]).toEqual({ id: "A", text: "Rare", image_url: null, image_alt: null });

    expect(Object.keys(body)).toEqual([
      "created_at",
      "updated_at",
      "question_number",
      "question_text",
      "question_type",
      "question_image_url",
      "question_image_alt",
      "options",
      "correct_answer",
      "explanation",
      "explanation_image_url",
      "explanation_video_url",
      "explanation_video_start_seconds",
      "difficulty",
      "domain",
      "skill_tags",
      "answer_constraints",
      "id",
      "module_id",
      "passage_id",
      "passage",
      "times_answered",
      "times_correct",
    ]);
  });

  test("a grid-in needs no options and serves its constraints under the aliases", async () => {
    const res = await post(`/tests/modules/${mathModule().id}/questions`, {
      headers: await adminAuth(),
      json: {
        question_number: 100,
        question_text: "If x² = 64, what is the positive value of x?",
        question_type: "student_produced_response",
        correct_answer: ["8"],
        explanation: "√64 = 8",
        difficulty: "easy",
        domain: "algebra",
        skill_tags: ["square-roots", "equations"],
        answer_constraints: { min: 0, max: 100, allow_fraction: false, allow_decimal: false },
      },
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.question_type).toBe("student_produced_response");
    expect(body.correct_answer).toEqual(["8"]);
    expect(body.options).toBeNull();
    // Stored under the field names, served under the aliases, with allow_negative defaulted.
    expect(body.answer_constraints).toEqual({
      min: 0,
      max: 100,
      allow_fraction: false,
      allow_decimal: false,
      allow_negative: true,
    });
  });

  test("images ride on both the stem and the options", async () => {
    const res = await post(`/tests/modules/${sat.first.id}/questions`, {
      headers: await adminAuth(),
      json: {
        question_number: 101,
        question_text: "Which graph represents the function f(x) = x²?",
        question_type: "multiple_choice_math",
        question_image_url: "https://example.com/graphs/parabola.png",
        question_image_alt: "Four different graphs labeled A, B, C, D",
        options: [
          { id: "A", text: "Graph A", image_url: "https://example.com/a.png" },
          { id: "B", text: "Graph B", image_url: "https://example.com/b.png" },
          { id: "C", text: "Graph C", image_url: "https://example.com/c.png" },
          { id: "D", text: "Graph D", image_url: "https://example.com/d.png" },
        ],
        correct_answer: ["A"],
        difficulty: "medium",
        domain: "algebra",
      },
    });

    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.question_image_url).toBe("https://example.com/graphs/parabola.png");
    expect(body.question_image_alt).toBe("Four different graphs labeled A, B, C, D");
    expect(body.options[0]).toEqual({
      id: "A",
      text: "Graph A",
      image_url: "https://example.com/a.png",
      image_alt: null,
    });
  });

  test("a duplicate question_number in one module is an unhandled 500", async () => {
    const body = {
      question_number: 1,
      question_text: "Already taken",
      question_type: "multiple_choice",
      options: [
        { id: "A", text: "1" },
        { id: "B", text: "2" },
      ],
      correct_answer: ["A"],
    };
    const res = await post(`/tests/modules/${sat.first.id}/questions`, {
      headers: await adminAuth(),
      json: body,
    });
    expect(res.status).toBe(500);
    expect(await res.text()).toBe("Internal Server Error");
  });

  test("a missing module is a 404 on create but an empty list on read", async () => {
    const created = await post("/tests/modules/99999/questions", {
      headers: await adminAuth(),
      json: {
        question_number: 1,
        question_text: "Orphan",
        question_type: "multiple_choice",
        options: [
          { id: "A", text: "1" },
          { id: "B", text: "2" },
        ],
        correct_answer: ["A"],
      },
    });
    expect(created.status).toBe(404);
    expect((await created.json()).detail).toBe("Module not found");

    // No 404 on this one — FastAPI never looks the module up.
    const listed = await get("/tests/modules/99999/questions", { headers: await adminAuth() });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual([]);
  });

  test("the list is ordered by question_number and carries the passage", async () => {
    const res = await get(`/tests/modules/${sat.first.id}/questions`, {
      headers: await adminAuth(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((q: any) => q.question_number)).toEqual(
      Array.from({ length: 10 }, (_, i) => i + 1),
    );
    // The admin view keeps the answer and the explanation the student view strips.
    expect(body[0].correct_answer).toEqual(["B"]);
    expect(body[0].explanation).toBe("2x = 8, so x = 4");
    expect(body[0].passage.source).toBe("Science Weekly");
    expect(body[3].passage).toBeNull();
  });

  test("one question can be read on its own", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const res = await get(`/tests/questions/${first!.id}`, { headers: await adminAuth() });
    expect(res.status).toBe(200);
    expect((await res.json()).id).toBe(first!.id);

    const missing = await get("/tests/questions/99999", { headers: await adminAuth() });
    expect(missing.status).toBe(404);
    expect((await missing.json()).detail).toBe("Question not found");
  });

  test("updating one reports the fresh timestamp", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const before = (await (await get(`/tests/questions/${first!.id}`, { headers: await adminAuth() })).json())
      .updated_at;

    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { explanation: "Rewritten [bun-test]" },
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.explanation).toBe("Rewritten [bun-test]");
    expect(body.updated_at).not.toBe(before);
  });

  /**
   * Postgres hands a jsonb column back with its keys reordered by length and then bytewise, so
   * the stored option reads `id, text, image_alt, image_url` while the client resends
   * `id, text, image_url, image_alt`. Python compares dicts, which ignores key order, so this
   * must count as unchanged — no UPDATE, no new timestamp.
   */
  test("resending the options it was just served is not a change", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const served = await (
      await get(`/tests/questions/${first!.id}`, { headers: await adminAuth() })
    ).json();

    // The first PATCH is real: the fixture stored three keys per option, the API serves four.
    const written = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { options: served.options },
    });
    const stamp = (await written.json()).updated_at;

    const again = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { options: served.options },
    });
    expect((await again.json()).updated_at).toBe(stamp);
  });

  test("nulling a NOT NULL column is a 400 that names it, not a 500", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    for (const field of ["question_number", "question_text", "question_type", "correct_answer", "difficulty"]) {
      const res = await patch(`/tests/questions/${first!.id}`, {
        headers: await adminAuth(),
        json: { [field]: null },
      });
      expect(res.status).toBe(400);
      expect((await res.json()).detail).toBe(`${field} cannot be null`);
    }
  });

  test("a correct answer that names no option is refused, and nothing is written", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { correct_answer: ["Z"], explanation: "Should not land" },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(
      "The correct answer names Z, which is not one of the options (A, B, C, D)",
    );

    const [after] = await sat.questionsOf(sat.first.id);
    expect(after!.correct_answer).toEqual(["B"]);
    expect(after!.explanation).toBe("2x = 8, so x = 4");
  });

  test("an empty key on a multiple-choice question is refused", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { correct_answer: [] },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("A multiple-choice question needs a correct answer");
  });

  test("options that drop the keyed letter are refused", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: {
        options: [
          { id: "A", text: "3" },
          { id: "C", text: "5" },
        ],
      },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toContain("names B");
  });

  test("duplicate option ids are refused", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: {
        options: [
          { id: "A", text: "3" },
          { id: "B", text: "4" },
          { id: "B", text: "5" },
        ],
      },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Option ids must be unique");
  });

  test("moving the key and the options together is one valid edit", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: {
        options: [
          { id: "A", text: "3" },
          { id: "B", text: "4" },
          { id: "C", text: "5" },
        ],
        correct_answer: ["C"],
      },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).correct_answer).toEqual(["C"]);
  });

  /** "Import now, fix the key later": a stored broken key must not lock the row against edits. */
  test("a row whose stored key is already broken can still have its explanation edited", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    await db
      .update(schema.questions)
      .set({ correct_answer: ["Z"] })
      .where(eq(schema.questions.id, first!.id));

    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { explanation: "Edited around the broken key [bun-test]" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).explanation).toBe("Edited around the broken key [bun-test]");
  });

  /** The editors send the whole form back, served options and key included. */
  test("a whole-form save over a broken key goes through; touching the key does not", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    await db
      .update(schema.questions)
      .set({ correct_answer: ["Z"] })
      .where(eq(schema.questions.id, first!.id));
    const served = await (
      await get(`/tests/questions/${first!.id}`, { headers: await adminAuth() })
    ).json();

    const reworded = served.options.map((o: { text: string }, i: number) =>
      i === 0 ? { ...o, text: "Reworded option [bun-test]" } : o,
    );
    const saved = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: {
        question_type: served.question_type,
        options: reworded,
        correct_answer: served.correct_answer,
        question_text: "Reworded stem [bun-test]",
      },
    });
    expect(saved.status).toBe(200);
    const body = await saved.json();
    expect(body.question_text).toBe("Reworded stem [bun-test]");
    expect(body.options[0].text).toBe("Reworded option [bun-test]");

    const rekeyed = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { correct_answer: ["Y"] },
    });
    expect(rekeyed.status).toBe(400);

    const relabelled = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { options: served.options.map((o: { id: string }, i: number) => (i === 0 ? { ...o, id: "E" } : o)) },
    });
    expect(relabelled.status).toBe(400);
  });

  test("a grid-in keeps free-form answers: no option check applies", async () => {
    const [first] = await sat.questionsOf(mathModule().id);
    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { question_type: "student_produced_response", options: null, correct_answer: ["4", "4.0"] },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).correct_answer).toEqual(["4", "4.0"]);
  });

  test("renumbering onto a taken number is a 409 that names it", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { question_number: 2 },
    });
    expect(res.status).toBe(409);
    expect((await res.json()).detail).toBe("Question 2 already exists in this module");

    const [after] = await sat.questionsOf(sat.first.id);
    expect(after!.id).toBe(first!.id);
    expect(after!.question_number).toBe(1);
  });

  test("deleting one is an empty 204", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const res = await del(`/tests/questions/${first!.id}`, { headers: await adminAuth() });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect((await get(`/tests/questions/${first!.id}`, { headers: await adminAuth() })).status).toBe(404);

    const missing = await del("/tests/questions/99999", { headers: await adminAuth() });
    expect(missing.status).toBe(404);
  });
});

describe("the blank-question gate", () => {
  const BLANK =
    "Question has no text, no image, and/or too few options — students would see a blank " +
    "question. Add a question stem (text or image) and at least 2 usable options before saving.";

  test("a create with no stem at all is refused", async () => {
    const res = await post(`/tests/modules/${sat.first.id}/questions`, {
      headers: await adminAuth(),
      json: {
        question_number: 200,
        question_text: "",
        question_type: "multiple_choice",
        options: [
          { id: "A", text: "1" },
          { id: "B", text: "2" },
          { id: "C", text: "3" },
          { id: "D", text: "4" },
        ],
        correct_answer: ["A"],
      },
    });

    expect(res.status).toBe(400);
    const detail = (await res.json()).detail;
    expect(detail).toBe(BLANK);
    expect(detail.toLowerCase()).toContain("blank");
  });

  test("a create with a single usable option is refused", async () => {
    const res = await post(`/tests/modules/${sat.first.id}/questions`, {
      headers: await adminAuth(),
      json: {
        question_number: 201,
        question_text: "A question with only one usable option",
        question_type: "multiple_choice",
        options: [{ id: "A", text: "Only one" }],
        correct_answer: ["A"],
      },
    });

    expect(res.status).toBe(400);
    expect((await res.json()).detail.toLowerCase()).toContain("blank");
  });

  test("an image-only stem is legitimate and passes", async () => {
    const res = await post(`/tests/modules/${sat.first.id}/questions`, {
      headers: await adminAuth(),
      json: {
        question_number: 202,
        question_text: "",
        question_type: "multiple_choice",
        question_image_url: "https://example.com/graph.png",
        options: [
          { id: "A", text: "1" },
          { id: "B", text: "2" },
        ],
        correct_answer: ["A"],
      },
    });
    expect(res.status).toBe(201);
  });

  test("clearing the text of a question with no image is refused", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    expect(first!.question_image_url).toBeNull();

    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { question_text: "" },
    });

    expect(res.status).toBe(400);
    expect((await res.json()).detail.toLowerCase()).toContain("blank");
  });

  /** The gate reads the question the PATCH would leave behind, so an image makes it fine. */
  test("clearing the text of an image-only question is allowed", async () => {
    const [first] = await sat.questionsOf(sat.first.id);
    const res = await patch(`/tests/questions/${first!.id}`, {
      headers: await adminAuth(),
      json: { question_text: "", question_image_url: "https://example.com/graph.png" },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).question_text).toBe("");
  });

  test("publishing a test that owns a blank question is refused, and nothing flips", async () => {
    const { test: draft } = await draftWithQuestions("Draft With Blank Question", [
      {
        question_number: 1,
        question_text: "If x = 2, what is x + 1?",
        options: [
          { id: "A", text: "2" },
          { id: "B", text: "3" },
        ],
      },
      { question_number: 2, question_text: "", options: [] },
    ]);

    const res = await patch(`/tests/${draft.id}`, {
      headers: await adminAuth(),
      json: { is_published: true },
    });

    expect(res.status).toBe(400);
    const detail = (await res.json()).detail;
    expect(detail).toBe(
      "Cannot publish: question(s) [2] are missing text/image/options. Fix them first.",
    );
    expect(detail).toContain("2");

    const row = await db.query.tests.findFirst({ where: eq(schema.tests.id, draft.id) });
    expect(row!.is_published).toBe(false);
  });

  test("the same guard runs on in_mock_course, and lists every offender", async () => {
    const { test: draft } = await draftWithQuestions("Draft With Two Blanks", [
      { question_number: 1, question_text: "", options: [] },
      { question_number: 2, question_text: "", options: [] },
    ]);

    const res = await patch(`/tests/${draft.id}`, {
      headers: await adminAuth(),
      json: { in_mock_course: true },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(
      "Cannot publish: question(s) [1, 2] are missing text/image/options. Fix them first.",
    );
  });

  test("publishing a clean test goes through", async () => {
    const { test: draft } = await draftWithQuestions("Draft Ready To Publish", [
      {
        question_number: 1,
        question_text: "If x = 2, what is x + 1?",
        options: [
          { id: "A", text: "2" },
          { id: "B", text: "3" },
        ],
      },
    ]);

    const res = await patch(`/tests/${draft.id}`, {
      headers: await adminAuth(),
      json: { is_published: true },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).is_published).toBe(true);
  });

  /** `update_dict.get(...) and not test.…` is Python truthiness: an explicit false never gates. */
  test("unpublishing skips the gate entirely", async () => {
    const { test: draft } = await draftWithQuestions(
      "Live With Blank Question",
      [{ question_number: 1, question_text: "", options: [] }],
      { is_published: true },
    );

    const res = await patch(`/tests/${draft.id}`, {
      headers: await adminAuth(),
      json: { is_published: false },
    });
    expect(res.status).toBe(200);
    expect((await res.json()).is_published).toBe(false);
  });

  test("the audit flags what predates the gate without touching it", async () => {
    const { test: live, module } = await draftWithQuestions(
      "Already Live Test",
      [{ question_number: 1, question_text: "", options: null }],
      { is_published: true },
    );

    const res = await get("/tests/admin/content-audit/blank-questions", {
      headers: await adminAuth(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();

    const flagged = body.results.find((r: any) => r.test_id === live.id);
    expect(flagged).toBeDefined();
    expect(flagged.test_title).toBe(live.title);
    expect(flagged.module_id).toBe(module.id);
    expect(flagged.module_section).toBe("math");
    expect(flagged.questions).toEqual([
      {
        question_id: flagged.questions[0].question_id,
        question_number: 1,
        has_text: false,
        has_image: false,
        option_count: 0,
      },
    ]);
    expect(body.total_blank_questions).toBeGreaterThanOrEqual(1);
    expect(body.tests_scanned).toBeGreaterThanOrEqual(1);
    expect(body.modules_flagged).toBe(body.results.length);

    // Read-only: the blank question is still blank.
    const [still] = await db
      .select()
      .from(schema.questions)
      .where(eq(schema.questions.module_id, module.id));
    expect(still!.question_text).toBe("");
  });

  test("a draft test is never scanned — the audit is about what students can reach", async () => {
    const { test: draft } = await draftWithQuestions("Never Scanned", [
      { question_number: 1, question_text: "", options: [] },
    ]);

    const body = await (
      await get("/tests/admin/content-audit/blank-questions", { headers: await adminAuth() })
    ).json();
    expect(body.results.some((r: any) => r.test_id === draft.id)).toBe(false);
  });
});

describe("mock codes", () => {
  test("generating a code makes the test a mock and activates it", async () => {
    const before = await testStamp(sat.test.id);
    const res = await post(`/tests/${sat.test.id}/generate-code`, { headers: await adminAuth() });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.mock_code).toMatch(/^[A-Z0-9]{8}$/);
    expect(body.mock_status).toBe("active");
    expect(body.is_mock).toBe(true);
    // This route counts, unlike POST /tests.
    expect(body.module_count).toBe(8);
    expect(body.total_questions).toBe(72);
    // A brand-new code is always a real change, so the timestamp always moves.
    expect(body.updated_at).not.toBe(before);

    // And the code it minted opens the test.
    const opened = await post("/tests/access-by-code", {
      headers: auth(),
      json: { code: body.mock_code },
    });
    expect(opened.status).toBe(200);
    expect((await opened.json()).id).toBe(sat.test.id);
  });

  test("a bad status is a 400 raised before the test is even looked up", async () => {
    const res = await patch("/tests/99999/mock-status", {
      headers: await adminAuth(),
      json: { status: "paused" },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Status must be draft, active, or expired");
  });

  test("a good status on a missing test is the 404", async () => {
    const res = await patch("/tests/99999/mock-status", {
      headers: await adminAuth(),
      json: { status: "active" },
    });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");
  });

  test("the reply echoes the status and the code the row already had", async () => {
    const mock = await createTest({
      title: "Status mock [bun-test]",
      is_mock: true,
      mock_code: "BUNSTAT1",
      mock_status: "draft",
    });

    const res = await patch(`/tests/${mock.id}/mock-status`, {
      headers: await adminAuth(),
      json: { status: "expired" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "expired", mock_code: "BUNSTAT1" });

    const row = await db.query.tests.findFirst({ where: eq(schema.tests.id, mock.id) });
    expect(row!.mock_status).toBe("expired");
  });

  test("a missing status is a 422 about the body", async () => {
    const res = await patch(`/tests/${sat.test.id}/mock-status`, {
      headers: await adminAuth(),
      json: {},
    });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["body", "status"]);
  });
});

describe("the hero test", () => {
  test("featuring one clears whichever test held it before", async () => {
    const first = await createTest({ title: "Hero one [bun-test]" });
    const second = await createTest({ title: "Hero two [bun-test]" });

    const one = await patch(`/tests/${first.id}/set-hero`, { headers: await adminAuth() });
    expect(one.status).toBe(200);
    expect(await one.json()).toEqual({
      test_id: first.id,
      title: "Hero one [bun-test]",
      is_hero_test: true,
    });

    await patch(`/tests/${second.id}/set-hero`, { headers: await adminAuth() });
    const rows = await db
      .select()
      .from(schema.tests)
      .where(inArray(schema.tests.id, [first.id, second.id]));
    expect(rows.find((r) => r.id === first.id)!.is_hero_test).toBe(false);
    expect(rows.find((r) => r.id === second.id)!.is_hero_test).toBe(true);
  });

  test("an unpublished test cannot be featured", async () => {
    const draft = await createTest({ title: "Hero draft [bun-test]", is_published: false });
    const res = await patch(`/tests/${draft.id}/set-hero`, { headers: await adminAuth() });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe(
      "Only published tests can be featured on the hero page",
    );
  });

  test("clearing it answers without a title, and is safe to repeat", async () => {
    const hero = await createTest({ title: "Hero clear [bun-test]" });
    await patch(`/tests/${hero.id}/set-hero`, { headers: await adminAuth() });

    const res = await del(`/tests/${hero.id}/set-hero`, { headers: await adminAuth() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ test_id: hero.id, is_hero_test: false });

    const again = await del(`/tests/${hero.id}/set-hero`, { headers: await adminAuth() });
    expect(await again.json()).toEqual({ test_id: hero.id, is_hero_test: false });
  });

  test("both halves 404 on a missing test", async () => {
    expect((await patch("/tests/99999/set-hero", { headers: await adminAuth() })).status).toBe(404);
    expect((await del("/tests/99999/set-hero", { headers: await adminAuth() })).status).toBe(404);
  });
});

describe("the admin catalogue", () => {
  test("/tests/admin/all shows drafts too, newest first", async () => {
    const draft = await createTest({ title: "Admin draft [bun-test]", is_published: false });

    const res = await get("/tests/admin/all?page_size=500", { headers: await adminAuth() });
    expect(res.status).toBe(200);
    const body = await res.json();

    const ids = body.items.map((t: any) => t.id);
    expect(ids).toContain(draft.id);
    expect(ids).toContain(sat.test.id);
    // created_at DESC — the draft was made after the fixture.
    expect(ids.indexOf(draft.id)).toBeLessThan(ids.indexOf(sat.test.id));

    const mine = body.items.find((t: any) => t.id === sat.test.id);
    expect(mine.module_count).toBe(8);
    expect(mine.total_questions).toBe(72);
    // Never assigned by this route, so TestResponse's own default survives.
    expect(mine.is_accessible).toBe(true);
  });

  test("is_published filters the list and the total together", async () => {
    await createTest({ title: "Admin draft [bun-test]", is_published: false });

    const res = await get("/tests/admin/all?is_published=false&page_size=500", {
      headers: await adminAuth(),
    });
    const body = await res.json();
    expect(body.items.every((t: any) => t.is_published === false)).toBe(true);
    expect(body.items.some((t: any) => t.title === "Admin draft [bun-test]")).toBe(true);
    expect(body.items.some((t: any) => t.id === sat.test.id)).toBe(false);
  });

  test("an empty value is a bool_parsing 422, the way every query bool behaves", async () => {
    const res = await get("/tests/admin/all?is_published=", { headers: await adminAuth() });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["query", "is_published"]);
  });

  test("a student is refused", async () => {
    const res = await get("/tests/admin/all", { headers: auth() });
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Insufficient permissions");
  });
});

describe("the results dashboard", () => {
  async function completedAttempt(overrides: Partial<typeof schema.test_attempts.$inferInsert> = {}) {
    const now = new Date().toISOString();
    const [row] = await db
      .insert(schema.test_attempts)
      .values({
        user_id: studentId,
        test_id: sat.test.id,
        status: "COMPLETED",
        started_at: now,
        completed_at: now,
        current_question_number: 1,
        reading_writing_scaled_score: 600,
        math_scaled_score: 700,
        total_score: 1300,
        created_at: now,
        updated_at: now,
        ...overrides,
      })
      .returning();
    return row!;
  }

  test("the JSON list carries the student, the test and the scores", async () => {
    await completedAttempt();

    const res = await get("/tests/results/list", { headers: await adminAuth() });
    expect(res.status).toBe(200);
    const body = await res.json();

    const mine = body.find((r: any) => r.user_id === studentId);
    expect(mine).toBeDefined();
    expect(Object.keys(mine)).toEqual([
      "user_id",
      "full_name",
      "email",
      "phone",
      "user_created_at",
      "test_title",
      "rw_score",
      "math_score",
      "total_score",
      "completed_at",
      "is_mock",
    ]);
    expect(mine.full_name).toBe("Test Student");
    expect(mine.email).toBe("student@test.com");
    // `phone` is NULL on the fixture; the route sends "" rather than null.
    expect(mine.phone).toBe("");
    expect(mine.test_title).toBe(sat.test.title);
    expect(mine.rw_score).toBe(600);
    expect(mine.math_score).toBe(700);
    expect(mine.total_score).toBe(1300);
    expect(mine.is_mock).toBe(false);
    // `.isoformat()` without Pydantic, so the offset is spelled out rather than abbreviated.
    expect(mine.completed_at).toMatch(/\+00:00$/);
  });

  test("mock_only keeps only the attempts on mock-course tests", async () => {
    await completedAttempt();

    const all = await (await get("/tests/results/list", { headers: await adminAuth() })).json();
    expect(all.some((r: any) => r.user_id === studentId)).toBe(true);

    const mock = await (
      await get("/tests/results/list?mock_only=true", { headers: await adminAuth() })
    ).json();
    expect(mock.some((r: any) => r.user_id === studentId)).toBe(false);

    await db
      .update(schema.tests)
      .set({ in_mock_course: true })
      .where(eq(schema.tests.id, sat.test.id));
    const after = await (
      await get("/tests/results/list?mock_only=true", { headers: await adminAuth() })
    ).json();
    expect(after.some((r: any) => r.user_id === studentId)).toBe(true);
  });

  test("an in-progress attempt never reaches either route", async () => {
    await completedAttempt({ status: "IN_PROGRESS", completed_at: null });
    const body = await (await get("/tests/results/list", { headers: await adminAuth() })).json();
    expect(body.some((r: any) => r.user_id === studentId)).toBe(false);
  });

  test("the CSV is hand-built: a header line and one comma-stripped row per attempt", async () => {
    await completedAttempt();

    const res = await get("/tests/results/export", { headers: await adminAuth() });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(res.headers.get("content-disposition")).toBe(
      "attachment; filename=all_test_results.csv",
    );

    const lines = (await res.text()).split("\n");
    expect(lines[0]).toBe("Name,Email,Phone,Test,RW Score,Math Score,Total Score,Completed At");

    const mine = lines.find((l) => l.includes("student@test.com"))!;
    const cells = mine.split(",");
    expect(cells[0]).toBe("Test Student");
    expect(cells[1]).toBe("student@test.com");
    expect(cells[2]).toBe("");
    // The fixture title contains no comma; `_safe` would have turned one into a space.
    expect(cells[3]).toBe(sat.test.title);
    expect(cells[4]).toBe("600");
    expect(cells[5]).toBe("700");
    expect(cells[6]).toBe("1300");
    expect(cells[7]).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);
  });

  test("a comma in the test title becomes a space rather than a quoted field", async () => {
    await db
      .update(schema.tests)
      .set({ title: "Comma, Title [bun-test]" })
      .where(eq(schema.tests.id, sat.test.id));
    await completedAttempt();

    const text = await (await get("/tests/results/export", { headers: await adminAuth() })).text();
    expect(text).toContain("Comma  Title [bun-test]");
    expect(text).not.toContain('"Comma, Title');
  });

  test("mock_only renames the file as well as filtering it", async () => {
    const res = await get("/tests/results/export?mock_only=true", { headers: await adminAuth() });
    expect(res.headers.get("content-disposition")).toBe(
      "attachment; filename=mock_test_results.csv",
    );
    // The fixture test is not in the mock course, so its attempt is filtered out.
    const text = await res.text();
    expect(text.split("\n")[0]).toBe(
      "Name,Email,Phone,Test,RW Score,Math Score,Total Score,Completed At",
    );
    expect(text).not.toContain("student@test.com");
  });

  describe("a student with no phone on their profile", () => {
    const SOURCE = `bun-test-results-${process.pid}`;
    let sheetRow = 0;
    const ledger = (cols: Record<string, unknown>) =>
      sql`INSERT INTO manual_sales ${sql({ source: SOURCE, sheet_row: ++sheetRow, full_name: "Ledger Pupil", ...cols })}`;
    afterEach(async () => {
      await sql`DELETE FROM manual_sales WHERE source = ${SOURCE}`;
    });

    async function listedPhone(): Promise<string> {
      const body = await (await get("/tests/results/list", { headers: await adminAuth() })).json();
      return body.find((r: any) => r.user_id === studentId).phone;
    }

    test("gets the number their sale was recorded under, in the list and the CSV", async () => {
      await completedAttempt();
      // The sheet import links no account and keeps bare digits; the e-mail is what matches.
      await ledger({ email: "student@test.com", phone: "998901234567" });
      expect(await listedPhone()).toBe("+998901234567");

      const text = await (await get("/tests/results/export", { headers: await adminAuth() })).text();
      const cells = text.split("\n").find((l) => l.includes("student@test.com"))!.split(",");
      expect(cells[2]).toBe("+998901234567");
    });

    test("a sale made to the account beats a newer one that only shares its e-mail", async () => {
      await completedAttempt();
      await ledger({ user_id: studentId, phone: "998901111111" });
      await ledger({ email: "student@test.com", phone: "998902222222" });
      expect(await listedPhone()).toBe("+998901111111");
    });

    test("a blank profile phone counts as none, and the newest matching sale wins", async () => {
      await db.update(schema.users).set({ phone: "  " }).where(eq(schema.users.id, studentId));
      await completedAttempt();
      await ledger({ email: "student@test.com", phone: "998901111111" });
      await ledger({ email: "student@test.com", phone: "998902222222" });
      expect(await listedPhone()).toBe("+998902222222");
    });

    test("never another account's sale, a forgotten row, or the second number", async () => {
      await completedAttempt();
      const other = await createUser({ email: `results-other-${process.pid}@test.com` });
      await ledger({ user_id: other.id, email: "student@test.com", phone: "998903333333" });
      // `phone_2` is often a parent's, and admin pages never show a parent's number unmasked.
      await ledger({ email: "student@test.com", phone_2: "998904444444" });
      await ledger({
        email: "student@test.com",
        phone: "998905555555",
        full_name: null,
        personal_data_removed_at: new Date().toISOString(),
      });
      expect(await listedPhone()).toBe("");
    });

    test("the profile's own number is never replaced", async () => {
      await db
        .update(schema.users)
        .set({ phone: "+998 90 000 00 00" })
        .where(eq(schema.users.id, studentId));
      await completedAttempt();
      await ledger({ user_id: studentId, phone: "998901111111" });
      expect(await listedPhone()).toBe("+998 90 000 00 00");
    });
  });

  test("a student is refused both", async () => {
    expect((await get("/tests/results/list", { headers: auth() })).status).toBe(403);
    expect((await get("/tests/results/export", { headers: auth() })).status).toBe(403);
  });
});
