/**
 * There is no backend/tests/test_math_vocab.py, so this suite is written against the Python
 * source and against the running FastAPI, which was probed for every edge case it asserts:
 * the lax `dict[int, str]` keys, the `[key]` suffix in a bad key's `loc`, the integer-truncated
 * `best_score`, the unlock chain, and the 204 that still carries a JSON content type.
 *
 * Fixture units carry a `[bun-test]` marker in their title so cleanup can find them again;
 * words and attempts cascade from the unit.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { asc, eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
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
let student: DbUser;

const admin = () => ({ headers: authHeaders(adminToken) });
const asStudent = () => ({ headers: authHeaders(studentToken) });

async function cleanupUnits() {
  await db
    .delete(schema.math_vocab_units)
    .where(like(schema.math_vocab_units.title, `%${MARK}`));
}

beforeEach(async () => {
  await cleanup();
  await cleanupUnits();
  adminToken = await tokenFor(await testAdmin());
  student = await testStudent();
  studentToken = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupUnits();
});

async function createUnit(title: string, orderIndex: number) {
  const now = new Date().toISOString();
  const [unit] = await db
    .insert(schema.math_vocab_units)
    .values({
      title: `${title} ${MARK}`,
      order_index: orderIndex,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return unit!;
}

const GREEK = ["alpha", "beta", "gamma", "delta", "epsilon"] as const;

/** `count` words named after Greek letters, each defined as "means <word>". */
async function addWords(unitId: number, count: number) {
  const rows = GREEK.slice(0, count).map((w, idx) => ({
    unit_id: unitId,
    word: w,
    definition: `means ${w}`,
    example_sentence: `A sentence about ${w}.`,
    part_of_speech: "noun",
    order_index: idx,
  }));
  return db.insert(schema.math_vocab_words).values(rows).returning();
}

async function addAttempt(
  unitId: number,
  correct: number,
  total: number,
  extra: { question_ids_used?: number[]; answers?: Record<string, string> } = {},
) {
  const [attempt] = await db
    .insert(schema.math_vocab_attempts)
    .values({
      user_id: student.id,
      unit_id: unitId,
      score_correct: correct,
      score_total: total,
      question_ids_used: extra.question_ids_used ?? [],
      answers: extra.answers ?? {},
      completed_at: new Date().toISOString(),
    })
    .returning();
  return attempt!;
}

describe("GET /math-vocab/units", () => {
  test("requires a signed-in user", async () => {
    expect((await get("/math-vocab/units")).status).toBe(401);
  });

  test("orders by order_index then id, and counts words", async () => {
    const second = await createUnit("Second", 1);
    const first = await createUnit("First", 0);
    await addWords(first.id, 4);

    const res = await get("/math-vocab/units", asStudent());
    expect(res.status).toBe(200);
    const rows = (await res.json()).filter((r: { title: string }) =>
      r.title.endsWith(MARK),
    );
    expect(rows.map((r: { id: number }) => r.id)).toEqual([first.id, second.id]);
    expect(rows[0]).toEqual({
      id: first.id,
      title: `First ${MARK}`,
      order_index: 0,
      word_count: 4,
      best_score: null,
      is_unlocked: true,
    });
    // An empty unit still appears, with a zero count — the join is an outer one.
    expect(rows[1].word_count).toBe(0);
  });

  test("truncates best_score the way Postgres integer division does", async () => {
    const unit = await createUnit("Only", 0);
    await addAttempt(unit.id, 5, 8); // 62.5% → 62, not 63
    await addAttempt(unit.id, 3, 8); // an earlier, worse attempt must not win

    const rows = (await (await get("/math-vocab/units", asStudent())).json()).filter(
      (r: { title: string }) => r.title.endsWith(MARK),
    );
    expect(rows[0].best_score).toBe(62);
  });

  test("ignores attempts whose score_total is zero", async () => {
    const unit = await createUnit("Only", 0);
    await addAttempt(unit.id, 0, 0);

    const rows = (await (await get("/math-vocab/units", asStudent())).json()).filter(
      (r: { title: string }) => r.title.endsWith(MARK),
    );
    expect(rows[0].best_score).toBeNull();
  });

  test("unlocks a unit only when the previous one reached 70", async () => {
    const one = await createUnit("One", 0);
    const two = await createUnit("Two", 1);
    const three = await createUnit("Three", 2);
    await addAttempt(one.id, 7, 10); // exactly 70 — the boundary passes

    const rows = (await (await get("/math-vocab/units", asStudent())).json()).filter(
      (r: { title: string }) => r.title.endsWith(MARK),
    );
    expect(rows.map((r: { is_unlocked: boolean }) => r.is_unlocked)).toEqual([
      true,
      true,
      false,
    ]);
    expect(rows.map((r: { id: number }) => r.id)).toEqual([one.id, two.id, three.id]);
  });

  test("a gap in the middle locks everything after it", async () => {
    const one = await createUnit("One", 0);
    await createUnit("Two", 1);
    await createUnit("Three", 2);
    await addAttempt(one.id, 10, 10);
    // Unit two is never attempted, so three stays locked no matter how one went.

    const rows = (await (await get("/math-vocab/units", asStudent())).json()).filter(
      (r: { title: string }) => r.title.endsWith(MARK),
    );
    expect(rows.map((r: { is_unlocked: boolean }) => r.is_unlocked)).toEqual([
      true,
      true,
      false,
    ]);
  });

  test("another student's attempts do not unlock anything", async () => {
    const one = await createUnit("One", 0);
    await createUnit("Two", 1);
    await addAttempt(one.id, 10, 10);

    const rows = (await (await get("/math-vocab/units", admin())).json()).filter(
      (r: { title: string }) => r.title.endsWith(MARK),
    );
    expect(rows[0].best_score).toBeNull();
    expect(rows[1].is_unlocked).toBe(false);
  });
});

describe("GET /math-vocab/units/{id}", () => {
  test("returns the unit with its words in order_index order", async () => {
    const unit = await createUnit("Only", 0);
    await addWords(unit.id, 3);

    const res = await get(`/math-vocab/units/${unit.id}`, asStudent());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["id", "title", "order_index", "words"]);
    expect(body.words.map((w: { word: string }) => w.word)).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(Object.keys(body.words[0])).toEqual([
      "id",
      "word",
      "definition",
      "example_sentence",
      "part_of_speech",
    ]);
  });

  test("404s on an unknown unit", async () => {
    const res = await get("/math-vocab/units/99999999", asStudent());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Unit not found");
  });

  test("422s on a non-integer unit id", async () => {
    const res = await get("/math-vocab/units/abc", asStudent());
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toMatchObject({
      type: "int_parsing",
      loc: ["path", "unit_id"],
    });
  });
});

describe("POST /math-vocab/units/{id}/quiz", () => {
  test("400s when the unit has fewer than four words", async () => {
    const unit = await createUnit("Only", 0);
    await addWords(unit.id, 3);

    const res = await post(`/math-vocab/units/${unit.id}/quiz`, asStudent());
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Unit needs at least 4 words for a quiz");
  });

  test("404s on an unknown unit", async () => {
    const res = await post("/math-vocab/units/99999999/quiz", asStudent());
    expect(res.status).toBe(404);
  });

  test("asks every word once and offers four options each", async () => {
    const unit = await createUnit("Only", 0);
    const words = await addWords(unit.id, 4);

    const res = await post(`/math-vocab/units/${unit.id}/quiz`, asStudent());
    expect(res.status).toBe(200);
    const body = await res.json();

    const asked = body.questions.map((q: { word_id: number }) => q.word_id).sort();
    expect(asked).toEqual(words.map((w) => w.id).sort());
    for (const q of body.questions) {
      const own = words.find((w) => w.id === q.word_id)!;
      expect(q.word).toBe(own.word);
      expect(q.options).toHaveLength(4);
      expect(q.options).toContain(own.definition);
      expect(new Set(q.options).size).toBe(4);
    }

    // The attempt row is written before the questions are built.
    const [attempt] = await db
      .select()
      .from(schema.math_vocab_attempts)
      .where(eq(schema.math_vocab_attempts.id, body.attempt_id));
    expect(attempt!.score_total).toBe(4);
    expect(attempt!.score_correct).toBe(0);
    expect(attempt!.answers).toEqual({});
    expect((attempt!.question_ids_used as number[]).slice().sort()).toEqual(asked);
  });

  test("caps a long unit at twenty questions", async () => {
    const unit = await createUnit("Long", 0);
    await db.insert(schema.math_vocab_words).values(
      Array.from({ length: 25 }, (_, i) => ({
        unit_id: unit.id,
        word: `word-${i}`,
        definition: `means word-${i}`,
        example_sentence: null,
        part_of_speech: null,
        order_index: i,
      })),
    );

    const body = await (await post(`/math-vocab/units/${unit.id}/quiz`, asStudent())).json();
    expect(body.questions).toHaveLength(20);
    expect(new Set(body.questions.map((q: { word_id: number }) => q.word_id)).size).toBe(20);
  });
});

describe("POST /math-vocab/units/{id}/quiz/{attemptId}/submit", () => {
  async function fixture() {
    const unit = await createUnit("Only", 0);
    const words = await addWords(unit.id, 4);
    const attempt = await addAttempt(unit.id, 0, 4, {
      question_ids_used: words.map((w) => w.id),
    });
    return { unit, words, attempt };
  }

  const submitPath = (unitId: number, attemptId: number) =>
    `/math-vocab/units/${unitId}/quiz/${attemptId}/submit`;

  test("scores the answers and rounds the percentage", async () => {
    const { unit, words, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), {
      ...asStudent(),
      json: {
        answers: {
          [words[0]!.id]: words[0]!.definition,
          [words[1]!.id]: words[1]!.definition,
          [words[2]!.id]: words[2]!.definition,
          [words[3]!.id]: "something else",
        },
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      attempt_id: attempt.id,
      score_correct: 3,
      score_total: 4,
      percentage: 75,
      passed: true,
    });

    const [row] = await db
      .select()
      .from(schema.math_vocab_attempts)
      .where(eq(schema.math_vocab_attempts.id, attempt.id));
    expect(row!.score_correct).toBe(3);
    expect(row!.answers).toEqual({
      [String(words[0]!.id)]: words[0]!.definition,
      [String(words[1]!.id)]: words[1]!.definition,
      [String(words[2]!.id)]: words[2]!.definition,
      [String(words[3]!.id)]: "something else",
    });
  });

  test("an unanswered question simply scores nothing", async () => {
    const { unit, words, attempt } = await fixture();
    const body = await (
      await post(submitPath(unit.id, attempt.id), {
        ...asStudent(),
        json: { answers: { [words[0]!.id]: words[0]!.definition } },
      })
    ).json();
    expect(body).toMatchObject({ score_correct: 1, score_total: 4, percentage: 25, passed: false });
  });

  test("an empty-string answer is falsy in Python too, so it never scores", async () => {
    const { unit, words, attempt } = await fixture();
    const body = await (
      await post(submitPath(unit.id, attempt.id), {
        ...asStudent(),
        json: { answers: { [words[0]!.id]: "" } },
      })
    ).json();
    expect(body.score_correct).toBe(0);
  });

  test("accepts the loose integer keys Pydantic accepts", async () => {
    const { unit, words, attempt } = await fixture();
    // " 6 ", "+6", "06" and "6.0" are all the integer 6 on the Python side.
    const res = await post(submitPath(unit.id, attempt.id), {
      ...asStudent(),
      raw: JSON.stringify({
        answers: {
          [` ${words[0]!.id} `]: words[0]!.definition,
          [`+${words[1]!.id}`]: words[1]!.definition,
          [`0${words[2]!.id}`]: words[2]!.definition,
          [`${words[3]!.id}.0`]: words[3]!.definition,
        },
      }),
    });
    expect(res.status).toBe(200);
    expect((await res.json()).score_correct).toBe(4);
  });

  test("two keys that coerce to the same integer collapse, last one winning", async () => {
    const { unit, words, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), {
      ...asStudent(),
      raw: JSON.stringify({
        answers: {
          [String(words[0]!.id)]: "wrong first",
          [`0${words[0]!.id}`]: words[0]!.definition,
        },
      }),
    });
    expect((await res.json()).score_correct).toBe(1);
    const [row] = await db
      .select()
      .from(schema.math_vocab_attempts)
      .where(eq(schema.math_vocab_attempts.id, attempt.id));
    expect(row!.answers).toEqual({ [String(words[0]!.id)]: words[0]!.definition });
  });

  test("422s int_parsing, with the [key] suffix, on a key that is not an integer", async () => {
    const { unit, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), {
      ...asStudent(),
      raw: '{"answers": {"zz": "x"}}',
    });
    expect(res.status).toBe(422);
    expect((await res.json()).detail).toEqual([
      {
        type: "int_parsing",
        loc: ["body", "answers", "zz", "[key]"],
        msg: "Input should be a valid integer, unable to parse string as an integer",
        input: "zz",
      },
    ]);
  });

  test("422s int_parsing on a fractional key", async () => {
    const { unit, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), {
      ...asStudent(),
      raw: '{"answers": {"6.5": "x"}}',
    });
    expect((await res.json()).detail[0]).toMatchObject({
      type: "int_parsing",
      loc: ["body", "answers", "6.5", "[key]"],
      input: "6.5",
    });
  });

  test("422s string_type on a value that is not a string, naming the original key", async () => {
    const { unit, words, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), {
      ...asStudent(),
      raw: `{"answers": {"0${words[0]!.id}": 5}}`,
    });
    expect(res.status).toBe(422);
    expect((await res.json()).detail).toEqual([
      {
        type: "string_type",
        loc: ["body", "answers", `0${words[0]!.id}`],
        msg: "Input should be a valid string",
        input: 5,
      },
    ]);
  });

  test("reports the bad key and the bad value of the same entry, key first", async () => {
    const { unit, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), {
      ...asStudent(),
      raw: '{"answers": {"zz": 5, "yy": "ok"}}',
    });
    const detail = (await res.json()).detail;
    expect(detail.map((d: { type: string; loc: unknown[] }) => [d.type, d.loc])).toEqual([
      ["int_parsing", ["body", "answers", "zz", "[key]"]],
      ["string_type", ["body", "answers", "zz"]],
      ["int_parsing", ["body", "answers", "yy", "[key]"]],
    ]);
  });

  test("422s dict_type on a null answers map", async () => {
    const { unit, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), {
      ...asStudent(),
      raw: '{"answers": null}',
    });
    expect((await res.json()).detail).toEqual([
      {
        type: "dict_type",
        loc: ["body", "answers"],
        msg: "Input should be a valid dictionary",
        input: null,
      },
    ]);
  });

  test("422s missing when answers is absent, reporting the parent object", async () => {
    const { unit, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), {
      ...asStudent(),
      raw: "{}",
    });
    expect((await res.json()).detail).toEqual([
      { type: "missing", loc: ["body", "answers"], msg: "Field required", input: {} },
    ]);
  });

  test("422s missing at the body when there is no body at all", async () => {
    const { unit, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), asStudent());
    expect((await res.json()).detail).toEqual([
      { type: "missing", loc: ["body"], msg: "Field required", input: null },
    ]);
  });

  test("404s on an attempt that belongs to someone else", async () => {
    const { unit, attempt } = await fixture();
    const res = await post(submitPath(unit.id, attempt.id), {
      ...admin(),
      json: { answers: {} },
    });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Attempt not found");
  });

  test("404s when the attempt belongs to a different unit", async () => {
    const { attempt } = await fixture();
    const other = await createUnit("Other", 1);
    const res = await post(submitPath(other.id, attempt.id), {
      ...asStudent(),
      json: { answers: {} },
    });
    expect(res.status).toBe(404);
  });
});

describe("GET /math-vocab/units/{id}/quiz/{attemptId}/review", () => {
  test("403s below the pass mark, with the sign the Python uses", async () => {
    const unit = await createUnit("Only", 0);
    const words = await addWords(unit.id, 4);
    const attempt = await addAttempt(unit.id, 2, 4, {
      question_ids_used: words.map((w) => w.id),
    });

    const res = await get(
      `/math-vocab/units/${unit.id}/quiz/${attempt.id}/review`,
      asStudent(),
    );
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Review only available after passing (≥70%)");
  });

  test("lists the wrong answers once the attempt passed", async () => {
    const unit = await createUnit("Only", 0);
    const words = await addWords(unit.id, 4);
    const attempt = await addAttempt(unit.id, 3, 4, {
      question_ids_used: words.map((w) => w.id),
      answers: {
        [String(words[0]!.id)]: words[0]!.definition,
        [String(words[1]!.id)]: words[1]!.definition,
        [String(words[2]!.id)]: words[2]!.definition,
        [String(words[3]!.id)]: "a guess",
      },
    });

    const res = await get(
      `/math-vocab/units/${unit.id}/quiz/${attempt.id}/review`,
      asStudent(),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      attempt_id: attempt.id,
      score_correct: 3,
      score_total: 4,
      percentage: 75,
      wrong_answers: [
        {
          word_id: words[3]!.id,
          word: words[3]!.word,
          your_answer: "a guess",
          correct_answer: words[3]!.definition,
          example_sentence: words[3]!.example_sentence,
        },
      ],
    });
  });

  test("an unanswered question counts as wrong, with a null your_answer", async () => {
    const unit = await createUnit("Only", 0);
    const words = await addWords(unit.id, 4);
    const attempt = await addAttempt(unit.id, 3, 4, {
      question_ids_used: words.map((w) => w.id),
      answers: Object.fromEntries(
        words.slice(0, 3).map((w) => [String(w.id), w.definition]),
      ),
    });

    const body = await (
      await get(`/math-vocab/units/${unit.id}/quiz/${attempt.id}/review`, asStudent())
    ).json();
    expect(body.wrong_answers).toEqual([
      {
        word_id: words[3]!.id,
        word: words[3]!.word,
        your_answer: null,
        correct_answer: words[3]!.definition,
        example_sentence: words[3]!.example_sentence,
      },
    ]);
  });

  test("404s on someone else's attempt", async () => {
    const unit = await createUnit("Only", 0);
    const attempt = await addAttempt(unit.id, 4, 4);
    const res = await get(
      `/math-vocab/units/${unit.id}/quiz/${attempt.id}/review`,
      admin(),
    );
    expect(res.status).toBe(404);
  });
});

describe("admin units", () => {
  test("every admin route refuses a student", async () => {
    const unit = await createUnit("Only", 0);
    expect((await get("/math-vocab/admin/units", asStudent())).status).toBe(403);
    expect(
      (await post("/math-vocab/admin/units", { ...asStudent(), json: { title: "x" } })).status,
    ).toBe(403);
    expect(
      (await patch(`/math-vocab/admin/units/${unit.id}`, { ...asStudent(), json: {} })).status,
    ).toBe(403);
    expect((await del(`/math-vocab/admin/units/${unit.id}`, asStudent())).status).toBe(403);
    expect(
      (await post(`/math-vocab/admin/units/${unit.id}/words`, { ...asStudent(), json: [] }))
        .status,
    ).toBe(403);
  });

  test("creates a unit one past the highest order_index", async () => {
    await createUnit("Only", 7);
    const highest = (
      await db
        .select()
        .from(schema.math_vocab_units)
        .orderBy(asc(schema.math_vocab_units.order_index))
    ).at(-1)!.order_index;

    const res = await post("/math-vocab/admin/units", {
      ...admin(),
      json: { title: `Made ${MARK}` },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["id", "title", "order_index"]);
    expect(body).toMatchObject({ title: `Made ${MARK}`, order_index: highest + 1 });
  });

  test("422s a create with no title", async () => {
    const res = await post("/math-vocab/admin/units", { ...admin(), json: {} });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toMatchObject({
      type: "missing",
      loc: ["body", "title"],
    });
  });

  test("patches only the fields that are present and not null", async () => {
    const unit = await createUnit("Only", 3);
    const res = await patch(`/math-vocab/admin/units/${unit.id}`, {
      ...admin(),
      json: { title: null, order_index: 9 },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: unit.id,
      title: `Only ${MARK}`,
      order_index: 9,
    });
  });

  test("an empty patch still bumps updated_at", async () => {
    const unit = await createUnit("Only", 0);
    await Bun.sleep(5);
    const res = await patch(`/math-vocab/admin/units/${unit.id}`, { ...admin(), json: {} });
    expect(res.status).toBe(200);

    const [row] = await db
      .select()
      .from(schema.math_vocab_units)
      .where(eq(schema.math_vocab_units.id, unit.id));
    expect(new Date(row!.updated_at).getTime()).toBeGreaterThan(
      new Date(unit.updated_at).getTime(),
    );
  });

  test("404s a patch or delete of an unknown unit", async () => {
    expect(
      (await patch("/math-vocab/admin/units/99999999", { ...admin(), json: { title: "x" } }))
        .status,
    ).toBe(404);
    const res = await del("/math-vocab/admin/units/99999999", admin());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Unit not found");
  });

  test("deletes with a 204 that still declares JSON, cascading to words", async () => {
    const unit = await createUnit("Only", 0);
    await addWords(unit.id, 4);

    const res = await del(`/math-vocab/admin/units/${unit.id}`, admin());
    expect(res.status).toBe(204);
    expect(res.headers.get("content-type")).toBe("application/json");
    expect(await res.text()).toBe("");

    const left = await db
      .select()
      .from(schema.math_vocab_words)
      .where(eq(schema.math_vocab_words.unit_id, unit.id));
    expect(left).toHaveLength(0);
  });

  test("imports words as a bare array, replacing whatever was there", async () => {
    const unit = await createUnit("Only", 0);
    await addWords(unit.id, 4);

    const res = await post(`/math-vocab/admin/units/${unit.id}/words`, {
      ...admin(),
      json: [
        { word: "zeta", definition: "means zeta", part_of_speech: "noun" },
        { word: "eta", definition: "means eta", example_sentence: "An eta sentence." },
      ],
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ status: "imported", count: 2 });

    const rows = await db
      .select()
      .from(schema.math_vocab_words)
      .where(eq(schema.math_vocab_words.unit_id, unit.id))
      .orderBy(asc(schema.math_vocab_words.order_index));
    expect(rows.map((r) => [r.word, r.order_index])).toEqual([
      ["zeta", 0],
      ["eta", 1],
    ]);
    expect(rows[0]!.example_sentence).toBeNull();
    expect(rows[1]!.part_of_speech).toBeNull();
  });

  test("an empty import clears the unit", async () => {
    const unit = await createUnit("Only", 0);
    await addWords(unit.id, 4);

    const res = await post(`/math-vocab/admin/units/${unit.id}/words`, {
      ...admin(),
      json: [],
    });
    expect(await res.json()).toEqual({ status: "imported", count: 0 });
    expect(
      await db
        .select()
        .from(schema.math_vocab_words)
        .where(eq(schema.math_vocab_words.unit_id, unit.id)),
    ).toHaveLength(0);
  });

  test("422s list_type when the import body is not an array", async () => {
    const unit = await createUnit("Only", 0);
    const res = await post(`/math-vocab/admin/units/${unit.id}/words`, {
      ...admin(),
      json: { word: "x" },
    });
    expect(res.status).toBe(422);
    expect((await res.json()).detail).toEqual([
      {
        type: "list_type",
        loc: ["body"],
        msg: "Input should be a valid list",
        input: { word: "x" },
      },
    ]);
  });

  test("422s a bad item by its index in the array", async () => {
    const unit = await createUnit("Only", 0);
    const res = await post(`/math-vocab/admin/units/${unit.id}/words`, {
      ...admin(),
      json: [{ word: "x" }],
    });
    expect((await res.json()).detail).toEqual([
      {
        type: "missing",
        loc: ["body", 0, "definition"],
        msg: "Field required",
        input: { word: "x" },
      },
    ]);
  });

  test("404s an import into an unknown unit", async () => {
    const res = await post("/math-vocab/admin/units/99999999/words", {
      ...admin(),
      json: [],
    });
    expect(res.status).toBe(404);
  });

  test("lists every unit with its words, published or not", async () => {
    const second = await createUnit("Second", 1);
    const first = await createUnit("First", 0);
    await addWords(first.id, 2);

    const rows = (await (await get("/math-vocab/admin/units", admin())).json()).filter(
      (r: { title: string }) => r.title.endsWith(MARK),
    );
    expect(rows.map((r: { id: number }) => r.id)).toEqual([first.id, second.id]);
    expect(Object.keys(rows[0])).toEqual([
      "id",
      "title",
      "order_index",
      "word_count",
      "words",
    ]);
    expect(rows[0].word_count).toBe(2);
    expect(rows[0].words.map((w: { word: string }) => w.word)).toEqual(["alpha", "beta"]);
    expect(rows[1].words).toEqual([]);
  });
});
