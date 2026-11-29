/**
 * The Question Bank's serving check (src/modules/questions/serving.ts): a question reaches a
 * pupil's drill only with a stem, real choices, an answer key that names one of them, and an
 * explanation, and without a "[IMAGE: …]" note where a picture should be.
 *
 * Three things are pinned: the rules themselves (servingProblems, no database), that the SQL
 * form of them agrees with the JavaScript one row for row (the drill pool and the tile counts
 * use the SQL, the drill and the admin report use the JavaScript), and what the routes do with
 * them: /drills/create, /drills/skills and /drills/domains skip a held-back question, and
 * GET /questions/held-back lists it with its reasons.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { inArray } from "drizzle-orm";
import { db, schema, sql as rawSql } from "../src/db/client";
import { servableClauseFor, servingProblems, type ServingFields } from "../src/modules/questions/serving";
import { authHeaders, cleanup, cleanupSat, get, post, testAdmin, testStudent, tokenFor } from "./helpers";

const MARK = "[bun-test]";
/** A tag no real question carries, so the skill count is exactly this file's rows. */
const TAG = `serving-check-${process.pid}`;
const WHY = `Because two and two make four ${MARK}`;
const OPTS = [
  { id: "A", text: "1", image_url: null },
  { id: "B", text: "2", image_url: null },
  { id: "C", text: "3", image_url: null },
  { id: "D", text: "4", image_url: null },
];
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk";

/** A ServingFields with good defaults; every case below changes one or two things. */
function fields(o: Partial<ServingFields> = {}): ServingFields {
  return {
    question_text: `What is 2+2? ${MARK}`,
    question_image_url: null,
    question_type: "MULTIPLE_CHOICE_MATH",
    options: OPTS,
    correct_answer: ["D"],
    explanation: WHY,
    explanation_image_url: null,
    explanation_video_url: null,
    ...o,
  };
}

const gridIn = (o: Partial<ServingFields> = {}) =>
  fields({ question_type: "STUDENT_PRODUCED_RESPONSE", options: null, correct_answer: ["4", "4.0"], ...o });

/** Every case: a name, the row, and what servingProblems must say about it. */
const CASES: [string, ServingFields, string[]][] = [
  ["a complete multiple-choice question", fields(), []],
  ["a grid-in with no options", gridIn(), []],
  ["a grid-in with an empty options list", gridIn({ options: [] }), []],
  ["an image-only choice", fields({ options: [OPTS[0], { id: "B", text: "", image_url: PNG }, OPTS[2], OPTS[3]], correct_answer: ["B"] }), []],
  ["a picture as the explanation", fields({ explanation: null, explanation_image_url: PNG }), []],
  ["a video as the explanation", fields({ explanation: "", explanation_video_url: "https://youtu.be/x" }), []],
  ["a picture as the stem", fields({ question_text: "", question_image_url: PNG }), []],
  ["an <img> inside a choice's text", fields({ options: [OPTS[0], { id: "B", text: `<img src="${PNG}">`, image_url: null }, OPTS[2], OPTS[3]] }), []],
  ["a plain [Figure 1] in a sentence", fields({ question_text: `In [Figure 1] the line rises. ${MARK}` }), []],
  ["a second accepted spelling", gridIn({ correct_answer: ["", "3/4"] }), []],

  ["no explanation", fields({ explanation: null }), ["explanation"]],
  ["an explanation that is only markup", fields({ explanation: "<p>&nbsp;</p>" }), ["explanation"]],
  ["a blank stem", fields({ question_text: `<p>  </p><!--${MARK}-->` }), ["stem"]],
  ["a key in the wrong case", fields({ correct_answer: ["d"] }), ["answer_key"]],
  ["a key naming no choice", fields({ correct_answer: ["E"] }), ["answer_key"]],
  ["a key that is a string, not a list", fields({ correct_answer: "D" }), ["answer_key"]],
  ["an empty key", fields({ correct_answer: [] }), ["answer_key"]],
  ["a key of blanks", gridIn({ correct_answer: [" "] }), ["answer_key"]],
  ["a key of numbers", gridIn({ correct_answer: [4] }), ["answer_key"]],
  ["a blank choice D", fields({ options: [OPTS[0], OPTS[1], OPTS[2], { id: "D", text: "", image_url: null }], correct_answer: ["A"] }), ["options"]],
  ["a choice that is only markup", fields({ options: [OPTS[0], OPTS[1], OPTS[2], { id: "D", text: "<p></p>", image_url: null }], correct_answer: ["A"] }), ["options"]],
  ["one choice", fields({ options: [OPTS[3]] }), ["options"]],
  ["no choices on multiple choice", fields({ options: null }), ["options"]],
  ["a repeated id", fields({ options: [OPTS[0], { ...OPTS[1], id: "A" }, OPTS[2], OPTS[3]] }), ["options"]],
  ["a choice with no id", fields({ options: [OPTS[0], { text: "2", image_url: null }, OPTS[2], OPTS[3]] }), ["options"]],
  ["a number as a choice's text", fields({ options: [OPTS[0], { id: "B", text: 2, image_url: null }, OPTS[2], OPTS[3]] }), ["options"]],
  ["options as an object", fields({ options: { A: "1", B: "2" }, correct_answer: ["A"] }), ["options"]],
  ["a grid-in whose options are a string", gridIn({ options: "1,2,3" }), ["options"]],
  ["an [IMAGE: …] note in the stem", fields({ question_text: `[IMAGE: graph of f] What is f(2)? ${MARK}` }), ["missing_picture"]],
  ["a [FIGURE 2: …] note in the stem", fields({ question_text: `[Figure 2: bar chart] Which bar? ${MARK}` }), ["missing_picture"]],
  ["a raw [[TABLE 1]] marker", fields({ question_text: `Use [[TABLE 1]] to answer. ${MARK}` }), ["missing_picture"]],
  ["a picture note in a choice", fields({ options: [OPTS[0], OPTS[1], OPTS[2], { id: "D", text: "[IMAGE: a triangle]", image_url: null }] }), ["missing_picture"]],
  ["two problems at once", fields({ correct_answer: ["E"], explanation: "" }), ["answer_key", "explanation"]],
];

describe("servingProblems", () => {
  for (const [name, row, expected] of CASES) {
    test(`${name} → ${expected.length ? expected.join(", ") : "served"}`, () => {
      expect(servingProblems(row)).toEqual(expected as never);
    });
  }
});

// =================================================================================================
// Against the database
// =================================================================================================

let ids: number[] = [];
/** id → the problems CASES says it has. */
const expectedById = new Map<number, string[]>();
let studentToken: string;
let adminToken: string;
let domainsBefore: number;

async function advancedMathCount(): Promise<number> {
  const body = await (await get("/drills/domains", { headers: authHeaders(studentToken) })).json();
  return body.math.advanced_math as number;
}

beforeAll(async () => {
  await cleanup();
  await cleanupSat();
  studentToken = await tokenFor(await testStudent());
  adminToken = await tokenFor(await testAdmin());
  domainsBefore = await advancedMathCount();

  const now = new Date().toISOString();
  const [t] = await db
    .insert(schema.tests)
    .values({
      title: `Serving Check ${MARK}`,
      test_type: "MINI_TEST",
      is_published: true,
      is_premium: false,
      order_index: 0,
      created_at: now,
      updated_at: now,
    })
    .returning();
  const [m] = await db
    .insert(schema.test_modules)
    .values({
      test_id: t!.id,
      section: "MATH",
      module: "MODULE_1",
      difficulty: "STANDARD",
      time_limit_minutes: 35,
      order_index: 0,
      created_at: now,
      updated_at: now,
    })
    .returning();

  let n = 0;
  for (const [, row, expected] of CASES) {
    n += 1;
    const [q] = await db
      .insert(schema.questions)
      .values({
        module_id: m!.id,
        question_number: n,
        question_text: row.question_text ?? "",
        question_image_url: row.question_image_url,
        question_type: row.question_type as "MULTIPLE_CHOICE_MATH",
        options: row.options,
        correct_answer: row.correct_answer,
        explanation: row.explanation,
        explanation_image_url: row.explanation_image_url,
        explanation_video_url: row.explanation_video_url,
        difficulty: "MEDIUM",
        domain: "ADVANCED_MATH",
        skill_tags: [TAG],
        times_answered: 0,
        times_correct: 0,
        created_at: now,
        updated_at: now,
      })
      .returning({ id: schema.questions.id });
    ids.push(q!.id);
    expectedById.set(q!.id, expected);
  }
});

afterAll(async () => {
  if (ids.length) await db.delete(schema.questions).where(inArray(schema.questions.id, ids));
  await cleanupSat();
  await cleanup();
});

const servedIds = () => ids.filter((id) => expectedById.get(id)!.length === 0);

describe("the SQL form", () => {
  test("agrees with servingProblems on every row", async () => {
    const rows = await rawSql.unsafe(
      `SELECT q.id, ${servableClauseFor("q")} AS ok FROM questions q WHERE q.id = ANY($1::int[]) ORDER BY q.id`,
      [ids],
    );
    const disagree = rows
      .map((r) => ({ id: r.id as number, sql: r.ok as boolean, js: expectedById.get(r.id as number)!.length === 0 }))
      .filter((r) => r.sql !== r.js)
      .map((r) => `${CASES[ids.indexOf(r.id)]![0]}: SQL says ${r.sql ? "served" : "held"}, JS ${r.js ? "served" : "held"}`);
    expect(disagree).toEqual([]);
    expect(rows.length).toBe(CASES.length);
  });

  test("the rows as stored give the same problems as the rows as written", async () => {
    const stored = await db.select().from(schema.questions).where(inArray(schema.questions.id, ids));
    for (const q of stored) expect(servingProblems(q)).toEqual(expectedById.get(q.id) as never);
  });
});

describe("the Question Bank", () => {
  test("a drill is built only from served questions", async () => {
    const res = await post("/drills/create", {
      json: { skill_tags: [TAG], question_count: 50 },
      headers: authHeaders(studentToken),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    const got = (body.questions as { id: number }[]).map((q) => q.id).sort((a, b) => a - b);
    expect(got).toEqual(servedIds().sort((a, b) => a - b));
  });

  test("the skill tile counts only served questions", async () => {
    const body = await (await get("/drills/skills", { headers: authHeaders(studentToken) })).json();
    const entry = (body.math.advanced_math as { tag: string; count: number }[]).find((s) => s.tag === TAG);
    expect(entry?.count).toBe(servedIds().length);
  });

  test("the domain tile counts only served questions", async () => {
    expect((await advancedMathCount()) - domainsBefore).toBe(servedIds().length);
  });
});

describe("GET /questions/held-back", () => {
  test("lists each held-back question with its reasons, and counts them", async () => {
    const res = await get("/questions/held-back", { headers: authHeaders(adminToken) });
    expect(res.status).toBe(200);
    const body = await res.json();

    const mine = (body.items as { id: number; problems: string[]; test_title: string; section: string; domain: string }[]).filter((i) =>
      expectedById.has(i.id),
    );
    const held = ids.filter((id) => expectedById.get(id)!.length > 0);
    expect(mine.map((i) => i.id).sort((a, b) => a - b)).toEqual(held.sort((a, b) => a - b));
    for (const item of mine) {
      expect(item.problems).toEqual(expectedById.get(item.id)!);
      expect(item.test_title).toBe(`Serving Check ${MARK}`);
      expect(item.section).toBe("math");
      expect(item.domain).toBe("advanced_math");
    }

    expect(body.checked).toBeGreaterThanOrEqual(CASES.length);
    expect(body.held_back).toBeGreaterThanOrEqual(held.length);
    expect(body.by_problem.missing_picture).toBeGreaterThanOrEqual(4);
    expect(Object.keys(body.by_problem)).toEqual(["stem", "options", "answer_key", "explanation", "missing_picture"]);
  });

  test("keeps uploaded pictures out of the list it sends", async () => {
    const text = await (await get("/questions/held-back", { headers: authHeaders(adminToken) })).text();
    expect(text).not.toContain("base64,");
  });

  test("is for staff only", async () => {
    const res = await get("/questions/held-back", { headers: authHeaders(studentToken) });
    expect(res.status).toBe(403);
  });
});
