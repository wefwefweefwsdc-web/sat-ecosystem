/**
 * `official_questions.py` has no pytest file either, so this is new coverage rather than a port.
 *
 * Two behaviours here are easy to lose in a rewrite because nothing on screen shows them. The
 * first is that this importer is forgiving in exactly the way the Test-Builder one is not: a
 * question it cannot place costs that question and nothing else, because the batch is two
 * hundred questions an AI transcribed off a released exam and refusing all of them over one
 * typo is the worse failure. The second is the hidden container test — official questions are
 * not part of any exam, but `questions.module_id` is NOT NULL, so they hang off one unpublished
 * test called `__official_sat_questions__` with one module per section, created on first use and
 * reused forever after.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, inArray } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { DOMAIN_TOPICS } from "../src/lib/satTopics";
import { OFFICIAL_TEST_TITLE } from "../src/modules/officialQuestions/service";
import {
  authHeaders,
  cleanup,
  cleanupSat,
  createFullSat,
  get,
  post,
  testAdmin,
  testStudent,
  tokenFor,
} from "./helpers";

const SCHEMA = "/admin/official-questions/schema";
const IMPORT = "/admin/official-questions/import";
const STATS = "/admin/official-questions/stats";

let adminToken: string;
let studentToken: string;

/** The container test belongs to this module alone, and deleting it cascades to the bank. */
async function dropOfficialBank(): Promise<void> {
  await db.delete(schema.tests).where(eq(schema.tests.title, OFFICIAL_TEST_TITLE));
}

beforeEach(async () => {
  await cleanup();
  await cleanupSat();
  await dropOfficialBank();
  adminToken = await tokenFor(await testAdmin());
  studentToken = await tokenFor(await testStudent());
});

afterAll(async () => {
  await cleanup();
  await cleanupSat();
  await dropOfficialBank();
});

const asAdmin = () => authHeaders(adminToken);
const asStudent = () => authHeaders(studentToken);

/** One well-formed math question; every test varies it rather than restating it. */
const mcq = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  section: "math",
  domain: "algebra",
  skill_tags: ["Linear functions"],
  difficulty: "medium",
  question_type: "multiple_choice_math",
  question_text: "If $3x + 6 = 21$, what is the value of $x$?",
  options: [
    { id: "A", text: "3" },
    { id: "B", text: "5" },
  ],
  correct_answer: ["B"],
  explanation: "Subtract 6 from both sides, then divide by 3.",
  ...overrides,
});

/** And one well-formed Reading & Writing question, for the second module. */
const rw = (overrides: Record<string, unknown> = {}): Record<string, unknown> =>
  mcq({
    section: "reading_writing",
    domain: "craft_and_structure",
    skill_tags: ["Words in Context"],
    question_type: "multiple_choice",
    question_text: 'As used in line 12, "obscure" most nearly means',
    options: [
      { id: "A", text: "hidden" },
      { id: "B", text: "famous" },
    ],
    correct_answer: ["A"],
    ...overrides,
  });

const importBatch = (questions: unknown[], headers: Record<string, string> = asAdmin()) =>
  post(IMPORT, { json: { questions }, headers });

interface Bank {
  container: typeof schema.tests.$inferSelect | null;
  modules: (typeof schema.test_modules.$inferSelect)[];
  questions: (typeof schema.questions.$inferSelect)[];
}

/** Everything the importer wrote, module by module and then in question order. */
async function readBank(): Promise<Bank> {
  const [container] = await db
    .select()
    .from(schema.tests)
    .where(eq(schema.tests.title, OFFICIAL_TEST_TITLE));
  if (!container) return { container: null, modules: [], questions: [] };
  const modules = await db
    .select()
    .from(schema.test_modules)
    .where(eq(schema.test_modules.test_id, container.id))
    .orderBy(schema.test_modules.id);
  const questions = modules.length
    ? await db
        .select()
        .from(schema.questions)
        .where(
          inArray(
            schema.questions.module_id,
            modules.map((m) => m.id),
          ),
        )
        .orderBy(schema.questions.module_id, schema.questions.question_number)
    : [];
  return { container, modules, questions };
}

describe("who may reach the official importer", () => {
  test("anonymous gets 401 on all three routes", async () => {
    for (const res of [await get(SCHEMA), await get(STATS), await importBatch([mcq()], {})]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ detail: "Not authenticated" });
    }
  });

  test("a student gets 403 on all three routes", async () => {
    const as = asStudent();
    for (const res of [
      await get(SCHEMA, { headers: as }),
      await get(STATS, { headers: as }),
      await importBatch([mcq()], as),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toEqual({ detail: "Insufficient permissions" });
    }
  });
});

describe("GET /admin/official-questions/schema", () => {
  test("carries the prompt, the domain list and the examples, in that order", async () => {
    const res = await get(SCHEMA, { headers: asAdmin() });
    expect(res.status).toBe(200);
    expect(Object.keys(await res.json())).toEqual(["prompt", "domains", "example"]);
  });

  test("the prompt opens on the job and closes on the no-markdown rule", async () => {
    const body = await (await get(SCHEMA, { headers: asAdmin() })).json();
    expect(body.prompt).toStartWith(
      "You are converting official College Board SAT questions into structured JSON.",
    );
    expect(body.prompt).toEndWith(
      "- Return ONLY valid JSON. No markdown, no code fences, no extra text.\n",
    );
  });

  test("the prompt lists every domain and every topic under it", async () => {
    const body = await (await get(SCHEMA, { headers: asAdmin() })).json();
    for (const [domain, topics] of Object.entries(DOMAIN_TOPICS)) {
      expect(body.prompt).toContain(`  ${domain}:\n`);
      for (const topic of topics) expect(body.prompt).toContain(`    - "${topic}"`);
    }
  });

  test("`domains` is the shared topic list itself, not a second copy", async () => {
    const body = await (await get(SCHEMA, { headers: asAdmin() })).json();
    expect(body.domains).toEqual(DOMAIN_TOPICS);
  });

  test("both worked examples import without a single error", async () => {
    const body = await (await get(SCHEMA, { headers: asAdmin() })).json();
    const res = await importBatch(body.example.questions);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ imported: 2, skipped: 0, errors: [] });
  });
});

describe("the batch the validator refuses outright", () => {
  test("an empty list is a 422 with a sentence, not a list of issues", async () => {
    const res = await importBatch([]);
    expect(res.status).toBe(422);
    expect(await res.json()).toEqual({ detail: "No questions provided." });
  });

  test("nothing was written when the batch was refused", async () => {
    await importBatch([]);
    expect((await readBank()).container).toBeNull();
  });

  test("no `questions` key at all is a missing-field 422", async () => {
    const res = await post(IMPORT, { json: {}, headers: asAdmin() });
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail;
    expect(detail[0].type).toBe("missing");
    expect(detail[0].loc).toEqual(["body", "questions"]);
  });

  test("a question with no stem is a 422 — the key is required, unlike its contents", async () => {
    const { question_text: _drop, ...rest } = mcq();
    const res = await importBatch([rest]);
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail;
    expect(detail[0].type).toBe("missing");
    expect(detail[0].loc).toEqual(["body", "questions", 0, "question_text"]);
  });

  test("a missing answer key is a 422, because there is no sensible empty answer", async () => {
    const { correct_answer: _drop, ...rest } = mcq();
    const res = await importBatch([rest]);
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].loc).toEqual(["body", "questions", 0, "correct_answer"]);
  });

  test("an option that is a bare string is a dictionary-type 422", async () => {
    const res = await importBatch([mcq({ options: ["A"] })]);
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail;
    expect(detail[0].type).toBe("dict_type");
    expect(detail[0].loc).toEqual(["body", "questions", 0, "options", 0]);
  });
});

describe("the hidden container test", () => {
  test("the first import creates it, unpublished and free", async () => {
    await importBatch([mcq()]);
    const { container } = await readBank();
    expect(container).not.toBeNull();
    expect(container!.test_type).toBe("FULL_TEST");
    expect(container!.is_published).toBe(false);
    expect(container!.is_premium).toBe(false);
    expect(container!.description).toBeNull();
    expect(container!.section).toBeNull();
    expect(container!.time_limit_minutes).toBeNull();
  });

  test("its module is a Module 1 of standard difficulty with no clock", async () => {
    await importBatch([mcq()]);
    const { modules } = await readBank();
    expect(modules).toHaveLength(1);
    expect(modules[0]!.section).toBe("MATH");
    expect(modules[0]!.module).toBe("MODULE_1");
    expect(modules[0]!.difficulty).toBe("STANDARD");
    expect(modules[0]!.time_limit_minutes).toBe(0);
    expect(modules[0]!.order_index).toBe(0);
  });

  test("a second batch reuses the same test and the same module", async () => {
    await importBatch([mcq()]);
    const first = await readBank();
    await importBatch([mcq()]);
    const second = await readBank();
    expect(second.container!.id).toBe(first.container!.id);
    expect(second.modules).toHaveLength(1);
    expect(second.modules[0]!.id).toBe(first.modules[0]!.id);
    expect(second.questions).toHaveLength(2);
  });

  test("the two sections get one module each under the one test", async () => {
    await importBatch([mcq(), rw()]);
    const { container, modules } = await readBank();
    expect(container).not.toBeNull();
    expect(modules).toHaveLength(2);
    expect(modules.map((m) => m.section).sort()).toEqual(["MATH", "READING_WRITING"]);
  });

  test("a batch in which every question fails creates no container at all", async () => {
    const res = await importBatch([mcq({ section: "listening" })]);
    expect(await res.json()).toEqual({
      imported: 0,
      skipped: 1,
      errors: ["Question 1: unknown section 'listening' — use 'reading_writing' or 'math'"],
    });
    expect((await readBank()).container).toBeNull();
  });
});

describe("question numbering", () => {
  test("a batch numbers from one", async () => {
    await importBatch([mcq(), mcq(), mcq()]);
    expect((await readBank()).questions.map((q) => q.question_number)).toEqual([1, 2, 3]);
  });

  test("the next batch carries on from where the last one stopped", async () => {
    await importBatch([mcq(), mcq(), mcq()]);
    await importBatch([mcq(), mcq()]);
    expect((await readBank()).questions.map((q) => q.question_number)).toEqual([1, 2, 3, 4, 5]);
  });

  test("the sections are numbered independently, because they are separate modules", async () => {
    await importBatch([mcq(), rw(), mcq(), rw()]);
    const { modules, questions } = await readBank();
    for (const module of modules) {
      const numbers = questions
        .filter((q) => q.module_id === module.id)
        .map((q) => q.question_number);
      expect(numbers).toEqual([1, 2]);
    }
  });

  test("a skipped question does not consume a number", async () => {
    await importBatch([mcq(), mcq({ domain: "phrenology" }), mcq()]);
    expect((await readBank()).questions.map((q) => q.question_number)).toEqual([1, 2]);
  });
});

describe("the rows it writes", () => {
  test("every imported question is marked official", async () => {
    await importBatch([mcq(), rw()]);
    const { questions } = await readBank();
    expect(questions).toHaveLength(2);
    expect(questions.every((q) => q.is_official)).toBe(true);
  });

  test("the stem is trimmed and everything else is stored as sent", async () => {
    await importBatch([
      mcq({
        question_text: "   If $3x + 6 = 21$, what is the value of $x$?\n  ",
        question_image_url: "https://example.test/graph.png",
      }),
    ]);
    const [q] = (await readBank()).questions;
    expect(q!.question_text).toBe("If $3x + 6 = 21$, what is the value of $x$?");
    expect(q!.question_type).toBe("MULTIPLE_CHOICE_MATH");
    expect(q!.difficulty).toBe("MEDIUM");
    expect(q!.domain).toBe("ALGEBRA");
    expect(q!.skill_tags).toEqual(["Linear functions"]);
    expect(q!.correct_answer).toEqual(["B"]);
    expect(q!.explanation).toBe("Subtract 6 from both sides, then divide by 3.");
    expect(q!.question_image_url).toBe("https://example.test/graph.png");
  });

  test("the options are written through untouched, not normalised", async () => {
    await importBatch([mcq({ options: [{ id: "A", text: "3", note: "from the figure" }] })]);
    const [q] = (await readBank()).questions;
    expect(q!.options).toEqual([{ id: "A", text: "3", note: "from the figure" }]);
  });

  test("a grid-in carries no options at all", async () => {
    await importBatch([
      mcq({ question_type: "student_produced_response", options: null, correct_answer: ["5"] }),
    ]);
    const [q] = (await readBank()).questions;
    expect(q!.question_type).toBe("STUDENT_PRODUCED_RESPONSE");
    expect(q!.options).toBeNull();
  });

  test("the columns it never names take their model defaults", async () => {
    await importBatch([mcq()]);
    const [q] = (await readBank()).questions;
    expect(q!.passage_id).toBeNull();
    expect(q!.question_image_alt).toBeNull();
    expect(q!.explanation_image_url).toBeNull();
    expect(q!.explanation_video_url).toBeNull();
    expect(q!.explanation_video_start_seconds).toBeNull();
    expect(q!.answer_constraints).toBeNull();
    expect(q!.table_data).toBeNull();
    expect(q!.times_answered).toBe(0);
    expect(q!.times_correct).toBe(0);
  });

  test("the optional fields fall back to nothing rather than to a placeholder", async () => {
    const { skill_tags: _t, explanation: _e, ...rest } = mcq();
    await importBatch([rest]);
    const [q] = (await readBank()).questions;
    expect(q!.skill_tags).toEqual([]);
    expect(q!.explanation).toBeNull();
    expect(q!.question_image_url).toBeNull();
  });
});

describe("the fields it corrects rather than refuses", () => {
  test("an unknown question type becomes a plain multiple choice", async () => {
    await importBatch([mcq({ question_type: "essay" })]);
    expect((await readBank()).questions[0]!.question_type).toBe("MULTIPLE_CHOICE");
  });

  test("an unknown difficulty becomes medium", async () => {
    await importBatch([mcq({ difficulty: "brutal" })]);
    expect((await readBank()).questions[0]!.difficulty).toBe("MEDIUM");
  });

  test("section and domain are lowercased and trimmed before they are read", async () => {
    const res = await importBatch([mcq({ section: "  MATH ", domain: " Algebra  " })]);
    expect(await res.json()).toEqual({ imported: 1, skipped: 0, errors: [] });
    expect((await readBank()).questions[0]!.domain).toBe("ALGEBRA");
  });
});

describe("the questions it refuses one at a time", () => {
  test("an unknown section names the two that would have worked", async () => {
    const res = await importBatch([mcq({ section: "listening" })]);
    expect((await res.json()).errors).toEqual([
      "Question 1: unknown section 'listening' — use 'reading_writing' or 'math'",
    ]);
  });

  test("an unknown domain is reported without a suggestion, since there are eight", async () => {
    const res = await importBatch([mcq({ domain: "phrenology" })]);
    expect((await res.json()).errors).toEqual(["Question 1: unknown domain 'phrenology'"]);
  });

  test("a stem of nothing but whitespace is reported as empty", async () => {
    const res = await importBatch([mcq({ question_text: "   \n  " })]);
    expect((await res.json()).errors).toEqual(["Question 1: question_text is empty"]);
  });

  test("a section named after an Object property is refused, not looked up on the prototype", async () => {
    const res = await importBatch([mcq({ section: "constructor" })]);
    expect(await res.json()).toEqual({
      imported: 0,
      skipped: 1,
      errors: ["Question 1: unknown section 'constructor' — use 'reading_writing' or 'math'"],
    });
    expect((await readBank()).questions).toHaveLength(0);
  });

  test("the good questions in a mixed batch all land", async () => {
    const res = await importBatch([
      mcq(),
      mcq({ section: "listening" }),
      rw(),
      mcq({ domain: "phrenology" }),
      mcq({ question_text: " " }),
      rw(),
    ]);
    expect(await res.json()).toEqual({
      imported: 3,
      skipped: 3,
      errors: [
        "Question 2: unknown section 'listening' — use 'reading_writing' or 'math'",
        "Question 4: unknown domain 'phrenology'",
        "Question 5: question_text is empty",
      ],
    });
    expect((await readBank()).questions).toHaveLength(3);
  });

  test("the label is the position in the document, skipped questions included", async () => {
    const res = await importBatch([mcq(), mcq(), mcq({ domain: "phrenology" })]);
    expect((await res.json()).errors).toEqual(["Question 3: unknown domain 'phrenology'"]);
  });
});

describe("GET /admin/official-questions/stats", () => {
  test("an empty bank still answers with all three numbers", async () => {
    const res = await get(STATS, { headers: asAdmin() });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body)).toEqual(["total", "platform", "official"]);
    expect(body.total).toBe(body.platform + body.official);
  });

  test("an import moves `official` and leaves `platform` alone", async () => {
    const before = await (await get(STATS, { headers: asAdmin() })).json();
    await importBatch([mcq(), rw(), mcq({ section: "listening" })]);
    const after = await (await get(STATS, { headers: asAdmin() })).json();
    expect(after.official).toBe(before.official + 2);
    expect(after.platform).toBe(before.platform);
    expect(after.total).toBe(before.total + 2);
  });

  test("a platform test's questions count as platform, never as official", async () => {
    const before = await (await get(STATS, { headers: asAdmin() })).json();
    const sat = await createFullSat(3, 2);
    const written = (
      await db.select().from(schema.questions).where(
        inArray(
          schema.questions.module_id,
          sat.modules.map((m) => m.id),
        ),
      )
    ).length;
    const after = await (await get(STATS, { headers: asAdmin() })).json();
    expect(written).toBeGreaterThan(0);
    expect(after.platform).toBe(before.platform + written);
    expect(after.official).toBe(before.official);
  });
});
