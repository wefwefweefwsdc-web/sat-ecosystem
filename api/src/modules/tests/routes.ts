import { contentVersion } from "../checker/activity";
/**
 * Port of backend/app/api/v1/endpoints/tests.py — the test catalogue and the Test Builder.
 *
 * Route order is copied from the Python file on purpose: "/mock-course" and
 * "/access-by-code" are declared before "/:test_id", but "/admin" is declared *after* it,
 * which is why GET /tests/admin answers 422 int_parsing on both servers rather than 401.
 * That is a FastAPI declaration-order accident, and reproducing it keeps the contract honest.
 * Every admin route below follows in the same relative order for the same reason —
 * PATCH /tests/modules/mock-status, for instance, is a 422 about `module_id` on both.
 */
import { Hono } from "hono";
import { and, asc, desc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  AccessByCodeRequest,
  AdminTestListQuery,
  MockCourseQuery,
  MockStatusRequest,
  QuestionCreate,
  QuestionUpdate,
  TestCreate,
  TestListQuery,
  TestModuleCreate,
  TestModuleUpdate,
  TestResultsQuery,
  TestUpdate,
} from "@sat/contracts";
import type {
  BlankQuestionAudit,
  BlankQuestionModule,
  HeroTestResponse,
  MockCourseListResponse,
  MockStatusResponse,
  QuestionAdminView,
  TestDetailResponse,
  TestDetailStudentResponse,
  TestListResponse,
  TestModuleWithQuestions,
  TestResultRow,
} from "@sat/contracts";
import { db, schema, sql as rawSql } from "../../db/client";
import {
  apiDifficultyToDb,
  apiDomainToDb,
  apiModuleToDb,
  apiQuestionDifficultyToDb,
  apiQuestionTypeToDb,
  apiSectionToDb,
  apiTestTypeToDb,
  dbDifficultyToApi,
  dbModuleToApi,
  dbQuestionTypeToApi,
  dbSectionToApi,
} from "../../lib/enums";
import { badRequest, conflict, forbidden, notFound } from "../../lib/errors";
import { pgErrorOf } from "../../lib/pgError";
import { isQuestionUnusable } from "../../lib/questionQuality";
import { changedOnly, definedOnly, generatePersonalCode, iso, pyIsoformat } from "../../lib/serialize";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, contentEditor, type AuthEnv } from "../../middleware/auth";
import { toStudentQuestion } from "../attempts/service";
import { BLANK_QUESTION, prepareQuestionPatch } from "../questions/edit";
import { findSessionByCode } from "../mockSessions/service";
import { unitTestAttemptConfig } from "../courses/unitTests";
import {
  countsFor,
  hasPremium,
  isMockAccessible,
  listOrder,
  mockAccessFor,
  mockOrder,
  toModuleResponse,
  toQuestionResponse,
  toTestResponse,
  type PassageRow,
  type QuestionRow,
  type Test,
} from "./service";
import { loadMockFolders, placeInFolders } from "./mockFolders";

const { courses, passages, questions, test_attempts, test_modules, tests, users } = schema;

/** A test may only be filed under a course that is a mock folder. NULL (the main folder) is fine. */
async function assertMockFolder(courseId: number | null | undefined): Promise<void> {
  if (courseId === null || courseId === undefined) return;
  const course = await db.query.courses.findFirst({ where: eq(courses.id, courseId) });
  if (!course) throw badRequest("Mock folder not found");
  if (!course.is_mock_course) throw badRequest(`"${course.title}" is not a mock folder`);
}

/**
 * The test behind a *sitting* code, or null. The second half of /access-by-code.
 *
 * This branch does check `is_published`, which the legacy branch above deliberately does not:
 * legacy codes predate the check, and removing it now would lock a school out of a code already
 * in the post — whereas a sitting is minted against a test an admin picked off a list, so an
 * unpublished one is a mistake worth reporting as an invalid code rather than a half-open door.
 */
async function testBehindSittingCode(code: string): Promise<Test | null> {
  const hit = await findSessionByCode(code);
  if (!hit || hit.row.status !== "active") return null;
  const test = await db.query.tests.findFirst({
    where: and(eq(tests.id, hit.row.test_id), eq(tests.is_published, true)),
  });
  return test ?? null;
}

export const testsRoutes = new Hono<AuthEnv>()

  /** The catalogue every student dashboard loads. `is_accessible` is unconditionally true here. */
  .get("/", activeUser, validate("query", TestListQuery), async (c) => {
    const { page, page_size, test_type, section, is_premium } = c.req.valid("query");

    // A course unit test is reached from its course page only (courses/unitTests.ts).
    const filters = [eq(tests.is_published, true), isNull(tests.unit_course_id)];
    if (test_type) filters.push(eq(tests.test_type, apiTestTypeToDb[test_type]));
    if (section) filters.push(eq(tests.section, apiSectionToDb[section]));
    if (is_premium !== undefined) filters.push(eq(tests.is_premium, is_premium));
    const where = and(...filters);

    const [totals] = await db.select({ n: sql<number>`count(*)::int` }).from(tests).where(where);
    const total = totals?.n ?? 0;

    const rows = await db
      .select()
      .from(tests)
      .where(where)
      .orderBy(...listOrder)
      .limit(page_size)
      .offset((page - 1) * page_size);

    const counts = await countsFor(rows.map((t) => t.id));
    const body: TestListResponse = {
      total,
      page,
      page_size,
      total_pages: Math.floor((total + page_size - 1) / page_size),
      items: rows.map((t) => {
        const n = counts.get(t.id);
        return toTestResponse(t, {
          module_count: n?.modules ?? 0,
          total_questions: n?.questions ?? 0,
          is_accessible: true,
        });
      }),
    };
    return c.json(body);
  })

  /**
   * The mock folders. The first mock of each folder is free, the rest sit behind a
   * subscription, an enrolment in that folder, a group link to it, or an explicit grant.
   * `?course_id=` narrows the list to one folder; each item's `mock_course_id` is the folder
   * it is shown in (see ./mockFolders for where an unfiled test goes).
   */
  .get("/mock-course", activeUser, validate("query", MockCourseQuery), async (c) => {
    const user = c.get("user");
    const { course_id } = c.req.valid("query");
    const folders = await loadMockFolders();
    if (course_id !== undefined && !folders.ids.has(course_id)) {
      throw notFound("Mock folder not found");
    }

    const all = await db
      .select()
      .from(tests)
      .where(and(eq(tests.is_published, true), eq(tests.in_mock_course, true)))
      .orderBy(...mockOrder);
    const places = placeInFolders(folders, all);
    const rows = all
      .map((test, i) => ({ test, ...places[i]! }))
      .filter((r) => course_id === undefined || r.folder === course_id);

    const access = await mockAccessFor(user);
    const counts = await countsFor(rows.map((r) => r.test.id));

    const perFolder = new Map<number, number>();
    for (const r of rows) {
      if (r.folder !== null) perFolder.set(r.folder, (perFolder.get(r.folder) ?? 0) + 1);
    }
    if (course_id !== undefined && !perFolder.has(course_id)) perFolder.set(course_id, 0);
    const folderRows = perFolder.size
      ? await db
          .select({ id: courses.id, title: courses.title })
          .from(courses)
          .where(inArray(courses.id, [...perFolder.keys()]))
          .orderBy(asc(courses.id))
      : [];

    const body: MockCourseListResponse = {
      total: rows.length,
      page: 1,
      // FastAPI sends `page_size: len(items) or 1`, so an empty course reports 1, not 0.
      page_size: rows.length || 1,
      total_pages: 1,
      items: rows.map(({ test, folder, idx }) => {
        const n = counts.get(test.id);
        return toTestResponse(test, {
          module_count: n?.modules ?? 0,
          total_questions: n?.questions ?? 0,
          is_accessible: isMockAccessible(access, test, idx, folder),
          mock_course_id: folder,
        });
      }),
      folders: folderRows.map((f) => ({
        id: f.id,
        title: f.title,
        test_count: perFolder.get(f.id) ?? 0,
      })),
    };
    return c.json(body);
  })

  /**
   * Open a mock by the short code an admin handed out. Only `active` codes resolve.
   *
   * Two kinds of code arrive here. The legacy one lives on `tests.mock_code`, and its branch is
   * first and unchanged — every code already printed and posted to a school resolves exactly as
   * it did before sittings existed, including the deliberate absence of an `is_published` check
   * that `api/test/tests.test.ts` asserts. A sitting code falls through to the second branch.
   *
   * Neither branch claims a seat: this stays a pure read, which is what lets the join screen
   * show "234th school · 12 of 30 seats taken" before anything is written. Claiming happens at
   * POST /mock-sessions/join.
   */
  .post("/access-by-code", activeUser, validate("json", AccessByCodeRequest), async (c) => {
    const { code } = c.req.valid("json");
    const legacy = await db.query.tests.findFirst({
      where: and(eq(tests.mock_code, code.toUpperCase().trim()), eq(tests.mock_status, "active")),
    });
    const test = legacy ?? (await testBehindSittingCode(code));
    if (!test) throw notFound("Invalid or expired code");

    const counts = await countsFor([test.id]);
    const n = counts.get(test.id);
    return c.json(
      toTestResponse(test, { module_count: n?.modules ?? 0, total_questions: n?.questions ?? 0 }),
    );
  })

  /**
   * The student view of one test: modules with their questions, never a correct answer.
   * Admins additionally see unpublished tests and skip the premium gate.
   */
  .get("/:test_id", activeUser, async (c) => {
    const testId = pathInt(c, "test_id");
    const user = c.get("user");
    const isAdmin = user.role === "ADMIN";

    const test = await db.query.tests.findFirst({
      where: isAdmin ? eq(tests.id, testId) : and(eq(tests.id, testId), eq(tests.is_published, true)),
    });
    if (!test) throw notFound("Test not found");

    // A unit test opens with the lesson it follows — the same gate as starting it.
    if (test.unit_course_id !== null && !isAdmin) await unitTestAttemptConfig(user, test);

    if (test.is_premium && !isAdmin && !(await hasPremium(user.id))) {
      throw forbidden("This test requires an active premium subscription");
    }

    // Test.modules carries no order_by, so FastAPI's order is raw Postgres physical order.
    // Insertion order is the only stable reading of that, and it is what a test builder
    // produces, so the new API pins it.
    const modules = await modulesOf(test.id);
    const qRows = await questionsOf(modules.map((m) => m.id));
    const passageById = await passagesFor(qRows);

    const byModule = new Map<number, TestModuleWithQuestions["questions"]>();
    for (const q of qRows) {
      const list = byModule.get(q.module_id) ?? [];
      list.push(toStudentQuestion(q, passageOf(q, passageById)));
      byModule.set(q.module_id, list);
    }

    const body: TestDetailStudentResponse = {
      ...toTestResponse(test),
      modules: modules.map((m) => ({
        created_at: iso(m.created_at),
        updated_at: iso(m.updated_at),
        section: dbSectionToApi[m.section as keyof typeof dbSectionToApi],
        module: dbModuleToApi[m.module as keyof typeof dbModuleToApi],
        difficulty: dbDifficultyToApi[m.difficulty as keyof typeof dbDifficultyToApi],
        time_limit_minutes: m.time_limit_minutes,
        order_index: m.order_index,
        explanation_video_url: m.explanation_video_url,
        id: m.id,
        test_id: m.test_id,
        question_count: 0,
        questions: byModule.get(m.id) ?? [],
      })),
    };
    return c.json(body);
  })

  // === Admin endpoints ===

  /**
   * GET /tests/admin and GET /tests/admin/all — one body behind two decorators.
   *
   * `/tests/admin` never reaches this: GET /:test_id is declared above it in the Python file
   * and therefore registered above it here, so the single segment "admin" lands on the student
   * detail route and answers 422 int_parsing. `/tests/admin/all` has two segments and no such
   * rival, which is why the admin UI calls that one.
   */
  .get("/admin", adminUser, validate("query", AdminTestListQuery), async (c) =>
    c.json(await listAllTests(c.req.valid("query"))),
  )
  .get("/admin/all", adminUser, validate("query", AdminTestListQuery), async (c) =>
    c.json(await listAllTests(c.req.valid("query"))),
  )

  /**
   * The Test Builder's read: one test with every module, every question, every correct answer.
   * FastAPI hands the bare ORM object to TestDetailResponse, so module_count, total_questions,
   * is_accessible and each module's question_count stay at the schema defaults.
   */
  .get("/admin/:test_id", adminUser, async (c) => {
    const testId = pathInt(c, "test_id");
    const test = await db.query.tests.findFirst({ where: eq(tests.id, testId) });
    if (!test) throw notFound("Test not found");

    const modules = await modulesOf(test.id);
    const qRows = await questionsOf(modules.map((m) => m.id));
    const passageById = await passagesFor(qRows);

    const byModule = new Map<number, QuestionAdminView[]>();
    for (const q of qRows) {
      const list = byModule.get(q.module_id) ?? [];
      list.push(toQuestionResponse(q, passageOf(q, passageById)));
      byModule.set(q.module_id, list);
    }

    const body: TestDetailResponse = {
      ...toTestResponse(test),
      modules: modules.map((m) => ({
        ...toModuleResponse(m),
        question_count: 0,
        questions: byModule.get(m.id) ?? [],
      })),
    };
    return c.json(body);
  })

  /**
   * A read-only sweep of everything a student can already reach, for the questions that predate
   * the publish-time gate below. It reports; it fixes nothing.
   */
  .get("/admin/content-audit/blank-questions", adminUser, async (c) => {
    const testRows = await db
      .select()
      .from(tests)
      .where(or(eq(tests.is_published, true), eq(tests.in_mock_course, true)))
      .orderBy(tests.id);

    const moduleRows = testRows.length
      ? await db
          .select()
          .from(test_modules)
          .where(
            inArray(
              test_modules.test_id,
              testRows.map((t) => t.id),
            ),
          )
          .orderBy(test_modules.id)
      : [];
    const qRows = await questionsOf(moduleRows.map((m) => m.id));

    const questionsByModule = new Map<number, QuestionRow[]>();
    for (const q of qRows) {
      const list = questionsByModule.get(q.module_id) ?? [];
      list.push(q);
      questionsByModule.set(q.module_id, list);
    }
    const modulesByTest = new Map<number, typeof moduleRows>();
    for (const m of moduleRows) {
      const list = modulesByTest.get(m.test_id) ?? [];
      list.push(m);
      modulesByTest.set(m.test_id, list);
    }

    // Test by test, then module by module — the order the two nested Python loops produce.
    const results: BlankQuestionModule[] = [];
    for (const test of testRows) {
      for (const m of modulesByTest.get(test.id) ?? []) {
        const bad = (questionsByModule.get(m.id) ?? []).filter(unusable);
        if (bad.length === 0) continue;
        results.push({
          test_id: test.id,
          test_title: test.title,
          module_id: m.id,
          module_section: dbSectionToApi[m.section as keyof typeof dbSectionToApi],
          questions: bad.map((q) => ({
            question_id: q.id,
            question_number: q.question_number,
            has_text: !!q.question_text.trim(),
            has_image: !!q.question_image_url,
            option_count: len(q.options),
          })),
        });
      }
    }

    const body: BlankQuestionAudit = {
      tests_scanned: testRows.length,
      modules_flagged: results.length,
      total_blank_questions: results.reduce((sum, m) => sum + m.questions.length, 0),
      results,
    };
    return c.json(body);
  })

  /** A test starts empty: no modules, no questions, and the three enrichment fields at 0/0/true. */
  .post("/", adminUser, validate("json", TestCreate), async (c) => {
    const data = c.req.valid("json");
    await assertMockFolder(data.mock_course_id);
    const now = nowIso();
    const [row] = await db
      .insert(tests)
      .values({
        title: data.title,
        description: data.description,
        test_type: apiTestTypeToDb[data.test_type],
        section: data.section ? apiSectionToDb[data.section] : null,
        time_limit_minutes: data.time_limit_minutes,
        is_published: data.is_published,
        is_premium: data.is_premium,
        order_index: data.order_index,
        is_mock: data.is_mock,
        mock_code: data.mock_code,
        mock_status: data.mock_status,
        in_mock_course: data.in_mock_course,
        mock_course_id: data.mock_course_id,
        // TestCreate cannot set it and the column is NOT NULL; the ORM default is False.
        is_hero_test: false,
        created_at: now,
        updated_at: now,
      })
      .returning();
    return c.json(toTestResponse(row!), 201);
  })

  /**
   * Publishing is the last gate before real students see a test, so going live re-runs the
   * quality check across every question the test owns.
   *
   * The response carries a **stale** `updated_at`: FastAPI never flushes here, and `get_db`
   * commits in dependency teardown — after the response has been serialised. The row does get
   * the new timestamp; the client is told the old one. Reproduced by answering from the loaded
   * row with the patch spread over it.
   */
  .patch("/:test_id", adminUser, validate("json", TestUpdate), async (c) => {
    const testId = pathInt(c, "test_id");
    const row = await db.query.tests.findFirst({ where: eq(tests.id, testId) });
    if (!row) throw notFound("Test not found");

    const patch = definedOnly(c.req.valid("json") as Record<string, unknown>);
    await assertMockFolder(patch.mock_course_id as number | null | undefined);

    // `update_dict.get(...) and not test.…` — Python truthiness, so an explicit false is not
    // "going live", and neither is a field the client left out.
    const goingLive =
      (patch.is_published === true && !row.is_published) ||
      (patch.in_mock_course === true && !row.in_mock_course);
    if (goingLive) {
      const bad = (await questionsOf((await modulesOf(testId)).map((m) => m.id)))
        .filter(unusable)
        .map((q) => q.question_number)
        .sort((a, b) => a - b);
      if (bad.length > 0) {
        throw badRequest(
          `Cannot publish: question(s) [${bad.join(", ")}] are missing text/image/options. ` +
            "Fix them first.",
        );
      }
    }

    // `section` is nullable but `test_type` is not, so an explicit null on the latter reaches
    // Postgres and becomes a 500 — which is precisely what FastAPI does with it.
    const assigned = {
      ...patch,
      ...(patch.test_type !== undefined
        ? { test_type: patch.test_type ? apiTestTypeToDb[patch.test_type as ApiTestTypeIn] : null }
        : {}),
      ...(patch.section !== undefined
        ? { section: patch.section ? apiSectionToDb[patch.section as ApiSectionIn] : null }
        : {}),
    };
    const changed = changedOnly(assigned, row as unknown as Record<string, unknown>);
    if (Object.keys(changed).length > 0) {
      await db
        .update(tests)
        .set({ ...changed, updated_at: nowIso() })
        .where(eq(tests.id, testId));
    }
    return c.json(toTestResponse({ ...row, ...changed } as Test));
  })

  .delete("/:test_id", adminUser, async (c) => {
    const testId = pathInt(c, "test_id");
    const row = await db.query.tests.findFirst({ where: eq(tests.id, testId) });
    if (!row) throw notFound("Test not found");
    await db.delete(tests).where(eq(tests.id, testId));
    return c.body(null, 204, { "content-type": "application/json" });
  })

  // === Module endpoints ===

  /**
   * `module.test_id = test_id` runs after `TestModule(**data.model_dump())`, so whatever
   * `test_id` the body carried is discarded in favour of the path.
   *
   * A second module with the same (section, module, difficulty) violates
   * `uq_test_module_section_difficulty`, which nothing catches: FastAPI answers a plain-text
   * 500, and so does this — the error reaches the handler of last resort untouched.
   */
  .post("/:test_id/modules", adminUser, validate("json", TestModuleCreate), async (c) => {
    const testId = pathInt(c, "test_id");
    const data = c.req.valid("json");
    const test = await db.query.tests.findFirst({ where: eq(tests.id, testId) });
    if (!test) throw notFound("Test not found");

    const now = nowIso();
    const [row] = await db
      .insert(test_modules)
      .values({
        test_id: testId,
        section: apiSectionToDb[data.section],
        module: apiModuleToDb[data.module],
        difficulty: apiDifficultyToDb[data.difficulty],
        time_limit_minutes: data.time_limit_minutes,
        order_index: data.order_index,
        explanation_video_url: data.explanation_video_url,
        created_at: now,
        updated_at: now,
      })
      .returning();
    return c.json(toModuleResponse(row!), 201);
  })

  /** Unlike the test PATCH above, this one commits and refreshes, so `updated_at` is fresh. */
  .patch("/modules/:module_id", adminUser, validate("json", TestModuleUpdate), async (c) => {
    const moduleId = pathInt(c, "module_id");
    const row = await db.query.test_modules.findFirst({ where: eq(test_modules.id, moduleId) });
    if (!row) throw notFound("Module not found");

    const patch = definedOnly(c.req.valid("json") as Record<string, unknown>);
    const assigned = {
      ...patch,
      ...(patch.section !== undefined
        ? { section: patch.section ? apiSectionToDb[patch.section as ApiSectionIn] : null }
        : {}),
      ...(patch.module !== undefined
        ? { module: patch.module ? apiModuleToDb[patch.module as ApiModuleIn] : null }
        : {}),
      ...(patch.difficulty !== undefined
        ? { difficulty: patch.difficulty ? apiDifficultyToDb[patch.difficulty as ApiDifficultyIn] : null }
        : {}),
    };
    const changed = changedOnly(assigned, row as unknown as Record<string, unknown>);
    if (Object.keys(changed).length === 0) return c.json(toModuleResponse(row));

    const [fresh] = await db
      .update(test_modules)
      .set({ ...changed, updated_at: nowIso() })
      .where(eq(test_modules.id, moduleId))
      .returning();
    return c.json(toModuleResponse(fresh!));
  })

  .delete("/modules/:module_id", adminUser, async (c) => {
    const moduleId = pathInt(c, "module_id");
    const row = await db.query.test_modules.findFirst({ where: eq(test_modules.id, moduleId) });
    if (!row) throw notFound("Module not found");
    await db.delete(test_modules).where(eq(test_modules.id, moduleId));
    return c.body(null, 204, { "content-type": "application/json" });
  })

  // === Question endpoints ===

  /**
   * The quality gate runs on the body, before anything is written — a question with no stem, or
   * with fewer than two answerable options, is refused rather than stored and hidden later.
   *
   * `uq_module_question_number` is the other way a create fails, and like the module constraint
   * above it is left to become a 500, exactly as in FastAPI.
   */
  .post("/modules/:module_id/questions", adminUser, validate("json", QuestionCreate), async (c) => {
    const moduleId = pathInt(c, "module_id");
    const data = c.req.valid("json");
    const module = await db.query.test_modules.findFirst({ where: eq(test_modules.id, moduleId) });
    if (!module) throw notFound("Module not found");

    if (
      isQuestionUnusable(data.question_text, data.question_image_url, data.options, data.question_type)
    ) {
      throw badRequest(BLANK_QUESTION);
    }

    const now = nowIso();
    const [row] = await db
      .insert(questions)
      .values({
        module_id: moduleId,
        question_number: data.question_number,
        question_text: data.question_text,
        question_type: apiQuestionTypeToDb[data.question_type],
        question_image_url: data.question_image_url,
        question_image_alt: data.question_image_alt,
        passage_id: data.passage_id,
        options: data.options,
        correct_answer: data.correct_answer,
        explanation: data.explanation,
        explanation_image_url: data.explanation_image_url,
        explanation_video_url: data.explanation_video_url,
        explanation_video_start_seconds: data.explanation_video_start_seconds,
        difficulty: apiQuestionDifficultyToDb[data.difficulty],
        domain: data.domain ? apiDomainToDb[data.domain] : null,
        skill_tags: data.skill_tags,
        answer_constraints: data.answer_constraints,
        // ORM defaults QuestionCreate has no field for.
        times_answered: 0,
        times_correct: 0,
        is_official: false,
        table_data: null,
        created_at: now,
        updated_at: now,
      })
      .returning();
    return c.json(toQuestionResponse(row!, await passageById(row!.passage_id)), 201);
  })

  /** No 404 here: an unknown module id is an empty list, not an error. */
  .get("/modules/:module_id/questions", adminUser, async (c) => {
    const moduleId = pathInt(c, "module_id");
    const rows = await db
      .select()
      .from(questions)
      .where(eq(questions.module_id, moduleId))
      .orderBy(questions.question_number);
    const byId = await passagesFor(rows);
    return c.json(rows.map((q) => toQuestionResponse(q, passageOf(q, byId))));
  })

  .get("/questions/:question_id", contentEditor, async (c) => {
    const questionId = pathInt(c, "question_id");
    const row = await db.query.questions.findFirst({ where: eq(questions.id, questionId) });
    if (!row) throw notFound("Question not found");
    const passage = await passageById(row.passage_id);
    return c.json({ ...toQuestionResponse(row, passage), edit_version: contentVersion({row,passage}) });
  })

  /**
   * The gate reads the question the PATCH would leave behind, not just the fields it carries —
   * clearing the text of an image-only question is fine, clearing it on one without an image is
   * not. An explicit `"options": null` is a value, so it is checked like any other.
   *
   * `prepareQuestionPatch` also refuses what used to be written as sent: a null on a NOT NULL
   * column (a 500) and a multiple-choice key naming an id that is not an option (silently
   * marking every pupil wrong). A number already taken in the module is a 409, not a 500.
   */
  .patch("/questions/:question_id", adminUser, validate("json", QuestionUpdate), async (c) => {
    const questionId = pathInt(c, "question_id");
    const row = await db.query.questions.findFirst({ where: eq(questions.id, questionId) });
    if (!row) throw notFound("Question not found");

    const patch = definedOnly(c.req.valid("json") as Record<string, unknown>);
    const assigned = prepareQuestionPatch(row, patch);
    const changed = changedOnly(assigned, row as unknown as Record<string, unknown>);
    if (Object.keys(changed).length === 0) {
      return c.json(toQuestionResponse(row, await passageById(row.passage_id)));
    }

    // The flush assigns TimestampMixin's Python-side onupdate before the response is built, so
    // unlike PATCH /tests/{id} this one does report the new timestamp.
    let fresh: QuestionRow | undefined;
    try {
      [fresh] = await db
        .update(questions)
        .set({ ...changed, updated_at: nowIso() })
        .where(eq(questions.id, questionId))
        .returning();
    } catch (e) {
      const pg = pgErrorOf(e);
      if (pg?.code === "23505" && pg.constraint === "uq_module_question_number") {
        throw conflict(`Question ${String(changed.question_number)} already exists in this module`);
      }
      throw e;
    }
    return c.json(toQuestionResponse(fresh!, await passageById(fresh!.passage_id)));
  })

  .delete("/questions/:question_id", adminUser, async (c) => {
    const questionId = pathInt(c, "question_id");
    const row = await db.query.questions.findFirst({ where: eq(questions.id, questionId) });
    if (!row) throw notFound("Question not found");
    await db.delete(questions).where(eq(questions.id, questionId));
    return c.body(null, 204, { "content-type": "application/json" });
  })

  // === Mock test endpoints ===

  /**
   * A fresh eight-character code every time, so the row always changes and `updated_at` always
   * moves — and `mock_status` is forced to "active" whatever it was.
   */
  .post("/:test_id/generate-code", adminUser, async (c) => {
    const testId = pathInt(c, "test_id");
    const row = await db.query.tests.findFirst({ where: eq(tests.id, testId) });
    if (!row) throw notFound("Test not found");

    const [fresh] = await db
      .update(tests)
      .set({
        mock_code: generatePersonalCode(),
        mock_status: "active",
        is_mock: true,
        updated_at: nowIso(),
      })
      .where(eq(tests.id, testId))
      .returning();

    const n = (await countsFor([testId])).get(testId);
    return c.json(
      toTestResponse(fresh!, { module_count: n?.modules ?? 0, total_questions: n?.questions ?? 0 }),
    );
  })

  /** The membership check runs before the SELECT, so a bad status on a missing test is 400. */
  .patch("/:test_id/mock-status", adminUser, validate("json", MockStatusRequest), async (c) => {
    const { status } = c.req.valid("json");
    if (status !== "draft" && status !== "active" && status !== "expired") {
      throw badRequest("Status must be draft, active, or expired");
    }
    const testId = pathInt(c, "test_id");
    const row = await db.query.tests.findFirst({ where: eq(tests.id, testId) });
    if (!row) throw notFound("Test not found");

    if (row.mock_status !== status) {
      await db
        .update(tests)
        .set({ mock_status: status, updated_at: nowIso() })
        .where(eq(tests.id, testId));
    }
    // `mock_code` is read off the instance that was loaded, which this route never touches.
    const body: MockStatusResponse = { status, mock_code: row.mock_code };
    return c.json(body);
  })

  /**
   * The CSV is hand-built, not written through Python's `csv` module: every field has its commas
   * and newlines replaced with spaces and nothing is ever quoted, so a title containing a comma
   * comes back with a space in it on both servers.
   */
  .get("/results/export", adminUser, validate("query", TestResultsQuery), async (c) => {
    const { mock_only } = c.req.valid("query");
    const rows = await completedResults(mock_only);

    const lines = ["Name,Email,Phone,Test,RW Score,Math Score,Total Score,Completed At"];
    for (const r of rows) {
      const date = r.completed_at ? stamp(r.completed_at) : "";
      lines.push(
        `${safe(r.full_name)},${safe(r.email)},${safe(r.phone)},` +
          `${safe(r.test_title)},${safe(r.rw_score)},` +
          `${safe(r.math_score)},${safe(r.total_score)},${date}`,
      );
    }

    const filename = mock_only ? "mock_test_results.csv" : "all_test_results.csv";
    return c.body(lines.join("\n"), 200, {
      // Starlette appends the charset to any text/* media type it is handed.
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename=${filename}`,
    });
  })

  /** The same rows as the CSV, as JSON, for the admin results dashboard. */
  .get("/results/list", adminUser, validate("query", TestResultsQuery), async (c) => {
    const { mock_only } = c.req.valid("query");
    const rows = await completedResults(mock_only);
    const body: TestResultRow[] = rows.map((r) => ({
      user_id: r.user_id,
      full_name: r.full_name ?? "",
      email: r.email,
      phone: r.phone ?? "",
      user_created_at: pyIsoformat(r.user_created_at),
      test_title: r.test_title,
      rw_score: r.rw_score,
      math_score: r.math_score,
      total_score: r.total_score,
      completed_at: pyIsoformat(r.completed_at),
      is_mock: r.is_mock,
    }));
    return c.json(body);
  })

  /**
   * Only one test can be featured, so every other hero flag is cleared first. The bulk UPDATE
   * fires the column's `onupdate` on each row it touches, which is invisible on this response
   * but visible in the database.
   */
  .patch("/:test_id/set-hero", adminUser, async (c) => {
    const testId = pathInt(c, "test_id");
    const row = await db.query.tests.findFirst({ where: eq(tests.id, testId) });
    if (!row) throw notFound("Test not found");
    if (!row.is_published) throw badRequest("Only published tests can be featured on the hero page");

    const now = nowIso();
    await db
      .update(tests)
      .set({ is_hero_test: false, updated_at: now })
      .where(eq(tests.is_hero_test, true));
    // Always an UPDATE: `synchronize_session="evaluate"` has just committed `false` into the
    // session's view of this row, so assigning `true` is a real change even when it was the
    // hero already.
    await db.update(tests).set({ is_hero_test: true, updated_at: now }).where(eq(tests.id, testId));

    const body: HeroTestResponse = { test_id: row.id, title: row.title, is_hero_test: true };
    return c.json(body);
  })

  /** No title in this one, and no publish check — just the flag off. */
  .delete("/:test_id/set-hero", adminUser, async (c) => {
    const testId = pathInt(c, "test_id");
    const row = await db.query.tests.findFirst({ where: eq(tests.id, testId) });
    if (!row) throw notFound("Test not found");
    if (row.is_hero_test) {
      await db
        .update(tests)
        .set({ is_hero_test: false, updated_at: nowIso() })
        .where(eq(tests.id, testId));
    }
    const body: HeroTestResponse = { test_id: row.id, is_hero_test: false };
    return c.json(body);
  });

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

type ApiTestTypeIn = keyof typeof apiTestTypeToDb;
type ApiSectionIn = keyof typeof apiSectionToDb;
type ApiModuleIn = keyof typeof apiModuleToDb;
type ApiDifficultyIn = keyof typeof apiDifficultyToDb;

const nowIso = () => new Date().toISOString();

/** The gate as the audit and the publish check call it, off a stored row. */
function unusable(q: QuestionRow): boolean {
  return isQuestionUnusable(
    q.question_text,
    q.question_image_url,
    q.options,
    dbQuestionTypeToApi[q.question_type as keyof typeof dbQuestionTypeToApi],
  );
}

/** `len(x or [])` — a null column is 0, and a stored object counts its keys the way Python does. */
function len(value: unknown): number {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") return Object.keys(value).length;
  return 0;
}

/** GET /tests/admin[/all] — the filtered count first, then one page ordered newest-first. */
async function listAllTests(query: AdminTestListQuery): Promise<TestListResponse> {
  const { page, page_size, test_type, is_published } = query;

  // Unit tests are listed, built and published from their course's editor instead.
  const filters: SQL[] = [isNull(tests.unit_course_id)];
  if (test_type) filters.push(eq(tests.test_type, apiTestTypeToDb[test_type]));
  if (is_published !== undefined) filters.push(eq(tests.is_published, is_published));
  const where = filters.length > 0 ? and(...filters) : undefined;

  const [totals] = await db.select({ n: sql<number>`count(*)::int` }).from(tests).where(where);
  const total = totals?.n ?? 0;

  const rows = await db
    .select()
    .from(tests)
    .where(where)
    .orderBy(desc(tests.created_at))
    .limit(page_size)
    .offset((page - 1) * page_size);

  const counts = await countsFor(rows.map((t) => t.id));
  return {
    total,
    page,
    page_size,
    total_pages: Math.floor((total + page_size - 1) / page_size),
    items: rows.map((t) => {
      const n = counts.get(t.id);
      // `is_accessible` is never assigned here, so it keeps TestResponse's own default.
      return toTestResponse(t, { module_count: n?.modules ?? 0, total_questions: n?.questions ?? 0 });
    }),
  };
}

/** `selectinload(Test.modules)`, whose relationship has no order_by — see the student route. */
function modulesOf(testId: number) {
  return db.select().from(test_modules).where(eq(test_modules.test_id, testId)).orderBy(test_modules.id);
}

/** `selectinload(TestModule.questions)`, whose relationship carries order_by question_number. */
async function questionsOf(moduleIds: number[]): Promise<QuestionRow[]> {
  if (moduleIds.length === 0) return [];
  return db
    .select()
    .from(questions)
    .where(inArray(questions.module_id, moduleIds))
    .orderBy(questions.question_number);
}

/** `selectinload(Question.passage)` for a whole batch of questions. */
async function passagesFor(rows: { passage_id: number | null }[]): Promise<Map<number, PassageRow>> {
  const ids = [...new Set(rows.map((q) => q.passage_id).filter((id): id is number => id != null))];
  const found = ids.length > 0 ? await db.select().from(passages).where(inArray(passages.id, ids)) : [];
  return new Map(found.map((p) => [p.id, p]));
}

function passageOf(q: { passage_id: number | null }, byId: Map<number, PassageRow>): PassageRow | null {
  return q.passage_id != null ? (byId.get(q.passage_id) ?? null) : null;
}

/** The single-question version of the same eager load. */
async function passageById(id: number | null): Promise<PassageRow | null> {
  if (id == null) return null;
  return (await db.query.passages.findFirst({ where: eq(passages.id, id) })) ?? null;
}

/**
 * Every completed attempt with its student and its test, newest completion first. A student with
 * no phone on their profile gets the one their sale was recorded under, when there is one.
 */
async function completedResults(mockOnly: boolean) {
  const where = mockOnly
    ? and(eq(test_attempts.status, "COMPLETED"), eq(tests.in_mock_course, true))
    : eq(test_attempts.status, "COMPLETED");
  const rows = await db
    .select({
      user_id: users.id,
      full_name: users.full_name,
      email: users.email,
      phone: users.phone,
      user_created_at: users.created_at,
      test_title: tests.title,
      rw_score: test_attempts.reading_writing_scaled_score,
      math_score: test_attempts.math_scaled_score,
      total_score: test_attempts.total_score,
      completed_at: test_attempts.completed_at,
      is_mock: tests.in_mock_course,
    })
    .from(test_attempts)
    .innerJoin(users, eq(users.id, test_attempts.user_id))
    .innerJoin(tests, eq(tests.id, test_attempts.test_id))
    .where(where)
    .orderBy(desc(test_attempts.completed_at));

  const missing = [...new Set(rows.filter((r) => !r.phone?.trim()).map((r) => r.user_id))];
  const ledger = await ledgerPhones(missing);
  return rows.map((r) => (r.phone?.trim() ? r : { ...r, phone: ledger.get(r.user_id) ?? r.phone }));
}

/**
 * Registration does not ask for a phone (the app and generated accounts skip it), so many pupils
 * have none on their profile, while the sales ledger often does. A ledger row belongs to the
 * account it was sold to (`user_id`, set by panel sales) or, failing that, to the account with its
 * e-mail (the sheet import links nothing), the newest sale winning. Only the pupil's own `phone`:
 * `phone_2` is often a parent's, and admin pages never show a parent's number unmasked. The ledger
 * keeps bare digits, so a `+` goes back on the front.
 */
async function ledgerPhones(userIds: number[]): Promise<Map<number, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await rawSql<{ user_id: number; phone: string }[]>`
    SELECT DISTINCT ON (u.id) u.id AS user_id, ms.phone
      FROM users u
      JOIN manual_sales ms
        ON ms.user_id = u.id OR (ms.user_id IS NULL AND ms.email = lower(u.email))
     WHERE u.id = ANY(${userIds}::int[])
       AND ms.personal_data_removed_at IS NULL
       AND coalesce(ms.phone, '') <> ''
     ORDER BY u.id, (ms.user_id = u.id) IS TRUE DESC, ms.id DESC`;
  return new Map(rows.map((r) => [r.user_id, /^\d+$/.test(r.phone) ? `+${r.phone}` : r.phone]));
}

/** `_safe(v)` — commas and newlines become spaces, and None becomes the empty string. */
function safe(value: unknown): string {
  if (value == null) return "";
  return String(value).replaceAll(",", " ").replaceAll("\n", " ");
}

/** `completed_at.strftime("%Y-%m-%d %H:%M")` on a UTC datetime. */
function stamp(value: string): string {
  const text = iso(value) ?? "";
  return `${text.slice(0, 10)} ${text.slice(11, 16)}`;
}
