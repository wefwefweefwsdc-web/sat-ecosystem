/**
 * Port of backend/tests/test_drills.py, plus the coverage that file never had.
 *
 * The Python suite tests exactly one thing — that blank questions cannot reach a student
 * through /drills/create — because that was the bug it was written for. Everything else the
 * module does (the HMAC that decides whether the answer key comes back, the numbering gap a
 * deleted question leaves behind, the three ordered 400s, the daily drill's done/fresh
 * branches, the one timestamp in this API that ends in +00:00, the fixed shape of /domains,
 * the skill tree with its synthetic tags, the 0.60 weak-area threshold) is pinned here so the
 * port cannot drift from the original without a red test.
 *
 * Like the Python file, every question built here uses ADVANCED_MATH, which `createFullSat`
 * never populates — so a domain-filtered drill only ever sees the rows the test just made.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
  cleanupSat,
  createFullSat,
  createUser,
  get,
  post,
  testStudent,
  tokenFor,
  type DbUser,
} from "./helpers";

const MARKER = "[bun-test]";
const EXPLANATION = `Because two and two make four ${MARKER}`;

/** GOOD_OPTIONS from the pytest file. */
const GOOD_OPTIONS = [
  { id: "A", text: "1", image_url: null },
  { id: "B", text: "2", image_url: null },
  { id: "C", text: "3", image_url: null },
  { id: "D", text: "4", image_url: null },
];

type QuestionInsert = typeof schema.questions.$inferInsert;

let student: DbUser;
let studentToken: string;

beforeEach(async () => {
  await cleanup();
  await cleanupSat();
  student = await testStudent();
  studentToken = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupSat();
  await db.delete(schema.questions).where(like(schema.questions.question_text, `%${MARKER}%`));
});

const auth = () => ({ headers: authHeaders(studentToken) });

/** _make_module: a published mini test with one module to hang questions off. */
async function makeModule(section: "MATH" | "READING_WRITING" = "MATH") {
  const now = new Date().toISOString();
  const [test] = await db
    .insert(schema.tests)
    .values({
      title: `Drill Pool Test ${MARKER}`,
      test_type: "MINI_TEST",
      is_published: true,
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
      section,
      module: "MODULE_1",
      difficulty: "STANDARD",
      time_limit_minutes: 35,
      order_index: 0,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return module!;
}

/** _make_question, with the same defaults: multiple-choice math, advanced math, answer A. */
async function makeQuestion(moduleId: number, o: Partial<QuestionInsert> & { question_number: number }) {
  const now = new Date().toISOString();
  const [question] = await db
    .insert(schema.questions)
    .values({
      module_id: moduleId,
      question_text: `What is 2+2? ${MARKER}`,
      question_type: "MULTIPLE_CHOICE_MATH",
      options: GOOD_OPTIONS,
      correct_answer: ["A"],
      explanation: EXPLANATION,
      difficulty: "MEDIUM",
      domain: "ADVANCED_MATH",
      times_answered: 0,
      times_correct: 0,
      created_at: now,
      updated_at: now,
      ...o,
    })
    .returning();
  return question!;
}

/** A blank question: no text, no options — the row the whole Python file is about. */
const blank = (question_number: number): Partial<QuestionInsert> & { question_number: number } => ({
  question_number,
  question_text: "",
  options: null,
});

/** `good` usable advanced-math questions followed by `blanks` unusable ones. */
async function seedPool(good: number, blanks = 0) {
  const module = await makeModule();
  for (let i = 0; i < good; i++) {
    await makeQuestion(module.id, { question_number: i + 1, question_text: `Good ${i} ${MARKER}` });
  }
  for (let i = 0; i < blanks; i++) await makeQuestion(module.id, blank(good + i + 1));
  return module;
}

/** `official` official-bank and `platform` platform-bank advanced-math questions, in one module. */
async function seedBanks(official: number, platform: number) {
  const module = await makeModule();
  const officialIds: number[] = [];
  const platformIds: number[] = [];
  let n = 0;
  for (let i = 0; i < official; i++) {
    const q = await makeQuestion(module.id, {
      question_number: ++n,
      question_text: `Official ${i} ${MARKER}`,
      is_official: true,
    });
    officialIds.push(q.id);
  }
  for (let i = 0; i < platform; i++) {
    const q = await makeQuestion(module.id, { question_number: ++n, question_text: `Platform ${i} ${MARKER}` });
    platformIds.push(q.id);
  }
  return { officialIds, platformIds };
}

/** POST /drills/create with the advanced-math filter the fixtures are built for. */
async function createDrill(config: Record<string, unknown> = {}) {
  const res = await post("/drills/create", {
    json: { domains: ["advanced_math"], question_count: 5, ...config },
    ...auth(),
  });
  expect(res.status).toBe(200);
  return await res.json();
}

// =================================================================================================
// backend/tests/test_drills.py — TestDrillPoolFiltering
// =================================================================================================

describe("POST /drills/create — random selection over a domain-filtered pool", () => {
  test("blank questions are excluded from the drill", async () => {
    const module = await makeModule();
    for (let i = 0; i < 5; i++) {
      await makeQuestion(module.id, { question_number: i + 1, question_text: `Good ${i} ${MARKER}` });
    }
    for (let i = 5; i < 10; i++) await makeQuestion(module.id, blank(i + 1));

    const res = await post("/drills/create", {
      json: { domains: ["advanced_math"], question_count: 5 },
      ...auth(),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.question_count).toBe(5);
    for (const q of body.questions) expect(q.question_text.trim()).not.toBe("");
  });

  test("a mostly-blank pool is widened inside the filter, not abandoned for an unfiltered one", async () => {
    // Only 5 usable questions, and enough blanks (40) to exhaust the over-fetch window of
    // question_count * 2 + 10 = 20 — so the second, widened query is what fills the drill.
    const module = await makeModule();
    for (let i = 0; i < 5; i++) {
      await makeQuestion(module.id, { question_number: i + 1, question_text: `Good ${i} ${MARKER}` });
    }
    for (let i = 5; i < 45; i++) await makeQuestion(module.id, blank(i + 1));

    const res = await post("/drills/create", {
      json: { domains: ["advanced_math"], question_count: 5 },
      ...auth(),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.question_count).toBe(5);
    for (const q of body.questions) {
      expect(q.question_text.trim()).not.toBe("");
      expect(q.domain).toBe("advanced_math");
    }
  });

  test("a domain with nothing but blanks is a 404, never blank content", async () => {
    const module = await makeModule();
    for (let i = 0; i < 5; i++) await makeQuestion(module.id, blank(i + 1));

    const res = await post("/drills/create", {
      json: { domains: ["advanced_math"], question_count: 5 },
      ...auth(),
    });

    expect(res.status).toBe(404);
    const body = await res.json();
    expect(String(body.detail).toLowerCase()).toContain("no questions found");
  });
});

// =================================================================================================
// New coverage — the session the drill hands out
// =================================================================================================

describe("POST /drills/create — the session", () => {
  test("the drill comes back identified, signed and numbered from one", async () => {
    await seedPool(5);
    const body = await createDrill();

    expect(body.drill_id).toMatch(new RegExp(`^drill_${student.id}_\\d+$`));
    // `<unix expiry>.<hex hmac>` — the expiry is readable, the signature is not forgeable.
    expect(body.session_token).toMatch(/^\d+\.[0-9a-f]{64}$/);
    const expiresAt = Number(body.session_token.split(".")[0]);
    const nowSeconds = Math.floor(Date.now() / 1000);
    expect(expiresAt).toBeGreaterThan(nowSeconds + 119 * 60);
    expect(expiresAt).toBeLessThanOrEqual(nowSeconds + 120 * 60);

    expect(body.question_count).toBe(5);
    expect(body.questions.map((q: { question_number: number }) => q.question_number)).toEqual([
      1, 2, 3, 4, 5,
    ]);
    expect(Object.keys(body.questions[0])).toEqual([
      "id",
      "question_number",
      "question_text",
      "question_type",
      "question_image_url",
      "options",
      "passage",
      "domain",
      "difficulty",
    ]);
    expect(body.questions[0].question_type).toBe("multiple_choice_math");
    expect(body.questions[0].difficulty).toBe("medium");
    // The options go out as stored — drills declares `list[dict]`, so unlike the exam engine
    // it injects no image_url/image_alt defaults.
    expect(body.questions[0].options).toEqual(GOOD_OPTIONS);
  });

  test("the filters are echoed back exactly as they were sent", async () => {
    await seedPool(5);
    const body = await createDrill({ section: "math", difficulty: "medium" });
    expect(body.section).toBe("math");
    expect(body.domains).toEqual(["advanced_math"]);
    expect(body.difficulty).toBe("medium");
  });

  test("a question's passage rides along with it", async () => {
    const now = new Date().toISOString();
    const [passage] = await db
      .insert(schema.passages)
      .values({
        title: `Drill passage ${MARKER}`,
        content: "A short reading passage.",
        source: "Somewhere",
        created_at: now,
        updated_at: now,
      })
      .returning();
    const module = await makeModule();
    await makeQuestion(module.id, { question_number: 1, passage_id: passage!.id });

    const body = await createDrill({ question_count: 5 });
    expect(body.question_count).toBe(1);
    expect(body.questions[0].passage).toEqual({
      id: passage!.id,
      content: "A short reading passage.",
      title: `Drill passage ${MARKER}`,
      source: "Somewhere",
    });
    await db.delete(schema.passages).where(eq(schema.passages.id, passage!.id));
  });

  test("difficulties picks several levels at once and skips the rest", async () => {
    const module = await makeModule();
    const levels = ["EASY", "MEDIUM", "HARD"] as const;
    for (let i = 0; i < 12; i++) {
      await makeQuestion(module.id, { question_number: i + 1, difficulty: levels[i % 3] });
    }
    const body = await createDrill({ difficulties: ["easy", "hard"], question_count: 10 });
    expect(body.question_count).toBe(8);
    for (const q of body.questions) expect(["easy", "hard"]).toContain(q.difficulty);

    // An empty list is no filter, the same as leaving it out.
    expect((await createDrill({ difficulties: [], question_count: 12 })).question_count).toBe(12);
  });

  test("a bad section or difficulty is a 400, but a bad domain is quietly dropped", async () => {
    await seedPool(5);

    const section = await post("/drills/create", { json: { section: "chemistry" }, ...auth() });
    expect(section.status).toBe(400);
    expect(await section.json()).toEqual({ detail: "Invalid section: chemistry" });

    const difficulty = await post("/drills/create", { json: { difficulty: "impossible" }, ...auth() });
    expect(difficulty.status).toBe(400);
    expect(await difficulty.json()).toEqual({ detail: "Invalid difficulty: impossible" });

    const difficulties = await post("/drills/create", {
      json: { difficulties: ["easy", "impossible"] },
      ...auth(),
    });
    expect(difficulties.status).toBe(400);
    expect(await difficulties.json()).toEqual({ detail: "Invalid difficulty: impossible" });

    // Every domain dropped means no domain filter at all, not an empty one — so this is a
    // normal drill over the whole bank rather than a 404.
    const domains = await post("/drills/create", {
      json: { domains: ["not_a_domain"], question_count: 5 },
      ...auth(),
    });
    expect(domains.status).toBe(200);
    expect((await domains.json()).question_count).toBe(5);
  });

  test("question_count is held between 5 and 50", async () => {
    await seedPool(5);
    for (const question_count of [4, 51]) {
      const res = await post("/drills/create", { json: { question_count }, ...auth() });
      expect(res.status).toBe(422);
      expect(Array.isArray((await res.json()).detail)).toBe(true);
    }
  });
});

// =================================================================================================
// New coverage — submission
// =================================================================================================

describe("POST /drills/submit", () => {
  test("the token that built the drill unlocks the answer key", async () => {
    await seedPool(5);
    const drill = await createDrill();
    const answers = drill.questions.map((q: { id: number }) => ({ question_id: q.id, answer: "A" }));

    const res = await post("/drills/submit", {
      json: { answers, session_token: drill.session_token },
      ...auth(),
    });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.total_questions).toBe(5);
    expect(body.correct_count).toBe(5);
    expect(body.accuracy).toBe(100);
    expect(body.streak).toBeNull();
    expect(body.domain_breakdown).toEqual([
      { domain: "advanced_math", correct: 5, total: 5, accuracy: 100 },
    ]);
    for (const q of body.questions) {
      expect(q.correct_answer).toEqual(["A"]);
      expect(q.explanation).toBe(EXPLANATION);
      expect(q.is_correct).toBe(true);
      expect(q.user_answer).toBe("A");
    }

    // Every answered question's counters moved.
    const rows = await db
      .select()
      .from(schema.questions)
      .where(inArray(schema.questions.id, drill.questions.map((q: { id: number }) => q.id)));
    expect(rows).toHaveLength(5);
    for (const row of rows) {
      expect(row.times_answered).toBe(1);
      expect(row.times_correct).toBe(1);
    }
  });

  test("without the token the drill is still scored, but the answers stay hidden", async () => {
    await seedPool(5);
    const drill = await createDrill();
    const answers = drill.questions.map((q: { id: number }) => ({ question_id: q.id, answer: "A" }));

    const res = await post("/drills/submit", { json: { answers }, ...auth() });
    const body = await res.json();

    expect(body.correct_count).toBe(5);
    for (const q of body.questions) {
      expect(q.correct_answer).toEqual([]);
      expect(q.explanation).toBeNull();
      expect(q.is_correct).toBe(true);
    }
  });

  test("a token issued for a different set of questions does not unlock anything", async () => {
    await seedPool(10);
    const mine = await createDrill();
    const other = await createDrill();
    // Two random draws over ten questions almost never coincide; skip if they did.
    const sameIds =
      JSON.stringify(mine.questions.map((q: { id: number }) => q.id).sort()) ===
      JSON.stringify(other.questions.map((q: { id: number }) => q.id).sort());
    if (sameIds) return;

    const res = await post("/drills/submit", {
      json: {
        answers: mine.questions.map((q: { id: number }) => ({ question_id: q.id, answer: "A" })),
        session_token: other.session_token,
      },
      ...auth(),
    });
    const body = await res.json();
    for (const q of body.questions) expect(q.correct_answer).toEqual([]);
  });

  test("a garbled token is refused rather than crashing", async () => {
    await seedPool(5);
    const drill = await createDrill();
    const answers = drill.questions.map((q: { id: number }) => ({ question_id: q.id, answer: "A" }));

    for (const session_token of ["", "nonsense", "abc.def", "9999999999", `1.${"0".repeat(64)}`]) {
      const res = await post("/drills/submit", { json: { answers, session_token }, ...auth() });
      expect(res.status).toBe(200);
      expect((await res.json()).questions[0].correct_answer).toEqual([]);
    }
  });

  test("an answer naming a question that no longer exists leaves a gap in the numbering", async () => {
    await seedPool(5);
    const drill = await createDrill();
    const ids = drill.questions.map((q: { id: number }) => q.id);

    const res = await post("/drills/submit", {
      json: {
        answers: [
          { question_id: ids[0], answer: "A" },
          { question_id: 987654321, answer: "A" },
          { question_id: ids[1], answer: "B" },
        ],
      },
      ...auth(),
    });
    const body = await res.json();

    // enumerate() keeps counting past the question it could not find, so the results are
    // numbered 1 and 3. Clients key off `id`, not this.
    expect(body.questions.map((q: { question_number: number }) => q.question_number)).toEqual([1, 3]);
    expect(body.total_questions).toBe(2);
    expect(body.correct_count).toBe(1);
    expect(body.accuracy).toBe(50);
  });

  test("an unanswered question counts as wrong, never as a crash", async () => {
    await seedPool(5);
    const drill = await createDrill();

    const res = await post("/drills/submit", {
      json: {
        answers: drill.questions.map((q: { id: number }, i: number) => ({
          question_id: q.id,
          answer: i === 0 ? "A" : null,
        })),
        session_token: drill.session_token,
      },
      ...auth(),
    });
    const body = await res.json();
    expect(body.correct_count).toBe(1);
    expect(body.accuracy).toBe(20);
    expect(body.questions[1].user_answer).toBeNull();
    expect(body.questions[1].is_correct).toBe(false);
  });

  test("the three refusals are checked in order: empty, too many, duplicated", async () => {
    const empty = await post("/drills/submit", { json: { answers: [] }, ...auth() });
    expect(empty.status).toBe(400);
    expect(await empty.json()).toEqual({ detail: "No answers provided" });

    const tooMany = await post("/drills/submit", {
      json: {
        answers: Array.from({ length: 51 }, (_, i) => ({ question_id: 900000 + i, answer: "A" })),
      },
      ...auth(),
    });
    expect(tooMany.status).toBe(400);
    expect(await tooMany.json()).toEqual({ detail: "Drill submissions cannot exceed 50 questions" });

    const duplicated = await post("/drills/submit", {
      json: {
        answers: [
          { question_id: 900001, answer: "A" },
          { question_id: 900001, answer: "B" },
        ],
      },
      ...auth(),
    });
    expect(duplicated.status).toBe(400);
    expect(await duplicated.json()).toEqual({ detail: "Duplicate question IDs are not allowed" });

    // 51 copies of one id trips both the size and the duplicate rule; size is checked first.
    const both = await post("/drills/submit", {
      json: { answers: Array.from({ length: 51 }, () => ({ question_id: 900001, answer: "A" })) },
      ...auth(),
    });
    expect(await both.json()).toEqual({ detail: "Drill submissions cannot exceed 50 questions" });
  });

  test("a daily submission starts the streak and pays out the bonus", async () => {
    await seedPool(5);
    const drill = await createDrill();

    const res = await post("/drills/submit", {
      json: {
        answers: drill.questions.map((q: { id: number }) => ({ question_id: q.id, answer: "A" })),
        session_token: drill.session_token,
        is_daily: true,
      },
      ...auth(),
    });
    expect((await res.json()).streak).toBe(1);

    // 2 coins a correct answer, plus 15 for turning up: 5 × 2 + 15 = 25. A level per hundred.
    const row = await db.query.users.findFirst({ where: eq(schema.users.id, student.id) });
    expect(row!.total_points).toBe(25);
    expect(row!.level).toBe(1);

    const analytics = await db.query.student_analytics.findFirst({
      where: eq(schema.student_analytics.user_id, student.id),
    });
    expect(analytics!.longest_streak_days).toBe(1);
  });

  test("a plain submission pays no bonus and reports no streak", async () => {
    await seedPool(5);
    const drill = await createDrill();

    const res = await post("/drills/submit", {
      json: {
        answers: drill.questions.map((q: { id: number }) => ({ question_id: q.id, answer: "A" })),
        session_token: drill.session_token,
      },
      ...auth(),
    });
    expect((await res.json()).streak).toBeNull();

    const row = await db.query.users.findFirst({ where: eq(schema.users.id, student.id) });
    expect(row!.total_points).toBe(10);
  });
});

// =================================================================================================
// New coverage — the daily drill
// =================================================================================================

describe("GET /drills/daily", () => {
  test("a fresh day hands over fifteen questions", async () => {
    await createFullSat();
    const res = await get("/drills/daily", auth());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(Object.keys(body)).toEqual(["done", "streak", "drill_id", "session_token", "questions"]);
    expect(body.done).toBe(false);
    expect(body.streak).toBe(0);
    expect(body.drill_id).toMatch(new RegExp(`^drill_${student.id}_\\d+$`));
    expect(body.questions).toHaveLength(15);
  });

  test("once today's drill is in, the card says done", async () => {
    await seedPool(5);
    const drill = await createDrill();
    await post("/drills/submit", {
      json: {
        answers: drill.questions.map((q: { id: number }) => ({ question_id: q.id, answer: "A" })),
        session_token: drill.session_token,
        is_daily: true,
      },
      ...auth(),
    });

    const body = await (await get("/drills/daily", auth())).json();
    expect(body.done).toBe(true);
    expect(body.streak).toBe(1);
    expect(body.drill_id).toBeNull();
    expect(body.session_token).toBeNull();
    expect(body.questions).toBeNull();
  });

  test("an empty bank is an empty question list, not the 404 /create would raise", async () => {
    const res = await get("/drills/daily", auth());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.done).toBe(false);
    expect(body.drill_id).toBeNull();
    expect(body.session_token).toBeNull();
    expect(body.questions).toEqual([]);
  });

  test("yesterday's drill does not count as today's", async () => {
    await seedPool(5);
    const now = new Date();
    const yesterday = new Date(now.getTime() - 26 * 60 * 60 * 1000).toISOString();
    await db.insert(schema.drill_attempts).values({
      user_id: student.id,
      total_questions: 5,
      correct_count: 5,
      accuracy: 100,
      section: "daily",
      domain_breakdown: [],
      completed_at: yesterday,
      created_at: yesterday,
      updated_at: yesterday,
    });

    expect((await (await get("/drills/daily", auth())).json()).done).toBe(false);
  });
});

// =================================================================================================
// New coverage — which bank a drill draws from
// =================================================================================================

describe("the bank a drill draws from", () => {
  const sorted = (ids: number[]) => [...ids].sort((a, b) => a - b);
  const idsOf = (body: { questions: { id: number }[] }) => sorted(body.questions.map((q) => q.id));

  /** The ids among `ids` that are official-bank rows, read from the table: a drill question carries no flag. */
  async function officialAmong(ids: number[]) {
    const rows = await db
      .select({ id: schema.questions.id, is_official: schema.questions.is_official })
      .from(schema.questions)
      .where(inArray(schema.questions.id, ids));
    return rows.filter((r) => r.is_official).map((r) => r.id);
  }

  test("a drill that names no source is the platform's own questions", async () => {
    // The mobile builds already in the stores send no source; the official bank is the website's.
    const { platformIds } = await seedBanks(5, 5);
    expect(idsOf(await createDrill({ question_count: 10 }))).toEqual(sorted(platformIds));
  });

  test("'platform' is the platform bank, and so is a source the API does not recognise", async () => {
    const { platformIds } = await seedBanks(5, 5);
    // Case matters: only the exact lowercase "all" and "official" open another bank.
    for (const source of ["platform", "Platform", "both", "ALL", "Official"]) {
      expect(idsOf(await createDrill({ question_count: 10, source }))).toEqual(sorted(platformIds));
    }
  });

  test("'official' is the official bank", async () => {
    const { officialIds } = await seedBanks(5, 5);
    expect(idsOf(await createDrill({ question_count: 10, source: "official" }))).toEqual(sorted(officialIds));
  });

  test("'all' is both banks — what the website asks for", async () => {
    const { officialIds, platformIds } = await seedBanks(5, 5);
    expect(idsOf(await createDrill({ question_count: 10, source: "all" }))).toEqual(
      sorted([...officialIds, ...platformIds]),
    );
  });

  test("the daily drill names no source and gets no official question", async () => {
    await seedBanks(5, 5);
    const body = await (await get("/drills/daily", auth())).json();
    expect(body.questions).toHaveLength(5);
    expect(await officialAmong(body.questions.map((q: { id: number }) => q.id))).toEqual([]);
  });

  test("the daily drill with ?source=all draws from both banks", async () => {
    const { officialIds, platformIds } = await seedBanks(5, 5);
    const body = await (await get("/drills/daily?source=all", auth())).json();
    expect(idsOf(body)).toEqual(sorted([...officialIds, ...platformIds]));
  });

  test("the daily drill with ?source=platform — what the new app build sends — is the platform bank", async () => {
    const { platformIds } = await seedBanks(5, 5);
    for (const source of ["platform", "nonsense"]) {
      const body = await (await get(`/drills/daily?source=${source}`, auth())).json();
      expect(idsOf(body)).toEqual(sorted(platformIds));
    }
  });

  test("an official-only bank is an empty daily drill, not a 404", async () => {
    await seedBanks(5, 0);
    const res = await get("/drills/daily", auth());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      done: false,
      streak: 0,
      drill_id: null,
      session_token: null,
      questions: [],
    });
  });

  test("a platform daily drill scores with its answer key and counts toward the streak", async () => {
    await seedBanks(5, 5);
    const drill = await (await get("/drills/daily", auth())).json();
    const res = await post("/drills/submit", {
      json: {
        answers: drill.questions.map((q: { id: number }) => ({ question_id: q.id, answer: "A" })),
        session_token: drill.session_token,
        is_daily: true,
      },
      ...auth(),
    });
    expect(res.status).toBe(200);
    const result = await res.json();
    for (const q of result.questions) expect(q.correct_answer).toEqual(["A"]);
    expect(result.streak).toBe(1);

    const after = await (await get("/drills/daily", auth())).json();
    expect(after.done).toBe(true);
    expect(after.questions).toBeNull();
  });
});

// =================================================================================================
// New coverage — weak areas
// =================================================================================================

describe("GET /drills/weak-areas", () => {
  /** A student_analytics row carrying nothing but the recorded per-domain accuracy. */
  async function analyticsWith(domain_performance: unknown) {
    const now = new Date().toISOString();
    await db.insert(schema.student_analytics).values({
      user_id: student.id,
      total_tests_taken: 0,
      total_questions_answered: 0,
      total_study_time_minutes: 0,
      current_streak_days: 0,
      longest_streak_days: 0,
      domain_performance,
      last_calculated_at: now,
      created_at: now,
      updated_at: now,
    });
  }

  test("the drill is aimed at every domain recorded under 60%", async () => {
    await seedPool(5);
    await analyticsWith({
      advanced_math: { accuracy: 0.4 },
      algebra: { accuracy: 0.95 },
    });

    const res = await get("/drills/weak-areas", auth());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.domains).toEqual(["advanced_math"]);
    for (const q of body.questions) expect(q.domain).toBe("advanced_math");
  });

  test("exactly 0.60 is not weak", async () => {
    await seedPool(5);
    await analyticsWith({ advanced_math: { accuracy: 0.6 } });

    // Nothing under the line means no filter at all — a general mix, not an error.
    expect((await (await get("/drills/weak-areas", auth())).json()).domains).toBeNull();
  });

  test("a student with no analytics at all still gets a drill", async () => {
    await seedPool(5);
    const body = await (await get("/drills/weak-areas", auth())).json();
    expect(body.domains).toBeNull();
    expect(body.question_count).toBe(5);
  });

  test("a domain whose stats are not a mapping is skipped, and a missing accuracy counts as 1.0", async () => {
    await seedPool(5);
    await analyticsWith({ advanced_math: "not a mapping", algebra: {} });
    expect((await (await get("/drills/weak-areas", auth())).json()).domains).toBeNull();
  });

  test("question_count is held between 5 and 30", async () => {
    await seedPool(5);
    for (const question_count of [4, 31]) {
      const res = await get(`/drills/weak-areas?question_count=${question_count}`, auth());
      expect(res.status).toBe(422);
    }
    expect((await (await get("/drills/weak-areas?question_count=5", auth())).json()).question_count).toBe(5);
  });
});

// =================================================================================================
// New coverage — the two catalogues
// =================================================================================================

describe("GET /drills/domains", () => {
  test("both sections come back with all four domains whatever the bank holds", async () => {
    const module = await makeModule();
    for (let i = 0; i < 3; i++) await makeQuestion(module.id, { question_number: i + 1 });
    for (let i = 3; i < 5; i++) await makeQuestion(module.id, { question_number: i + 1, domain: "ALGEBRA" });

    const res = await get("/drills/domains", auth());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(Object.keys(body)).toEqual(["reading_writing", "math"]);
    expect(Object.keys(body.math)).toEqual([
      "algebra",
      "advanced_math",
      "problem_solving_data_analysis",
      "geometry_trigonometry",
    ]);
    expect(body.math.advanced_math).toBe(3);
    expect(body.math.algebra).toBe(2);
    expect(body.math.geometry_trigonometry).toBe(0);
    expect(body.reading_writing).toEqual({
      craft_and_structure: 0,
      information_and_ideas: 0,
      standard_english_conventions: 0,
      expression_of_ideas: 0,
    });
  });

  test("an empty bank has the same shape as a full one", async () => {
    const body = await (await get("/drills/domains", auth())).json();
    expect(body).toEqual({
      reading_writing: {
        craft_and_structure: 0,
        information_and_ideas: 0,
        standard_english_conventions: 0,
        expression_of_ideas: 0,
      },
      math: {
        algebra: 0,
        advanced_math: 0,
        problem_solving_data_analysis: 0,
        geometry_trigonometry: 0,
      },
    });
  });

  test("a blank question is not counted: a tile never offers what the drill would skip", async () => {
    const module = await makeModule();
    await makeQuestion(module.id, blank(1));
    expect((await (await get("/drills/domains", auth())).json()).math.advanced_math).toBe(0);
  });
});

/** The `by_difficulty` of an entry whose questions are all the helper's default MEDIUM. */
const medium = (n: number) => ({ easy: 0, medium: n, hard: 0 });

describe("GET /drills/skills", () => {
  test("tags are counted per domain, biggest first", async () => {
    const module = await makeModule();
    await makeQuestion(module.id, { question_number: 1, skill_tags: ["quadratics"] });
    await makeQuestion(module.id, { question_number: 2, skill_tags: ["quadratics"] });
    await makeQuestion(module.id, { question_number: 3, skill_tags: ["exponents"] });

    const res = await get("/drills/skills", auth());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body).toEqual({
      math: {
        advanced_math: [
          { tag: "quadratics", count: 2, by_difficulty: medium(2) },
          { tag: "exponents", count: 1, by_difficulty: medium(1) },
        ],
      },
    });
  });

  test("a domain nobody has tagged still gets an entry, under a synthetic tag", async () => {
    const module = await makeModule();
    await makeQuestion(module.id, { question_number: 1, skill_tags: ["quadratics"] });
    await makeQuestion(module.id, { question_number: 2, domain: "ALGEBRA", skill_tags: null });
    await makeQuestion(module.id, { question_number: 3, domain: "ALGEBRA", skill_tags: [] });

    const body = await (await get("/drills/skills", auth())).json();
    expect(Object.keys(body.math)).toEqual(["advanced_math", "algebra"]);
    expect(body.math.algebra).toEqual([{ tag: "__domain__algebra", count: 2, by_difficulty: medium(2) }]);

    // And the picker can send that sentinel straight back as a filter.
    const drill = await post("/drills/create", {
      json: { skill_tags: ["__domain__algebra"], question_count: 5 },
      ...auth(),
    });
    expect(drill.status).toBe(200);
    for (const q of (await drill.json()).questions) expect(q.domain).toBe("algebra");
  });

  test("one question tagged twice with the same skill is counted once", async () => {
    const module = await makeModule();
    await makeQuestion(module.id, { question_number: 1, skill_tags: ["quadratics", "quadratics"] });
    const body = await (await get("/drills/skills", auth())).json();
    expect(body.math.advanced_math).toEqual([{ tag: "quadratics", count: 1, by_difficulty: medium(1) }]);
  });

  test("each count is split by difficulty", async () => {
    const module = await makeModule();
    await makeQuestion(module.id, { question_number: 1, skill_tags: ["quadratics"], difficulty: "EASY" });
    await makeQuestion(module.id, { question_number: 2, skill_tags: ["quadratics"], difficulty: "HARD" });
    await makeQuestion(module.id, { question_number: 3, skill_tags: ["quadratics"], difficulty: "HARD" });
    await makeQuestion(module.id, { question_number: 4, domain: "ALGEBRA", difficulty: "EASY" });

    const body = await (await get("/drills/skills", auth())).json();
    expect(body.math.advanced_math).toEqual([
      { tag: "quadratics", count: 3, by_difficulty: { easy: 1, medium: 0, hard: 2 } },
    ]);
    expect(body.math.algebra).toEqual([
      { tag: "__domain__algebra", count: 1, by_difficulty: { easy: 1, medium: 0, hard: 0 } },
    ]);
  });

  test("a math domain sitting in a reading module is dropped as bad data", async () => {
    const module = await makeModule("READING_WRITING");
    await makeQuestion(module.id, { question_number: 1, skill_tags: ["quadratics"] });
    expect(await (await get("/drills/skills", auth())).json()).toEqual({});
  });

  test("?source splits the bank into official and platform questions", async () => {
    const module = await makeModule();
    await makeQuestion(module.id, { question_number: 1, skill_tags: ["official-skill"], is_official: true });
    await makeQuestion(module.id, { question_number: 2, skill_tags: ["platform-skill"] });

    const official = await (await get("/drills/skills?source=official", auth())).json();
    expect(official.math.advanced_math).toEqual([{ tag: "official-skill", count: 1, by_difficulty: medium(1) }]);

    const platform = await (await get("/drills/skills?source=platform", auth())).json();
    expect(platform.math.advanced_math).toEqual([{ tag: "platform-skill", count: 1, by_difficulty: medium(1) }]);

    // Anything else is no filter at all here — unlike /create, which reads an unknown source as
    // the platform bank (drillSource).
    const all = await (await get("/drills/skills?source=nonsense", auth())).json();
    expect(all.math.advanced_math).toHaveLength(2);
  });

  test("an empty bank is an empty object", async () => {
    expect(await (await get("/drills/skills", auth())).json()).toEqual({});
  });
});

// =================================================================================================
// New coverage — history
// =================================================================================================

describe("GET /drills/history", () => {
  /** Submit one drill, answering everything with `answer`. */
  async function submitDrill(answer: string) {
    const drill = await createDrill();
    await post("/drills/submit", {
      json: {
        answers: drill.questions.map((q: { id: number }) => ({ question_id: q.id, answer })),
        session_token: drill.session_token,
      },
      ...auth(),
    });
  }

  test("past drills come back newest first, with the totals across them", async () => {
    await seedPool(5);
    await submitDrill("A"); // 5/5
    await submitDrill("Z"); // 0/5

    const res = await get("/drills/history", auth());
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.total_drills).toBe(2);
    expect(body.total_questions).toBe(10);
    expect(body.total_correct).toBe(5);
    expect(body.overall_accuracy).toBe(50);
    expect(body.best_accuracy).toBe(100);
    expect(body.attempts[0].id).toBeGreaterThan(body.attempts[1].id);
    expect(body.attempts[0].accuracy).toBe(0);
    expect(body.attempts[1].accuracy).toBe(100);
    expect(body.domain_totals).toEqual({
      advanced_math: { correct: 5, total: 10, accuracy: 50 },
    });
    expect(Object.keys(body.attempts[0])).toEqual([
      "id",
      "total_questions",
      "correct_count",
      "accuracy",
      "section",
      "difficulty",
      "domain_breakdown",
      "completed_at",
    ]);
  });

  test("completed_at is the one timestamp in this API that ends in +00:00", async () => {
    await seedPool(5);
    await submitDrill("A");
    const body = await (await get("/drills/history", auth())).json();
    // Declared `str` and filled by datetime.isoformat(), so it never picks up the Z that
    // every other timestamp in the API carries.
    expect(body.attempts[0].completed_at).toMatch(/^\d{4}-\d{2}-\d{2}T[\d:.]+\+00:00$/);
    expect(body.attempts[0].completed_at).not.toContain("Z");
  });

  test("limit trims the list but not the totals it is computed from", async () => {
    await seedPool(5);
    await submitDrill("A");
    await submitDrill("Z");

    const body = await (await get("/drills/history?limit=1", auth())).json();
    expect(body.total_drills).toBe(1);
    expect(body.attempts).toHaveLength(1);
    expect(body.attempts[0].accuracy).toBe(0);

    const bad = await get("/drills/history?limit=0", auth());
    expect(bad.status).toBe(422);
  });

  test("a student who has never drilled gets zeroes and a null best", async () => {
    const body = await (await get("/drills/history", auth())).json();
    expect(body).toEqual({
      attempts: [],
      total_drills: 0,
      total_questions: 0,
      total_correct: 0,
      overall_accuracy: 0,
      best_accuracy: null,
      domain_totals: {},
    });
  });

  test("a breakdown entry with no domain is kept under the empty string", async () => {
    const now = new Date().toISOString();
    await db.insert(schema.drill_attempts).values({
      user_id: student.id,
      total_questions: 2,
      correct_count: 1,
      accuracy: 50,
      domain_breakdown: [{ correct: 1, total: 2 }],
      completed_at: now,
      created_at: now,
      updated_at: now,
    });

    const body = await (await get("/drills/history", auth())).json();
    expect(body.domain_totals).toEqual({ "": { correct: 1, total: 2, accuracy: 50 } });
  });

  test("one student never sees another's drills", async () => {
    const now = new Date().toISOString();
    await db.insert(schema.drill_attempts).values({
      user_id: student.id,
      total_questions: 1,
      correct_count: 1,
      accuracy: 100,
      domain_breakdown: [],
      completed_at: now,
      created_at: now,
      updated_at: now,
    });

    const other = await tokenFor(await createUser({ email: "other-driller@test.com" }));
    const body = await (await get("/drills/history", { headers: authHeaders(other) })).json();
    expect(body.total_drills).toBe(0);
  });
});

// =================================================================================================
// New coverage — the guard on every route
// =================================================================================================

test("every drill route requires a signed-in user", async () => {
  const responses = await Promise.all([
    post("/drills/create", { json: {} }),
    get("/drills/daily"),
    // The query validator runs after auth: a signed-out request whose query the validator would
    // refuse (a repeated source) is a 401, not a 422.
    get("/drills/daily?source=a&source=b"),
    post("/drills/submit", { json: { answers: [] } }),
    get("/drills/weak-areas"),
    get("/drills/domains"),
    get("/drills/history"),
    get("/drills/skills"),
  ]);
  for (const res of responses) {
    expect(res.status).toBe(401);
    expect(res.headers.get("www-authenticate")).toBe("Bearer");
    expect(await res.json()).toEqual({ detail: "Not authenticated" });
  }
});
