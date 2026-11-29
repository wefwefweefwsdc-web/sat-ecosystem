/**
 * There is no backend/tests/test_questions.py — the FastAPI question bank ships untested — so
 * this file is new coverage, written against the behaviour observed on the running FastAPI
 * server and then pinned here: who may call what, the filters that are strings pretending to
 * be enums, the two different truncations, and the bulk importer's per-question error handling.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
  cleanupSat,
  createFullSat,
  createUser,
  get,
  post,
  testAdmin,
  testStudent,
  tokenFor,
  type SatFixture,
} from "./helpers";

const MARKER = "[bun-test]";

let adminToken: string;
let studentToken: string;
let sat: SatFixture;

beforeEach(async () => {
  await cleanup();
  await cleanupSat();
  adminToken = await tokenFor(await testAdmin());
  studentToken = await tokenFor(await testStudent());
  sat = await createFullSat();
});

afterAll(async () => {
  await cleanup();
  await cleanupSat();
  // cleanupSat drops the fixture tests and their questions cascade; this catches a marked row
  // that an import put somewhere else.
  await db.delete(schema.questions).where(like(schema.questions.question_text, `%${MARKER}%`));
});

const admin = () => ({ headers: authHeaders(adminToken) });
const student = () => ({ headers: authHeaders(studentToken) });

/** The list, scoped to the fixture test so the rest of the local bank cannot interfere. */
async function list(params: string, options = admin()) {
  const res = await get(`/questions?test_id=${sat.test.id}&${params}`, options);
  return { status: res.status, body: await res.json() };
}

/** An unpublished test with one question — the row a student must not be shown. */
async function createUnpublished() {
  const now = new Date().toISOString();
  const [test] = await db
    .insert(schema.tests)
    .values({
      title: `Unpublished bank fixture ${MARKER}`,
      test_type: "FULL_TEST",
      is_published: false,
      is_premium: false,
      order_index: 0,
      created_at: now,
      updated_at: now,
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
  const [question] = await db
    .insert(schema.questions)
    .values({
      module_id: module!.id,
      question_number: 1,
      question_text: `A secret question ${MARKER}`,
      question_type: "MULTIPLE_CHOICE_MATH",
      options: [
        { id: "A", text: "1" },
        { id: "B", text: "2" },
      ],
      correct_answer: ["A"],
      difficulty: "HARD",
      domain: "GEOMETRY_TRIGONOMETRY",
      times_answered: 0,
      times_correct: 0,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return { test: test!, module: module!, question: question! };
}

describe("who may call what", () => {
  test("the list is open to any active user, not just admins", async () => {
    expect((await get("/questions?page_size=1", student())).status).toBe(200);
    const teacher = await createUser({ email: "teacher2@test.com", role: "TEACHER", subscription: false });
    const headers = authHeaders(await tokenFor(teacher));
    expect((await get("/questions?page_size=1", { headers })).status).toBe(200);
  });

  test("export, stats and bulk import are admin-only", async () => {
    expect((await get("/questions/export", student())).status).toBe(403);
    expect((await get("/questions/stats", student())).status).toBe(403);
    const res = await post("/questions/bulk", { json: { module_id: sat.first.id, questions: [] }, ...student() });
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Insufficient permissions");
  });

  test("anonymous callers get 401", async () => {
    const res = await get("/questions");
    expect(res.status).toBe(401);
    expect((await res.json()).detail).toBe("Not authenticated");
  });

  test("a non-admin sees nothing from an unpublished test", async () => {
    const hidden = await createUnpublished();
    const asAdmin = await get(`/questions?test_id=${hidden.test.id}`, admin());
    expect((await asAdmin.json()).total).toBe(1);
    const asStudent = await get(`/questions?test_id=${hidden.test.id}`, student());
    expect((await asStudent.json())).toMatchObject({ total: 0, items: [] });
  });
});

describe("the page envelope", () => {
  test("the keys come in the base class's order, items last", async () => {
    const { body } = await list("page_size=2");
    expect(Object.keys(body)).toEqual(["total", "page", "page_size", "total_pages", "items"]);
  });

  test("total counts the whole filtered set and total_pages rounds up", async () => {
    const { body } = await list("page_size=7");
    // 10 reading & writing questions in each of four modules, 8 math in each of four.
    expect(body.total).toBe(4 * 10 + 4 * 8);
    expect(body.items).toHaveLength(7);
    expect(body.total_pages).toBe(Math.ceil(72 / 7));
  });

  test("a page past the end is empty but still reports the total", async () => {
    const { body } = await list("page=99&page_size=5");
    expect(body.items).toEqual([]);
    expect(body.total).toBe(72);
  });

  test("newest first: the list is ordered by id descending", async () => {
    const { body } = await list("page_size=20");
    const ids = body.items.map((i: { id: number }) => i.id);
    expect(ids).toEqual([...ids].sort((a: number, b: number) => b - a));
  });

  test("page and page_size are bounded", async () => {
    expect((await list("page=0")).status).toBe(422);
    expect((await list("page_size=0")).status).toBe(422);
    expect((await list("page_size=101")).status).toBe(422);
    expect((await list("page_size=100")).status).toBe(200);
  });
});

describe("an item in the bank", () => {
  test("carries the module and test it belongs to, in a fixed key order", async () => {
    const { body } = await list("page_size=1&section=math");
    const item = body.items[0];
    expect(Object.keys(item)).toEqual([
      "id",
      "question_number",
      "question_text",
      "question_type",
      "domain",
      "difficulty",
      "times_answered",
      "times_correct",
      "accuracy",
      "module_id",
      "module_section",
      "test_id",
      "test_title",
      "is_official",
      "matched_in",
      "options",
      "correct_answer",
    ]);
    expect(item.module_section).toBe("math");
    expect(item.test_id).toBe(sat.test.id);
    expect(item.test_title).toBe(sat.test.title);
    expect(item.is_official).toBe(false);
    expect(item.matched_in).toBeNull();
    expect(item.options).toEqual([
      { id: "A", text: "3" },
      { id: "B", text: "4" },
      { id: "C", text: "5" },
      { id: "D", text: "6" },
    ]);
    expect(item.correct_answer).toEqual(["B"]);
  });

  test("the options are previewed as plain text, cut at 120 characters", async () => {
    const id = await firstId();
    await db
      .update(schema.questions)
      .set({
        options: [
          { id: "A", text: "<p><strong>Tom</strong> &amp; Jerry&nbsp;ran</p>", image_url: null },
          { id: "B", text: "z".repeat(130), image_url: null },
          { id: "C", text: "", image_url: "https://example.test/c.png" },
        ],
      })
      .where(eq(schema.questions.id, id));
    const { body } = await list(`search=%23${id}`);
    expect(body.items[0].options).toEqual([
      { id: "A", text: "Tom & Jerry ran" },
      { id: "B", text: "z".repeat(120) + "…" },
      { id: "C", text: "" },
    ]);
  });

  test("a pupil gets no options, no key and no match place", async () => {
    const { body } = await list("page_size=1&search=4", student());
    expect(body.total).toBe(72);
    expect(body.items[0].options).toBeNull();
    expect(body.items[0].correct_answer).toBeNull();
    expect(body.items[0].matched_in).toBeNull();
  });

  test("the text is cut at 200 characters and given an ellipsis", async () => {
    const long = "x".repeat(250);
    await db.update(schema.questions).set({ question_text: long }).where(eq(schema.questions.id, (await firstId())));
    const { body } = await list(`page_size=1&search=${"x".repeat(20)}`);
    expect(body.items[0].question_text).toBe("x".repeat(200) + "...");
  });

  test("accuracy is null until the question has been answered, then rounded half to even", async () => {
    const id = await firstId();
    const { body: fresh } = await list(`page_size=1&search=%23${id}`);
    expect(fresh.items[0].accuracy).toBeNull();

    await db.update(schema.questions).set({ times_answered: 8, times_correct: 1 }).where(eq(schema.questions.id, id));
    const { body: answered } = await list(`page_size=1&search=%23${id}`);
    expect(answered.items[0].accuracy).toBe(12.5);

    await db.update(schema.questions).set({ times_answered: 16, times_correct: 1 }).where(eq(schema.questions.id, id));
    const { body: half } = await list(`page_size=1&search=%23${id}`);
    // (1/16)*100 is exactly 6.25, and Python's round() breaks a tie toward the even digit:
    // 6.2, where JavaScript's Math.round would have given 6.3.
    expect(half.items[0].accuracy).toBe(6.2);
  });
});

/** The id of one fixture question, used by the tests that mutate a single row. */
async function firstId(): Promise<number> {
  const [row] = await db
    .select({ id: schema.questions.id })
    .from(schema.questions)
    .where(eq(schema.questions.module_id, sat.first.id))
    .limit(1);
  return row!.id;
}

describe("the filters that look like enums", () => {
  test("both spellings work: the API value and the database label", async () => {
    const lower = await list("page_size=1&domain=information_and_ideas");
    const upper = await list("page_size=1&domain=INFORMATION_AND_IDEAS");
    expect(lower.body.total).toBe(40);
    expect(upper.body.total).toBe(40);

    expect((await list("page_size=1&section=math")).body.total).toBe(32);
    expect((await list("page_size=1&section=MATH")).body.total).toBe(32);
    expect((await list("page_size=1&difficulty=medium")).body.total).toBe(72);
    expect((await list("page_size=1&question_type=multiple_choice")).body.total).toBe(40);
  });

  test("an unknown value is not a 422 — it reaches Postgres and crashes there", async () => {
    for (const param of ["domain=nonsense", "section=history", "difficulty=impossible", "question_type=essay"]) {
      const res = await get(`/questions?test_id=${sat.test.id}&${param}`, admin());
      expect(res.status).toBe(500);
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(await res.text()).toBe("Internal Server Error");
    }
  });

  test("test_id=0 is falsy in the Python, so it filters nothing", async () => {
    const scoped = await get("/questions?page_size=1&test_id=0", admin());
    const unscoped = await get("/questions?page_size=1", admin());
    expect((await scoped.json()).total).toBe((await unscoped.json()).total);
  });

  test("a test_id that is not a number is a 422", async () => {
    const res = await get("/questions?test_id=abc", admin());
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].type).toBe("int_parsing");
  });
});

describe("search", () => {
  test("#<id> looks the question up by id", async () => {
    const id = await firstId();
    const { body } = await list(`search=%23${id}`);
    expect(body.total).toBe(1);
    expect(body.items[0].id).toBe(id);
  });

  test("#<not digits> falls through to the text search", async () => {
    const { body } = await list("search=%23nothing-matches-this");
    expect(body.total).toBe(0);
  });

  test("the text search is case-insensitive", async () => {
    const lower = await list("search=perspective");
    const upper = await list("search=PERSPECTIVE");
    expect(lower.body.total).toBe(40);
    expect(upper.body.total).toBe(40);
  });

  test("the term is trimmed, and a blank one filters nothing", async () => {
    expect((await list("search=%20%20perspective%20")).body.total).toBe(40);
    expect((await list("search=%20%20%20")).body.total).toBe(72);
  });

  test("an option's text is searched, and the row says so", async () => {
    const id = await firstId();
    await setOption(id, "C", "The qzxv-okapi migrates in winter");
    const { body } = await list("search=QZXV-OKAPI");
    expect(body.total).toBe(1);
    expect(body.items[0].id).toBe(id);
    expect(body.items[0].matched_in).toBe("option");
  });

  test("a pupil finds a question by an option too", async () => {
    const id = await firstId();
    await setOption(id, "C", "The qzxv-okapi migrates in winter");
    const { body } = await list("search=qzxv-okapi", student());
    expect(body.total).toBe(1);
    expect(body.items[0].id).toBe(id);
  });

  test("the explanation is searched for an admin, never for a pupil", async () => {
    const id = await firstId();
    await db
      .update(schema.questions)
      .set({ explanation: "<p>Because the qzxv-lemur sleeps by day</p>" })
      .where(eq(schema.questions.id, id));
    const asAdmin = await list("search=qzxv-lemur");
    expect(asAdmin.body.total).toBe(1);
    expect(asAdmin.body.items[0].matched_in).toBe("explanation");
    expect((await list("search=qzxv-lemur", student())).body.total).toBe(0);
  });

  test("the passage is searched: three questions in each reading module share it", async () => {
    const { body } = await list("page_size=100&search=climate%20change");
    expect(body.total).toBe(12);
    expect(new Set(body.items.map((i: { matched_in: string }) => i.matched_in))).toEqual(new Set(["passage"]));
  });

  test("the stem wins when the term is in more than one place", async () => {
    const id = await firstId();
    await db
      .update(schema.questions)
      .set({ question_text: "Where does the qzxv-tapir live?" })
      .where(eq(schema.questions.id, id));
    await setOption(id, "A", "The qzxv-tapir lives in forests");
    const { body } = await list("search=qzxv-tapir");
    expect(body.total).toBe(1);
    expect(body.items[0].matched_in).toBe("text");
  });

  test("% and _ are matched as themselves, not as wildcards", async () => {
    const id = await firstId();
    await db
      .update(schema.questions)
      .set({ question_text: "About 50% of the sample_size answered" })
      .where(eq(schema.questions.id, id));
    for (const term of ["%25", "50%25", "_", "sample_size"]) {
      const { body } = await list(`search=${term}`);
      expect(body.total).toBe(1);
      expect(body.items[0].id).toBe(id);
    }
    expect((await list("search=sampleXsize")).body.total).toBe(0);
  });

  test("letters inside an inline image or a tag are not a hit", async () => {
    const id = await firstId();
    await db
      .update(schema.questions)
      .set({
        question_text: '<p>Which figure is shown?</p><img class="qzxvwide" src="data:image/png;base64,iVBORqzxvgnu0KGgo=">',
      })
      .where(eq(schema.questions.id, id));
    expect((await list("search=qzxvgnu")).body.total).toBe(0);
    expect((await list("search=qzxvwide")).body.total).toBe(0);
    expect((await list("search=figure%20is%20shown")).body.total).toBe(1);
  });

  test("#<id> past the int4 range finds nothing instead of failing", async () => {
    const { status, body } = await list("search=%2399999999999");
    expect(status).toBe(200);
    expect(body.total).toBe(0);
  });

  test("a less-than sign in the text is not the start of a tag", async () => {
    const id = await firstId();
    await db
      .update(schema.questions)
      .set({ question_text: "<p>If x < 5, what is the qzxvalue of y?</p>" })
      .where(eq(schema.questions.id, id));
    const { body } = await list("search=qzxvalue%20of%20y");
    expect(body.total).toBe(1);
    expect(body.items[0].id).toBe(id);
  });
});

/** Replace one option's text on a fixture question, keeping the rest of the option list. */
async function setOption(questionId: number, optionId: string, text: string): Promise<void> {
  const [row] = await db
    .select({ options: schema.questions.options })
    .from(schema.questions)
    .where(eq(schema.questions.id, questionId));
  const options = (row!.options as { id: string; text: string; image_url: string | null }[]).map((o) =>
    o.id === optionId ? { ...o, text } : o,
  );
  await db.update(schema.questions).set({ options }).where(eq(schema.questions.id, questionId));
}

describe("course_import_only and source", () => {
  test("true and false partition the bank", async () => {
    const inPool = await list("page_size=1&course_import_only=true");
    const outOfPool = await list("page_size=1&course_import_only=false");
    expect(inPool.body.total).toBe(0);
    expect(outOfPool.body.total).toBe(72);
  });

  test("a value that is not a boolean is a 422", async () => {
    const { status, body } = await list("course_import_only=maybe");
    expect(status).toBe(422);
    expect(body.detail[0].type).toBe("bool_parsing");
  });

  test("source selects official or platform questions, and ignores anything else", async () => {
    expect((await list("page_size=1&source=official")).body.total).toBe(0);
    expect((await list("page_size=1&source=platform")).body.total).toBe(72);
    expect((await list("page_size=1&source=weird")).body.total).toBe(72);
  });
});

describe("export", () => {
  test("returns a bare array, newest first, honouring the limit", async () => {
    const res = await get("/questions/export?limit=3&search=perspective", admin());
    expect(res.status).toBe(200);
    const items = await res.json();
    expect(Array.isArray(items)).toBe(true);
    expect(items).toHaveLength(3);
    expect(Object.keys(items[0])).toEqual([
      "id",
      "question_number",
      "question_text",
      "question_type",
      "options",
      "correct_answer",
      "explanation",
      "explanation_video_url",
      "domain",
      "difficulty",
      "module_section",
      "test_title",
      "passage_text",
    ]);
  });

  test("the full text is exported, not the 200-character preview", async () => {
    const id = await firstId();
    const long = "y".repeat(250);
    await db.update(schema.questions).set({ question_text: long }).where(eq(schema.questions.id, id));
    const res = await get(`/questions/export?limit=1&search=${"y".repeat(30)}`, admin());
    expect((await res.json())[0].question_text).toBe(long);
  });

  test("the export runs the list's search, options and explanations included", async () => {
    const id = await firstId();
    await setOption(id, "D", "A qzxv-ibex climbs");
    const items = await (await get("/questions/export?limit=10&search=qzxv-ibex", admin())).json();
    expect(items.map((i: { id: number }) => i.id)).toEqual([id]);
  });

  test("the passage is left-joined, so a question without one still comes back", async () => {
    const res = await get("/questions/export?limit=200&search=perspective", admin());
    const items = await res.json();
    expect(items.some((i: { passage_text: string | null }) => i.passage_text !== null)).toBe(true);
    expect(items.some((i: { passage_text: string | null }) => i.passage_text === null)).toBe(true);
  });

  test("#<id> past the int4 range exports nothing instead of failing", async () => {
    const res = await get("/questions/export?search=%2399999999999", admin());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  test("the limit is bounded at 1..500", async () => {
    expect((await get("/questions/export?limit=0", admin())).status).toBe(422);
    expect((await get("/questions/export?limit=501", admin())).status).toBe(422);
    expect((await get("/questions/export?limit=500", admin())).status).toBe(200);
  });
});

describe("stats", () => {
  test("counts the whole bank, published or not", async () => {
    await createUnpublished();
    const res = await get("/questions/stats", admin());
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["total", "by_domain", "by_difficulty", "hardest_questions"]);
    expect(body.by_domain.geometry_trigonometry).toBeGreaterThanOrEqual(1);
    expect(body.by_difficulty.medium).toBeGreaterThanOrEqual(72);
    expect(body.total).toBeGreaterThanOrEqual(73);
  });

  // Assumes the local bank holds no five-times-answered, never-correct questions of its own,
  // which would otherwise fill the five slots ahead of this one (ties go to the lower id).
  test("the hardest questions are the least accurate, cut at 100 characters with no ellipsis", async () => {
    const id = await firstId();
    await db
      .update(schema.questions)
      .set({ question_text: "z".repeat(150), times_answered: 100, times_correct: 0 })
      .where(eq(schema.questions.id, id));
    const body = await (await get("/questions/stats", admin())).json();
    const entry = body.hardest_questions.find((q: { id: number }) => q.id === id);
    expect(entry).toBeDefined();
    expect(entry.text).toBe("z".repeat(100));
    expect(entry.accuracy).toBe(0);
    expect(Object.keys(entry)).toEqual(["id", "text", "domain", "accuracy"]);
  });

  test("a question answered fewer than five times is never the hardest", async () => {
    const id = await firstId();
    await db.update(schema.questions).set({ times_answered: 4, times_correct: 0 }).where(eq(schema.questions.id, id));
    const body = await (await get("/questions/stats", admin())).json();
    expect(body.hardest_questions.some((q: { id: number }) => q.id === id)).toBe(false);
  });
});

describe("bulk import", () => {
  const mcq = (text: string, extra: Record<string, unknown> = {}) => ({
    question_text: text,
    question_type: "multiple_choice",
    options: [
      { id: "A", text: "first" },
      { id: "B", text: "second" },
    ],
    correct_answer: ["A"],
    difficulty: "medium",
    domain: "algebra",
    ...extra,
  });

  const importInto = (moduleId: number, questions: unknown[]) =>
    post("/questions/bulk", { json: { module_id: moduleId, questions }, ...admin() });

  const rowsOf = (moduleId: number) =>
    db
      .select()
      .from(schema.questions)
      .where(eq(schema.questions.module_id, moduleId))
      .orderBy(schema.questions.question_number);

  test("a module that does not exist is a 404", async () => {
    const res = await importInto(999999999, [mcq("nowhere")]);
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Module not found");
  });

  test("numbering continues from the module's current maximum", async () => {
    const res = await importInto(sat.first.id, [mcq(`one ${MARKER}`), mcq(`two ${MARKER}`)]);
    expect(await res.json()).toEqual({ imported: 2, errors: [] });
    const numbers = (await rowsOf(sat.first.id)).map((r) => r.question_number);
    // The fixture module already holds 1..10.
    expect(numbers.slice(-2)).toEqual([11, 12]);
  });

  test("a blank question is skipped, and its number is left as a hole", async () => {
    const res = await importInto(sat.first.id, [mcq(`keep ${MARKER}`), mcq(""), mcq(`also keep ${MARKER}`)]);
    const body = await res.json();
    expect(body.imported).toBe(2);
    expect(body.errors).toEqual([
      "Question 2: skipped — no text/image, or too few options; would render blank for students",
    ]);
    const numbers = (await rowsOf(sat.first.id)).map((r) => r.question_number);
    expect(numbers.slice(-2)).toEqual([11, 13]);
  });

  test("an image-only stem is usable, and a grid-in needs no options at all", async () => {
    const res = await importInto(sat.first.id, [
      mcq("", { question_image_url: "https://example.test/q.png" }),
      { question_text: `grid ${MARKER}`, question_type: "student_produced_response", correct_answer: ["7"] },
      mcq(`markup only ${MARKER}`, { question_text: "<p>   </p>" }),
      mcq(`one option ${MARKER}`, { options: [{ id: "A", text: "only" }] }),
    ]);
    const body = await res.json();
    expect(body.imported).toBe(2);
    expect(body.errors).toHaveLength(2);
  });

  test("an option whose text is not a string reports Python's own TypeError", async () => {
    const res = await importInto(sat.first.id, [
      mcq(`numeric ${MARKER}`, { options: [{ id: "A", text: 5 }, { id: "B", text: 6 }] }),
      mcq(`survivor ${MARKER}`),
    ]);
    expect(await res.json()).toEqual({
      imported: 1,
      errors: ["Question 1: expected string or bytes-like object, got 'int'"],
    });
  });

  test("an omitted difficulty falls back to the model default, an omitted domain does not", async () => {
    await importInto(sat.first.id, [
      { question_text: `no difficulty ${MARKER}`, question_type: "multiple_choice", correct_answer: ["A"], options: [{ id: "A", text: "a" }, { id: "B", text: "b" }] },
    ]);
    const rows = await rowsOf(sat.first.id);
    const row = rows[rows.length - 1]!;
    expect(row.difficulty).toBe("MEDIUM");
    expect(row.domain).toBeNull();
    expect(row.times_answered).toBe(0);
    expect(row.times_correct).toBe(0);
    expect(row.is_official).toBe(false);
  });

  test("an empty list imports nothing and is still a 200", async () => {
    const res = await importInto(sat.first.id, []);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ imported: 0, errors: [] });
  });

  test("a question_type outside the enum is a 422, unlike the list filter", async () => {
    const res = await importInto(sat.first.id, [mcq(`essay ${MARKER}`, { question_type: "essay" })]);
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toMatchObject({
      type: "enum",
      loc: ["body", "questions", 0, "question_type"],
    });
  });

  test("nothing lands when the request never gets past validation", async () => {
    const before = (await rowsOf(sat.first.id)).length;
    await importInto(sat.first.id, [mcq(`bad ${MARKER}`, { correct_answer: "A" })]);
    expect((await rowsOf(sat.first.id)).length).toBe(before);
  });
});
