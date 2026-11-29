/**
 * Port of backend/tests/test_trial.py — the public guest catalog, the enumeration guard on
 * POST /trial/start, and the sign-up gate on GET /trial/{token}/review.
 *
 * The pytest suite ran on SQLite, where `trial_attempts` does not exist at all: it is created
 * only by backend/migrate.py, never by the SQLAlchemy metadata. That cost it two things, and
 * both come back here because bun runs against the real Postgres:
 *   - the hero-test case could only assert "not a 403" and had to swallow the InterfaceError
 *     the insert raised; here /start really opens a session, so the 200 is asserted whole;
 *   - the review gate had to monkeypatch the module's `_get_trial` helper to hand the endpoint
 *     a canned row; here the row is inserted, so the gate is exercised against real jsonb.
 *
 * Beyond the eight pytest cases, the quirks the port's header docblock calls out and that
 * test_trial.py already circles are pinned: the blurred /results shape (scores withheld,
 * `total_correct` renamed `correct_count`, `status` frozen at "blurred" even after the claim),
 * the fact that /review's 400 "not yet completed" is checked *before* its 403 claim gate, the
 * purely positional `is_accessible` whose hero exemption lives only inside /start, and the
 * static-segment-before-`:token` route order.
 *
 * Fixture tests carry a `[bun-test]` marker in the title so cleanup can find them again;
 * modules and questions cascade. `trial_attempts.test_id` is ON DELETE SET NULL, not cascade,
 * so trial rows are deleted first, while they still point at the fixture.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { GUEST_FREE_MOCK_COUNT } from "../src/modules/trial/service";
import { authHeaders, cleanup, get, post, testStudent, tokenFor, type DbUser } from "./helpers";

const { test_modules, tests, trial_attempts } = schema;

const MARK = "[bun-test]";
/** Every trial row this file inserts by hand starts with it, so cleanup can match on token. */
const TOKEN_PREFIX = "buntesttrial";

const now = () => new Date().toISOString();

// ---------------------------------------------------------------------------------------------
// fixtures
// ---------------------------------------------------------------------------------------------

type DbTest = typeof tests.$inferSelect;

/**
 * `_make_mock_course_test` — one published, in_mock_course test with a single tiny module.
 *
 * The title is what decides catalog position: `_parse_test_number` reads the first run of
 * digits out of it, so "Mock Test 3" sorts at 3 and an unnumbered title falls to the 9999
 * sentinel and lands last, broken only by order_index. The `[bun-test]` marker carries no
 * digits of its own, which is the reason it can be appended without moving anything.
 */
async function makeMockCourseTest(
  title: string,
  orderIndex: number,
  isHeroTest = false,
): Promise<DbTest> {
  const stamp = now();
  const [test] = await db
    .insert(tests)
    .values({
      title: `${title} ${MARK}`,
      description: `${title} description`,
      test_type: "FULL_TEST",
      time_limit_minutes: 134,
      is_published: true,
      is_premium: false,
      order_index: orderIndex,
      in_mock_course: true,
      is_hero_test: isHeroTest,
      created_at: stamp,
      updated_at: stamp,
    })
    .returning();

  const [module] = await db
    .insert(test_modules)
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

  await db.insert(schema.questions).values(
    [1, 2].map((questionNumber) => ({
      module_id: module!.id,
      question_number: questionNumber,
      question_text: `Question ${questionNumber} for ${title}?`,
      question_type: "MULTIPLE_CHOICE" as const,
      options: [
        { id: "A", text: "1", image_url: null },
        { id: "B", text: "2", image_url: null },
      ],
      correct_answer: ["A"],
      difficulty: "MEDIUM" as const,
      times_answered: 0,
      times_correct: 0,
      created_at: stamp,
      updated_at: stamp,
    })),
  );

  return test!;
}

/**
 * The `mock_catalog_tests` fixture: seven in_mock_course tests, in catalog order.
 *   idx 0-4 -> inside the free window (GUEST_FREE_MOCK_COUNT === 5)
 *   idx 5   -> locked, an ordinary mock test
 *   idx 6   -> locked by index, but is_hero_test, which /start exempts and /catalog does not
 */
async function makeCatalog(): Promise<DbTest[]> {
  const out: DbTest[] = [];
  for (let i = 0; i < GUEST_FREE_MOCK_COUNT; i += 1) {
    out.push(await makeMockCourseTest(`Mock Test ${i}`, i));
  }
  out.push(await makeMockCourseTest("Locked Mock Test", GUEST_FREE_MOCK_COUNT));
  out.push(await makeMockCourseTest("Hero Mock Test", GUEST_FREE_MOCK_COUNT + 1, true));
  return out;
}

/** The canned completed trial the pytest suite faked by monkeypatching `_get_trial`. */
const SCORE_DATA = {
  rw_score: 600,
  math_score: 600,
  total_score: 1200,
  total_correct: 0,
  total_questions: 0,
  accuracy: 0,
};

async function makeTrialRow(
  suffix: string,
  overrides: Partial<typeof trial_attempts.$inferInsert> = {},
): Promise<string> {
  const token = `${TOKEN_PREFIX}${suffix}`;
  await db.insert(trial_attempts).values({
    token,
    test_id: null,
    guest_name: "Mehmon",
    guest_surname: "",
    status: "completed",
    modules_done: [],
    all_answers: {},
    score_data: SCORE_DATA,
    created_at: now(),
    ...overrides,
  });
  return token;
}

async function cleanupTrial(): Promise<void> {
  // Trial rows first: the FK to `tests` is ON DELETE SET NULL, so dropping the fixture tests
  // would orphan them rather than take them with it.
  const fixtures = await db.select({ id: tests.id }).from(tests).where(like(tests.title, `%${MARK}`));
  if (fixtures.length) {
    await db.delete(trial_attempts).where(
      inArray(
        trial_attempts.test_id,
        fixtures.map((t) => t.id),
      ),
    );
  }
  await db.delete(trial_attempts).where(like(trial_attempts.token, `${TOKEN_PREFIX}%`));
  await db.delete(tests).where(like(tests.title, `%${MARK}`));
}

beforeEach(async () => {
  await cleanup();
  await cleanupTrial();
});

afterAll(async () => {
  await cleanup();
  await cleanupTrial();
});

// ---------------------------------------------------------------------------------------------
// GET /trial/catalog
// ---------------------------------------------------------------------------------------------

describe("GET /trial/catalog", () => {
  test("marks the first five accessible and exposes no question content", async () => {
    const fixtures = await makeCatalog();

    const res = await get("/trial/catalog");
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.free_count).toBe(GUEST_FREE_MOCK_COUNT);

    const items = data.items;
    expect(items).toHaveLength(fixtures.length);
    // Items come back in catalog (parsed title number, then order_index) order.
    expect(items.map((i: any) => i.id)).toEqual(fixtures.map((t) => t.id));

    items.forEach((item: any, idx: number) => {
      expect(item.is_accessible).toBe(idx < GUEST_FREE_MOCK_COUNT);
      expect(item.module_count).toBe(1);
      expect(item.question_count).toBe(2);
      expect(item.title).toBe(fixtures[idx]!.title);
      // No per-question content is ever exposed by the catalog.
      expect(item).not.toHaveProperty("questions");
      expect(item).not.toHaveProperty("options");
      expect(item).not.toHaveProperty("correct_answer");
    });
  });

  test("an item carries metadata only, and exactly these keys", async () => {
    const fixtures = await makeCatalog();
    const items = (await (await get("/trial/catalog")).json()).items;

    expect(items[0]).toEqual({
      id: fixtures[0]!.id,
      title: `Mock Test 0 ${MARK}`,
      description: "Mock Test 0 description",
      module_count: 1,
      question_count: 2,
      time_limit_minutes: 134,
      is_accessible: true,
    });
  });

  test("the hero test is listed locked even though /start will let a guest play it", async () => {
    const fixtures = await makeCatalog();
    const hero = fixtures[fixtures.length - 1]!;
    const items = (await (await get("/trial/catalog")).json()).items;

    // `is_accessible` is purely positional; the hero exemption exists only inside /start.
    expect(items.find((i: any) => i.id === hero.id).is_accessible).toBe(false);
    expect((await post("/trial/start", { json: { test_id: hero.id } })).status).toBe(200);
  });

  test("is a public, guest-facing endpoint", async () => {
    await makeCatalog();
    expect((await get("/trial/catalog")).status).toBe(200);
  });
});

// ---------------------------------------------------------------------------------------------
// POST /trial/start — the enumeration guard
// ---------------------------------------------------------------------------------------------

describe("POST /trial/start", () => {
  test("a locked mock test is rejected", async () => {
    const fixtures = await makeCatalog();
    const locked = fixtures[GUEST_FREE_MOCK_COUNT]!; // idx 5, not the hero
    expect(locked.is_hero_test).toBe(false);

    const res = await post("/trial/start", { json: { test_id: locked.id } });
    expect(res.status).toBe(403);
    const detail: string = (await res.json()).detail;
    expect(detail.toLowerCase()).toContain("account");

    // The guard refuses before any session is opened.
    const rows = await db.select().from(trial_attempts).where(eq(trial_attempts.test_id, locked.id));
    expect(rows).toHaveLength(0);
  });

  test("a nonexistent test id is a 404, not the guard's 403", async () => {
    const res = await post("/trial/start", { json: { test_id: 999999 } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Test not found" });
  });

  test("a negative test id is a 404", async () => {
    const res = await post("/trial/start", { json: { test_id: -1 } });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Test not found" });
  });

  test("the hero test bypasses the guard and really opens a session", async () => {
    const fixtures = await makeCatalog();
    const hero = fixtures[fixtures.length - 1]!;
    expect(hero.is_hero_test).toBe(true);

    const res = await post("/trial/start", { json: { test_id: hero.id } });
    // The pytest suite could only assert "not a 403" — SQLite had no trial_attempts table.
    expect(res.status).not.toBe(403);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.token).toMatch(/^[0-9a-f]{32}$/);
    expect(body.test_id).toBe(hero.id);
    expect(body.test_title).toBe(hero.title);
    expect(body.first_module).toEqual({
      id: expect.any(Number),
      section: "math",
      module: "module_1",
      question_count: 2,
      time_limit_minutes: 35,
    });

    const [row] = await db.select().from(trial_attempts).where(eq(trial_attempts.token, body.token));
    expect(row!.status).toBe("in_progress");
    expect(row!.test_id).toBe(hero.id);
    // No name was sent, so the Uzbek default stands and the surname stays "".
    expect(row!.guest_name).toBe("Mehmon");
    expect(row!.guest_surname).toBe("");
    expect(row!.user_id).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// GET /trial/{token}/review — the sign-up/claim gate
// ---------------------------------------------------------------------------------------------

describe("GET /trial/{token}/review", () => {
  test("an unclaimed guest cannot see the full review via their token alone", async () => {
    const token = await makeTrialRow("unclaimed");

    const res = await get(`/trial/${token}/review`);
    expect(res.status).toBe(403);
    const detail: string = (await res.json()).detail.toLowerCase();
    expect(detail.includes("sign up") || detail.includes("log in")).toBe(true);
  });

  test("once claimed, the review is returned", async () => {
    const student = await testStudent();
    const token = await makeTrialRow("claimed", { user_id: student.id });

    const res = await get(`/trial/${token}/review`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.total_score).toBe(1200);
    expect(body).toEqual({
      guest_name: "Mehmon",
      guest_surname: "",
      total_score: 1200,
      rw_score: 600,
      math_score: 600,
      modules: [],
      // Recomputed from the review loop, not read out of score_data.
      summary: { total_correct: 0, total_questions: 0, accuracy: 0 },
    });
  });

  test("the gate is a data check, not an identity check", async () => {
    // Whoever holds the token sees the review once *some* account has claimed the trial —
    // the route carries no authentication at all, so a second guest reads it unauthenticated.
    const student = await testStudent();
    const token = await makeTrialRow("anyholder", { user_id: student.id });
    expect((await get(`/trial/${token}/review`)).status).toBe(200);
  });

  test("an unfinished trial is a 400 before the claim gate can answer 403", async () => {
    const token = await makeTrialRow("inprogress", { status: "in_progress", score_data: null });

    const res = await get(`/trial/${token}/review`);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ detail: "Trial not yet completed" });
  });

  test("an unknown token is a 404", async () => {
    const res = await get(`/trial/${TOKEN_PREFIX}nosuchtoken/review`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Trial session not found" });
  });
});

// ---------------------------------------------------------------------------------------------
// GET /trial/{token}/results — the blurred page the gate exists to protect
// ---------------------------------------------------------------------------------------------

describe("GET /trial/{token}/results", () => {
  test("withholds the scaled scores and renames total_correct", async () => {
    const token = await makeTrialRow("blurred", {
      score_data: { ...SCORE_DATA, total_correct: 42, total_questions: 98, accuracy: 42.9 },
    });

    const res = await get(`/trial/${token}/results`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toEqual({
      guest_name: "Mehmon",
      guest_surname: "",
      status: "blurred",
      total_questions: 98,
      // score_data calls it total_correct; the response model calls it correct_count.
      correct_count: 42,
      accuracy: 42.9,
    });
    // The 200-800 numbers are the only thing the blur actually hides.
    expect(body).not.toHaveProperty("total_score");
    expect(body).not.toHaveProperty("rw_score");
    expect(body).not.toHaveProperty("math_score");
    expect(body).not.toHaveProperty("total_correct");
  });

  test("status stays \"blurred\" after the claim reveals the scores", async () => {
    const student: DbUser = await testStudent();
    const token = await makeTrialRow("stillblurred");

    const claim = await post(`/trial/${token}/claim`, {
      headers: authHeaders(await tokenFor(student)),
    });
    expect(claim.status).toBe(200);
    const claimed = await claim.json();
    expect(claimed.total_score).toBe(1200);
    expect(claimed.message).toBe("Your trial results have been saved to your account!");

    // The claim unlocked /review, but /results is hardcoded and never changes its mind.
    expect((await get(`/trial/${token}/review`)).status).toBe(200);
    const results = await (await get(`/trial/${token}/results`)).json();
    expect(results.status).toBe("blurred");
  });
});

// ---------------------------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------------------------

describe("routing", () => {
  test("the static segments are not swallowed by the :token family", async () => {
    // Registration order is what keeps these four out of `/:token/...`; each must reach its
    // own handler rather than the token lookup's "Trial session not found".
    const catalog = await get("/trial/catalog");
    expect(catalog.status).toBe(200);
    expect(await catalog.json()).toHaveProperty("free_count");

    const hero = await get("/trial/hero");
    expect(hero.status).toBe(200);
    expect(await hero.json()).toHaveProperty("hero_test");

    const mocks = await get("/trial/mocks");
    expect(mocks.status).toBe(200);
    expect(await mocks.json()).toHaveProperty("mocks");

    // /start is the POST twin, and it answers the body's test_id, never a token lookup.
    const start = await post("/trial/start", { json: { test_id: 999999 } });
    expect(await start.json()).toEqual({ detail: "Test not found" });

    // The token family is live all the same — an unknown token still 404s through it.
    const token = await get(`/trial/catalog/results`);
    expect(token.status).toBe(404);
    expect(await token.json()).toEqual({ detail: "Trial session not found" });
  });
});
