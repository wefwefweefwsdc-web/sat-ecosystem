/**
 * `import_json.py` has no pytest file, so this is new coverage rather than a port: the
 * importer is the one write path that accepts a document written by a language model, and
 * every one of its forgiving fallbacks — unknown question type, unknown difficulty, unknown
 * domain, a duplicated module, a question with nothing in it — is a decision that has to keep
 * behaving the same way after the rewrite.
 *
 * The three hard errors (`test_type`, `section`, `module`) are checked for their exact
 * sentences and, where the failure happens mid-document, for leaving nothing behind.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { decodeFigureSpec, OPTION_FIGURE_WIDTH } from "@sat/contracts/figures";
import { db, schema } from "../src/db/client";
import { authHeaders, cleanup, get, post, testAdmin, testStudent, tokenFor } from "./helpers";

const SUFFIX = "[bun-test]";
const TITLE = `Imported SAT ${SUFFIX}`;

let adminToken: string;
let studentToken: string;

/** The importer writes passages too, and they survive their test on `ON DELETE SET NULL`. */
async function cleanupImported(): Promise<void> {
  await db.delete(schema.tests).where(like(schema.tests.title, `%${SUFFIX}`));
  await db.delete(schema.passages).where(like(schema.passages.title, `%${SUFFIX}`));
}

beforeEach(async () => {
  await cleanup();
  await cleanupImported();
  adminToken = await tokenFor(await testAdmin());
  studentToken = await tokenFor(await testStudent());
});

afterAll(async () => {
  await cleanup();
  await cleanupImported();
});

const asAdmin = () => authHeaders(adminToken);
const asStudent = () => authHeaders(studentToken);

interface OptionIn {
  id: string;
  text: string;
  image_note?: string;
}

function question(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    question_number: 1,
    question_text: "What is the value of x?",
    options: [
      { id: "A", text: "one" },
      { id: "B", text: "two" },
      { id: "C", text: "three" },
      { id: "D", text: "four" },
    ] satisfies OptionIn[],
    correct_answer: "B",
    ...overrides,
  };
}

function payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    title: TITLE,
    modules: [
      {
        section: "reading_writing",
        module: "module_1",
        time_limit_minutes: 32,
        questions: [question()],
      },
    ],
    ...overrides,
  };
}

const importDoc = (body: unknown, headers: Record<string, string> = asAdmin()) =>
  post("/import/json", { json: body, headers });

/** Everything the importer wrote for one test id, in creation order. */
async function readBack(testId: number) {
  const test = await db.query.tests.findFirst({ where: eq(schema.tests.id, testId) });
  const modules = await db
    .select()
    .from(schema.test_modules)
    .where(eq(schema.test_modules.test_id, testId))
    .orderBy(schema.test_modules.id);
  const questions = await Promise.all(
    modules.map((m) =>
      db
        .select()
        .from(schema.questions)
        .where(eq(schema.questions.module_id, m.id))
        .orderBy(schema.questions.id),
    ),
  );
  return { test, modules, questions };
}

describe("POST /import/json — access", () => {
  test("anonymous is 401", async () => {
    const res = await importDoc(payload(), {});
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ detail: "Not authenticated" });
  });

  test("a student is 403", async () => {
    const res = await importDoc(payload(), asStudent());
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Insufficient permissions" });
  });

  test("a document with no title is 422", async () => {
    const res = await importDoc({ modules: [] });
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.detail[0].type).toBe("missing");
    expect(body.detail[0].loc).toEqual(["body", "title"]);
  });
});

describe("POST /import/json — the happy path", () => {
  test("creates an unpublished test and reports what it wrote", async () => {
    const res = await importDoc(
      payload({
        description: "November 2023",
        test_type: "section_test",
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [question(), question({ question_number: 2 })],
          },
          {
            section: "math",
            module: "module_1",
            difficulty: "harder",
            time_limit_minutes: 35,
            questions: [question({ question_number: 1, question_type: "multiple_choice_math" })],
          },
        ],
      }),
    );
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.title).toBe(TITLE);
    expect(body.modules_created).toBe(2);
    expect(body.questions_created).toBe(3);
    expect(body.skipped).toEqual([]);
    expect(body.status).toBe("draft");
    expect(body.message).toBe(
      "Created 3 questions across 2 modules. Open Test Builder to review and publish.",
    );

    const { test, modules } = await readBack(body.test_id);
    expect(test!.is_published).toBe(false);
    expect(test!.is_premium).toBe(false);
    expect(test!.test_type).toBe("SECTION_TEST");
    expect(test!.description).toBe("November 2023");
    expect(test!.mock_status).toBe("draft");
    expect(modules.map((m) => [m.section, m.module, m.difficulty, m.order_index])).toEqual([
      ["READING_WRITING", "MODULE_1", "STANDARD", 0],
      ["MATH", "MODULE_1", "HARDER", 1],
    ]);
  });

  test("an absent description gets the placeholder one", async () => {
    const res = await importDoc(payload());
    const body = await res.json();
    const { test } = await readBack(body.test_id);
    expect(test!.description).toBe("Imported via JSON — review before publishing");
  });

  test("an empty description gets it too, because Python asks `or`", async () => {
    const res = await importDoc(payload({ description: "" }));
    const { test } = await readBack((await res.json()).test_id);
    expect(test!.description).toBe("Imported via JSON — review before publishing");
  });
});

describe("POST /import/json — the three hard errors", () => {
  test("an unknown test_type names the four that work", async () => {
    const res = await importDoc(payload({ test_type: "pop_quiz" }));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      detail: "Invalid test_type: pop_quiz. Use: full_test, section_test, module_test, mini_test",
    });
  });

  test("an unknown section names the two that work", async () => {
    const res = await importDoc(
      payload({
        modules: [{ section: "listening", module: "module_1", time_limit_minutes: 32, questions: [] }],
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      detail: "Invalid section 'listening'. Use: reading_writing, math",
    });
  });

  test("an unknown module names the two that work", async () => {
    const res = await importDoc(
      payload({
        modules: [
          { section: "math", module: "module_3", time_limit_minutes: 35, questions: [] },
        ],
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      detail: "Invalid module 'module_3'. Use: module_1, module_2",
    });
  });

  test("a section name that is an Object property is still a 400, not a write", async () => {
    const res = await importDoc(
      payload({
        modules: [
          { section: "constructor", module: "module_1", time_limit_minutes: 32, questions: [] },
        ],
      }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      detail: "Invalid section 'constructor'. Use: reading_writing, math",
    });
  });

  test("a failure on the second module leaves nothing behind", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [question()],
          },
          { section: "listening", module: "module_1", time_limit_minutes: 32, questions: [] },
        ],
      }),
    );
    expect(res.status).toBe(400);
    const left = await db.select().from(schema.tests).where(eq(schema.tests.title, TITLE));
    expect(left).toEqual([]);
  });
});

describe("POST /import/json — the forgiving fallbacks", () => {
  test("an unknown module difficulty becomes standard", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_2",
            difficulty: "impossible",
            time_limit_minutes: 35,
            questions: [question()],
          },
        ],
      }),
    );
    const { modules } = await readBack((await res.json()).test_id);
    expect(modules[0]!.difficulty).toBe("STANDARD");
  });

  test("an unknown question type, difficulty and domain fall back", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [
              question({ question_type: "essay", difficulty: "brutal", domain: "poetry" }),
            ],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.question_type).toBe("MULTIPLE_CHOICE");
    expect(questions[0]![0]!.difficulty).toBe("MEDIUM");
    expect(questions[0]![0]!.domain).toBeNull();
  });

  test("a null correct_answer becomes an empty list, a string becomes a one-item list", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [
              question({ question_number: 1, correct_answer: null }),
              question({ question_number: 2, correct_answer: "C" }),
              question({ question_number: 3, correct_answer: ["1/2", "0.5"] }),
            ],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]!.map((q) => q.correct_answer)).toEqual([[], ["C"], ["1/2", "0.5"]]);
  });

  test("a duplicated (section, module, difficulty) is skipped, and order_index keeps the hole", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question()],
          },
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question({ question_number: 2 })],
          },
          {
            section: "math",
            module: "module_2",
            time_limit_minutes: 35,
            questions: [question()],
          },
        ],
      }),
    );
    const body = await res.json();
    expect(body.modules_created).toBe(2);
    expect(body.questions_created).toBe(2);
    const { modules } = await readBack(body.test_id);
    // The third module keeps index 2 even though it is the second one written.
    expect(modules.map((m) => [m.module, m.order_index])).toEqual([
      ["MODULE_1", 0],
      ["MODULE_2", 2],
    ]);
  });
});

describe("POST /import/json — the blank-question gate", () => {
  test("a question with no stem is skipped and reported", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question(), question({ question_number: 7, question_text: "   " })],
          },
        ],
      }),
    );
    const body = await res.json();
    expect(body.questions_created).toBe(1);
    expect(body.skipped).toEqual([
      "Module 1 question 7: skipped — no text/image, or too few options; would render blank for students",
    ]);
    expect(body.message).toBe(
      "Created 1 questions across 1 modules. Open Test Builder to review and publish." +
        " 1 question(s) were skipped as blank — see 'skipped' for details.",
    );
  });

  test("a question with one option is skipped", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question({ options: [{ id: "A", text: "only" }] })],
          },
        ],
      }),
    );
    const body = await res.json();
    expect(body.questions_created).toBe(0);
    expect(body.skipped).toHaveLength(1);
  });

  test("a grid-in with no options at all is kept", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [
              question({
                question_type: "student_produced_response",
                options: null,
                correct_answer: ["5"],
              }),
            ],
          },
        ],
      }),
    );
    const body = await res.json();
    expect(body.questions_created).toBe(1);
    expect(body.skipped).toEqual([]);
    const { questions } = await readBack(body.test_id);
    expect(questions[0]![0]!.options).toBeNull();
  });

  test("the module number in a skip line is the document's, not the written one", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question()],
          },
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question({ question_number: 4 })],
          },
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [question({ question_number: 9, question_text: "" })],
          },
        ],
      }),
    );
    const body = await res.json();
    expect(body.skipped).toEqual([
      "Module 3 question 9: skipped — no text/image, or too few options; would render blank for students",
    ]);
  });
});

describe("POST /import/json — text handling", () => {
  test("plain text becomes paragraphs and single newlines become breaks", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [question({ question_text: "First line\nsecond line\n\nSecond paragraph" })],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.question_text).toBe(
      "<p>First line<br>second line</p><p>Second paragraph</p>",
    );
  });

  test("inline formatting is kept inside the paragraphs, not a reason to skip them", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [
              question({
                question_text: "The word <u>consensus</u> means\n\nWhich choice is <i>most</i> logical?",
              }),
            ],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.question_text).toBe(
      "<p>The word <u>consensus</u> means</p><p>Which choice is <em>most</em> logical?</p>",
    );
  });

  test("options, explanations and math go through the converter too", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [
              question({
                question_text: "A ticket costs $15 and a meal $20. If $x < 5$, what is $x$?",
                options: [
                  { id: "A", text: "$\\frac{1}{2}$" },
                  { id: "B", text: "$3" },
                  { id: "C", text: "x<sup>2</sup>" },
                  { id: "D", text: "AT&T" },
                ],
                explanation: "Divide both sides.\n\nThen check.",
              }),
            ],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const q = questions[0]![0]!;
    expect(q.question_text).toBe(
      "<p>A ticket costs <span>&#36;</span>15 and a meal <span>&#36;</span>20. If $x &lt; 5$, what is $x$?</p>",
    );
    expect(q.options).toEqual([
      { id: "A", text: "$\\frac{1}{2}$", image_url: null },
      { id: "B", text: "<span>&#36;</span>3", image_url: null },
      { id: "C", text: "x<sup>2</sup>", image_url: null },
      { id: "D", text: "AT&amp;T", image_url: null },
    ]);
    expect(q.explanation).toBe("<p>Divide both sides.</p><p>Then check.</p>");
  });

  test("LaTeX whose backslashes JSON ate is repaired", async () => {
    // A model that writes `"\frac"` in JSON sends a form feed then `rac`, and `"\times"` a tab
    // then `imes` — the same characters these two JS escapes make.
    const mangled = (JSON.parse('{"t": "$\\frac{1}{2} \\times 3$"}') as { t: string }).t;
    expect(mangled).toBe("$\frac{1}{2} \times 3$");
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question({ question_text: mangled })],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.question_text).toBe("<p>$\\frac{1}{2} \\times 3$</p>");
  });

  test("an image note is prepended to the stem and appended to the option", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [
              question({
                question_text: "Which graph shows the function?",
                image_note: "a parabola opening upward",
                options: [
                  { id: "A", text: "left", image_note: "a line" },
                  { id: "B", text: "right", image_note: "" },
                ],
              }),
            ],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const q = questions[0]![0]!;
    expect(q.question_text).toBe(
      "<p>[IMAGE: a parabola opening upward]</p><p>Which graph shows the function?</p>",
    );
    expect(q.options).toEqual([
      { id: "A", text: "left[IMAGE: a line]", image_url: null },
      { id: "B", text: "right", image_url: null },
    ]);
  });

  test("a stem that is only an image note is kept, because the note is text", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question({ question_text: "", image_note: "a right triangle" })],
          },
        ],
      }),
    );
    const body = await res.json();
    expect(body.questions_created).toBe(1);
  });
});

describe("POST /import/json — passages", () => {
  test("questions sharing a passage share one row, and a different passage gets its own", async () => {
    const shared = `A long passage about sleep. ${SUFFIX}`;
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [
              question({ question_number: 1, passage: shared, passage_title: `Sleep ${SUFFIX}` }),
              question({ question_number: 2, passage: shared, passage_title: `Sleep ${SUFFIX}` }),
              question({
                question_number: 3,
                passage: `A different passage entirely. ${SUFFIX}`,
                passage_title: `Other ${SUFFIX}`,
              }),
            ],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const ids = questions[0]!.map((q) => q.passage_id);
    expect(ids[0]).not.toBeNull();
    expect(ids[1]).toBe(ids[0]!);
    expect(ids[2]).not.toBe(ids[0]!);

    const row = await db.query.passages.findFirst({
      where: eq(schema.passages.id, ids[0]!),
    });
    expect(row!.content).toBe(`<p>A long passage about sleep. ${SUFFIX}</p>`);
  });

  test("the cache key is the first hundred characters, so a longer tail is not a new passage", async () => {
    const head = "x".repeat(100);
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [
              question({ question_number: 1, passage: head + "AAA", passage_title: `P ${SUFFIX}` }),
              question({ question_number: 2, passage: head + "BBB", passage_title: `P ${SUFFIX}` }),
            ],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![1]!.passage_id).toBe(questions[0]![0]!.passage_id!);
  });

  test("the cache is per module, so the same passage in two modules is written twice", async () => {
    const shared = `Shared across modules. ${SUFFIX}`;
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [question({ passage: shared, passage_title: `M1 ${SUFFIX}` })],
          },
          {
            section: "reading_writing",
            module: "module_2",
            time_limit_minutes: 32,
            questions: [question({ passage: shared, passage_title: `M2 ${SUFFIX}` })],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.passage_id).not.toBe(questions[1]![0]!.passage_id!);
  });
});

describe("POST /import/json — tables", () => {
  const sales = { title: "Sales", headers: ["Year", "Units"], rows: [["2020", "14"], ["2021", "19"]] };
  const salesHtml =
    "<p><strong>Sales</strong></p><table><thead><tr><th>Year</th><th>Units</th></tr></thead>" +
    "<tbody><tr><td>2020</td><td>14</td></tr><tr><td>2021</td><td>19</td></tr></tbody></table>";

  const mathModule = (questions: unknown[]) => ({
    modules: [{ section: "math", module: "module_1", time_limit_minutes: 35, questions }],
  });
  const rwModule = (questions: unknown[]) => ({
    modules: [{ section: "reading_writing", module: "module_1", time_limit_minutes: 32, questions }],
  });

  test("a marker in the stem is replaced by the table, between the paragraphs", async () => {
    const res = await importDoc(
      payload(
        mathModule([
          question({ question_text: "The table shows sales.\n[[TABLE 1]]\nHow many in 2021?", tables: [sales] }),
        ]),
      ),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.question_text).toBe(
      `<p>The table shows sales.</p>${salesHtml}<p>How many in 2021?</p>`,
    );
  });

  test("a marker in the passage puts the table in the passage", async () => {
    const res = await importDoc(
      payload(
        rwModule([
          question({
            passage: `Researchers counted units. ${SUFFIX}\n\n[[table 1]]`,
            passage_title: `Units ${SUFFIX}`,
            tables: [sales],
          }),
        ]),
      ),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const q = questions[0]![0]!;
    const passage = await db.query.passages.findFirst({ where: eq(schema.passages.id, q.passage_id!) });
    expect(passage!.content).toBe(`<p>Researchers counted units. ${SUFFIX}</p>${salesHtml}`);
    expect(q.question_text).toBe("<p>What is the value of x?</p>");
  });

  test("a marker in an option puts the table in that option, title and all", async () => {
    const res = await importDoc(
      payload(
        mathModule([
          question({
            options: [
              { id: "A", text: "[[TABLE 1]]" },
              { id: "B", text: "[[TABLE 2]]" },
            ],
            tables: [
              { title: null, headers: ["x", "y"], rows: [["1", "2"]] },
              { title: "B", headers: [], rows: [["3", "4"]] },
            ],
          }),
        ]),
      ),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.options).toEqual([
      {
        id: "A",
        text: "<table><thead><tr><th>x</th><th>y</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table>",
        image_url: null,
      },
      {
        id: "B",
        text: "<strong>B</strong><br><table><tbody><tr><td>3</td><td>4</td></tr></tbody></table>",
        image_url: null,
      },
    ]);
  });

  test("a table no marker names is appended to the stem when there is no passage", async () => {
    const res = await importDoc(payload(mathModule([question({ question_text: "How many in 2021?", tables: [sales] })])));
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.question_text).toBe(`<p>How many in 2021?</p>${salesHtml}`);
  });

  test("a table no marker names is appended to the passage when there is one", async () => {
    const res = await importDoc(
      payload(
        rwModule([
          question({ passage: `Researchers counted units. ${SUFFIX}`, passage_title: `Units ${SUFFIX}`, tables: [sales] }),
        ]),
      ),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const q = questions[0]![0]!;
    const passage = await db.query.passages.findFirst({ where: eq(schema.passages.id, q.passage_id!) });
    expect(passage!.content).toBe(`<p>Researchers counted units. ${SUFFIX}</p>${salesHtml}`);
    expect(q.question_text).toBe("<p>What is the value of x?</p>");
  });

  test("a shared passage is written once, and a table only a later question brought goes after its stem", async () => {
    const shared = `Researchers counted units. ${SUFFIX}`;
    const other = { title: null, headers: ["Q"], rows: [["9"]] };
    const res = await importDoc(
      payload(
        rwModule([
          question({ question_number: 1, passage: shared, passage_title: `Units ${SUFFIX}`, tables: [sales] }),
          question({ question_number: 2, passage: shared, passage_title: `Units ${SUFFIX}`, tables: [sales, other] }),
        ]),
      ),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const [q1, q2] = questions[0]!;
    expect(q2!.passage_id).toBe(q1!.passage_id!);
    const passage = await db.query.passages.findFirst({ where: eq(schema.passages.id, q1!.passage_id!) });
    expect(passage!.content).toBe(`<p>${shared}</p>${salesHtml}`);
    expect(q1!.question_text).toBe("<p>What is the value of x?</p>");
    expect(q2!.question_text).toBe(
      "<p>What is the value of x?</p><table><thead><tr><th>Q</th></tr></thead><tbody><tr><td>9</td></tr></tbody></table>",
    );
  });

  test("numbers, booleans and nulls in cells are written as text, and short rows are padded", async () => {
    const res = await importDoc(
      payload(
        mathModule([
          question({
            question_text: "[[TABLE 1]]",
            tables: [{ headers: ["n", "ok", "note"], rows: [[1, true, null], [2.5]] }],
          }),
        ]),
      ),
    );
    expect(res.status).toBe(200);
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.question_text).toBe(
      "<table><thead><tr><th>n</th><th>ok</th><th>note</th></tr></thead>" +
        "<tbody><tr><td>1</td><td>true</td><td></td></tr><tr><td>2.5</td><td></td><td></td></tr></tbody></table>",
    );
  });

  test("tables: null is no tables, and an empty table is dropped rather than drawn", async () => {
    const res = await importDoc(
      payload(
        mathModule([
          question({ question_number: 1, tables: null }),
          question({ question_number: 2, tables: [{ title: "Blank", headers: [" "], rows: [[""]] }] }),
        ]),
      ),
    );
    expect(res.status).toBe(200);
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]!.map((q) => q.question_text)).toEqual([
      "<p>What is the value of x?</p>",
      "<p>What is the value of x?</p>",
    ]);
  });

  test("a marker naming a table that is not there stays visible for the reviewer", async () => {
    const res = await importDoc(payload(mathModule([question({ question_text: "See [[TABLE 2]] below.", tables: [sales] })])));
    const { questions } = await readBack((await res.json()).test_id);
    // Table 1 is named by nothing, so it is appended; table 2 does not exist, so its marker stays.
    expect(questions[0]![0]!.question_text).toBe(`<p>See [[TABLE 2]] below.</p>${salesHtml}`);
  });

  test("a table the model drew as HTML is rebuilt from its cells", async () => {
    const res = await importDoc(
      payload(
        mathModule([
          question({
            question_text:
              'Use the table.<table border="1"><caption>Sales</caption><tr><th>Year</th><th>Units</th></tr>' +
              "<tr><td>2020</td><td>14</td></tr><tr><td>2021</td><td onclick=\"x()\">19</td></tr></table>",
          }),
        ]),
      ),
    );
    const { questions } = await readBack((await res.json()).test_id);
    expect(questions[0]![0]!.question_text).toBe(`<p>Use the table.</p>${salesHtml}`);
  });

  test("a table in a 422 is reported against the question's tables field", async () => {
    const res = await importDoc(payload(mathModule([question({ tables: [{ rows: "not a list" }] })])));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.detail[0].loc).toEqual(["body", "modules", 0, "questions", 0, "tables", 0, "rows"]);
  });
});

/** A string as a regular expression that matches exactly it. */
const literal = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** One drawn figure as a passage, a stem or an explanation stores it: an `<img>` in its own paragraph. */
const FIGURE_P =
  '<p><img src="data:image/svg\\+xml;base64,[A-Za-z0-9+/]+=*" alt="[^"<>]+" width="\\d+" height="\\d+"></p>';

/** The `src` of every `<img>` in some HTML, in order. */
const imgSrcs = (html: string) => [...html.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]!);

interface OptionOut {
  id: string;
  text: string;
  image_url: string | null;
  image_alt?: string;
}

describe("POST /import/json — figures", () => {
  const line = {
    type: "graph",
    x: { min: -5, max: 5, step: 1, label: "x" },
    y: { min: -5, max: 5, step: 1, label: "y" },
    lines: ["y = 2x - 1"],
  };
  const lineAlt = "Graph in the xy-plane, x from −5 to 5 and y from −5 to 5: line y = 2x - 1.";
  const bars = { type: "bar_chart", categories: ["Mon", "Tue"], values: [3, 5], y: { min: 0, max: 6, step: 2 } };

  const mathModule = (questions: unknown[]) => ({
    modules: [{ section: "math", module: "module_1", time_limit_minutes: 35, questions }],
  });
  const rwModule = (questions: unknown[]) => ({
    modules: [{ section: "reading_writing", module: "module_1", time_limit_minutes: 32, questions }],
  });

  test("a marker in the stem is replaced by the drawn figure, which still carries its spec", async () => {
    const res = await importDoc(
      payload(
        mathModule([
          question({ question_text: "The graph is shown.\n[[FIGURE 1]]\nWhat is its slope?", figures: [line] }),
        ]),
      ),
    );
    expect(res.status).toBe(200);
    const { questions } = await readBack((await res.json()).test_id);
    const html = questions[0]![0]!.question_text;
    expect(html).toMatch(new RegExp(`^<p>The graph is shown\\.</p>${FIGURE_P}<p>What is its slope\\?</p>$`));
    expect(html).toContain(`alt="${lineAlt}"`);
    // The Test Builder reopens a figure for editing by reading the spec back out of the image.
    expect(decodeFigureSpec(imgSrcs(html)[0]!)).toEqual(line);
  });

  test("a marker in the passage puts the figure in the passage", async () => {
    const res = await importDoc(
      payload(
        rwModule([
          question({
            passage: `Visits rose midweek. ${SUFFIX}\n\n[[figure 1]]\n\nThey fell again on Friday.`,
            passage_title: `Visits ${SUFFIX}`,
            figures: [bars],
          }),
        ]),
      ),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const q = questions[0]![0]!;
    const passage = await db.query.passages.findFirst({ where: eq(schema.passages.id, q.passage_id!) });
    expect(passage!.content).toMatch(
      new RegExp(`^<p>Visits rose midweek\\. ${literal(SUFFIX)}</p>${FIGURE_P}<p>They fell again on Friday\\.</p>$`),
    );
    expect(q.question_text).toBe("<p>What is the value of x?</p>");
  });

  test("an answer choice that is a figure is stored as the option's image, its description as the alt", async () => {
    const res = await importDoc(
      payload(
        mathModule([
          question({
            options: [
              { id: "A", text: "", figure: line },
              { id: "B", text: "None of these" },
            ],
          }),
        ]),
      ),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const [a, b] = questions[0]![0]!.options as OptionOut[];
    expect(a!.text).toBe("");
    expect(a!.image_url).toStartWith("data:image/svg+xml;base64,");
    expect(a!.image_alt).toBe(lineAlt);
    expect(decodeFigureSpec(a!.image_url!)).toEqual(line);
    // Drawn at the width answer choices are shown at, not at a stem figure's.
    expect(atob(a!.image_url!.split(",")[1]!)).toContain(` width="${OPTION_FIGURE_WIDTH}"`);
    // A choice with no figure is written exactly as it always was: no image_alt key at all.
    expect(b).toEqual({ id: "B", text: "None of these", image_url: null });
  });

  test("a figure no marker names goes after the passage, or after the stem when there is none", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [question({ passage: `Visits by day. ${SUFFIX}`, passage_title: `Visits ${SUFFIX}`, figures: [bars] })],
          },
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question({ question_text: "What is the slope?", figures: [line] })],
          },
        ],
      }),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const rw = questions[0]![0]!;
    const passage = await db.query.passages.findFirst({ where: eq(schema.passages.id, rw.passage_id!) });
    expect(passage!.content).toMatch(new RegExp(`^<p>Visits by day\\. ${literal(SUFFIX)}</p>${FIGURE_P}$`));
    expect(rw.question_text).toBe("<p>What is the value of x?</p>");
    expect(questions[1]![0]!.question_text).toMatch(new RegExp(`^<p>What is the slope\\?</p>${FIGURE_P}$`));
  });

  test("a figure only the explanation names is drawn there and nowhere else", async () => {
    const res = await importDoc(
      payload(mathModule([question({ explanation: "It rises 2 for every 1 across.\n\n[[FIGURE 1]]", figures: [line] })])),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const q = questions[0]![0]!;
    expect(q.explanation).toMatch(new RegExp(`^<p>It rises 2 for every 1 across\\.</p>${FIGURE_P}$`));
    expect(q.question_text).toBe("<p>What is the value of x?</p>");
  });

  test("a shared passage is written once, and a figure only a later question brought goes after its stem", async () => {
    const shared = `Visits by day. ${SUFFIX}`;
    const res = await importDoc(
      payload(
        rwModule([
          question({ question_number: 1, passage: shared, passage_title: `Visits ${SUFFIX}`, figures: [bars] }),
          question({ question_number: 2, passage: shared, passage_title: `Visits ${SUFFIX}`, figures: [bars, line] }),
        ]),
      ),
    );
    const { questions } = await readBack((await res.json()).test_id);
    const [q1, q2] = questions[0]!;
    expect(q2!.passage_id).toBe(q1!.passage_id!);
    const passage = await db.query.passages.findFirst({ where: eq(schema.passages.id, q1!.passage_id!) });
    expect(passage!.content).toMatch(new RegExp(`^<p>${literal(shared)}</p>${FIGURE_P}$`));
    expect(q1!.question_text).toBe("<p>What is the value of x?</p>");
    expect(q2!.question_text).toMatch(new RegExp(`^<p>What is the value of x\\?</p>${FIGURE_P}$`));
    expect(decodeFigureSpec(imgSrcs(q2!.question_text)[0]!)).toEqual(line);
  });

  test("a figure that cannot be drawn says why in its place, and the question still imports", async () => {
    const res = await importDoc(
      payload(
        mathModule([
          question({
            question_text: "[[FIGURE 1]]\n\nWhich is true?",
            figures: [{ type: "graph", x: { min: 5, max: -5 }, y: { min: -5, max: 5 } }],
            options: [
              { id: "A", text: "Up", figure: { type: "hologram" } },
              { id: "B", text: "Down" },
            ],
          }),
        ]),
      ),
    );
    expect(res.status).toBe(200);
    const { questions } = await readBack((await res.json()).test_id);
    const q = questions[0]![0]!;
    expect(q.question_text).toMatch(/^<p>\[FIGURE 1: [^\]<]+\]<\/p><p>Which is true\?<\/p>$/);
    expect(q.question_text).not.toContain("<img");
    const [a, b] = q.options as OptionOut[];
    expect(a!.text).toMatch(/^Up\[FIGURE: [^\]<]*hologram[^\]<]*\]$/);
    expect(a!.image_url).toBeNull();
    expect(b).toEqual({ id: "B", text: "Down", image_url: null });
  });

  test("a marker naming a figure that is not there stays visible, and empty entries draw nothing", async () => {
    const res = await importDoc(
      payload(
        mathModule([
          question({ question_number: 1, question_text: "See [[FIGURE 2]] below.", figures: [line] }),
          question({ question_number: 2, question_text: "Compare [[FIGURE 1]] with [[FIGURE 2]].", figures: [null, {}] }),
          question({
            question_number: 3,
            figures: null,
            options: [
              { id: "A", text: "one", figure: null },
              { id: "B", text: "two", figure: {} },
            ],
          }),
        ]),
      ),
    );
    expect(res.status).toBe(200);
    const { questions } = await readBack((await res.json()).test_id);
    const [q1, q2, q3] = questions[0]!;
    // Figure 1 is named by nothing, so it is appended; figure 2 does not exist, so its marker stays.
    expect(q1!.question_text).toMatch(new RegExp(`^<p>See \\[\\[FIGURE 2\\]\\] below\\.</p>${FIGURE_P}$`));
    expect(q2!.question_text).toBe("<p>Compare [[FIGURE 1]] with [[FIGURE 2]].</p>");
    expect(q3!.options).toEqual([
      { id: "A", text: "one", image_url: null },
      { id: "B", text: "two", image_url: null },
    ]);
  });

  test("a figures field that is not a list is a 422 against it", async () => {
    const res = await importDoc(payload(mathModule([question({ figures: "a line through the origin" })])));
    expect(res.status).toBe(422);
    const body = await res.json();
    expect(body.detail[0].loc).toEqual(["body", "modules", 0, "questions", 0, "figures"]);
  });
});

describe("GET /import/schema", () => {
  test("anonymous is 401 and a student is 403", async () => {
    expect((await get("/import/schema")).status).toBe(401);
    expect((await get("/import/schema", { headers: asStudent() })).status).toBe(403);
  });

  test("an admin gets the prompt, the schema and the eight worked examples", async () => {
    const res = await get("/import/schema", { headers: asAdmin() });
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(Object.keys(body)).toEqual([
      "prompt",
      "schema",
      "example_rw_question",
      "example_math_grid_in",
      "example_math_multiple_choice",
      "example_rw_question_with_underline",
      "example_rw_question_with_table",
      "example_rw_question_with_graph",
      "example_math_question_with_figure",
      "example_math_question_with_figure_choices",
    ]);
    expect(body.prompt).toStartWith("You are converting a SAT exam PDF into a structured JSON. ");
    expect(body.prompt).toContain("Math questions must use one of: Linear equations in one variable | ");
    expect(body.prompt).toEndWith("Reading & Writing questions must use one of: Central Ideas and Details | Inferences | Command of Evidence | Words in Context | Text Structure and Purpose | Cross-Text Connections | Rhetorical Synthesis | Transitions | Boundaries | Form, Structure, and Sense.");
    // The literal two characters, not a newline: the model is being told what to type.
    expect(body.prompt).toContain("separate paragraphs with a blank line (\\n\\n).");
    // What html.ts reads: an escaped dollar is money, and a table is data placed by a marker.
    expect(body.prompt).toContain('written as \\\\$ (e.g. "a ticket costs \\\\$4.50")');
    expect(body.prompt).toContain("write [[TABLE 1]], [[TABLE 2]], ... in the passage or question_text");
    // A figure is data too, drawn by the importer; image_note is left for what cannot be drawn.
    expect(body.prompt).toContain("A graph or chart is not a table — it is a figure (see FIGURES below).");
    expect(body.prompt).toContain(
      "\n\nFIGURES\nEvery graph, chart, plot, diagram and 3-D figure is written as JSON and drawn by the platform.",
    );
    expect(body.prompt).toContain("the marker [[FIGURE 1]] (then [[FIGURE 2]], ... in list order) goes on its own line");
    expect(body.prompt).toContain("- image_note is only for a picture that cannot be written as a figure");
    expect(body.prompt).not.toContain("set image_note to a brief description");
    expect(body.schema.modules[0].questions[0].skill_tags).toHaveLength(3);
    expect(Object.keys(body.schema.modules[0].questions[0].tables[0])).toEqual(["title", "headers", "rows"]);
    expect(body.schema.modules[0].questions[0].figures[0].type).toBe("graph");
    expect(Object.keys(body.schema.modules[0].questions[0].options[0])).toEqual(["id", "text", "figure"]);
    expect(body.example_math_grid_in.correct_answer).toEqual(["5"]);
    expect(body.example_math_multiple_choice.question_text).toBe(
      "Which expression is equivalent to $\\frac{x^2 - 9}{x - 3}$ for $x \\neq 3$?",
    );
  });

  test("the document the schema describes is one the importer accepts", async () => {
    const res = await get("/import/schema", { headers: asAdmin() });
    const body = await res.json();
    const example = body.example_rw_question;

    const imported = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [{ ...example, passage_title: `Sleep ${SUFFIX}` }],
          },
        ],
      }),
    );
    expect(imported.status).toBe(200);
    expect((await imported.json()).questions_created).toBe(1);
  });

  test("the table example imports with its table inside the passage, where the marker was", async () => {
    const res = await get("/import/schema", { headers: asAdmin() });
    const example = (await res.json()).example_rw_question_with_table;

    const imported = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [{ ...example, passage_title: `Bees ${SUFFIX}` }],
          },
        ],
      }),
    );
    expect(imported.status).toBe(200);
    const { questions } = await readBack((await imported.json()).test_id);
    const q = questions[0]![0]!;
    const passage = await db.query.passages.findFirst({ where: eq(schema.passages.id, q.passage_id!) });
    expect(passage!.content).toStartWith("<p>A researcher studying urban gardens");
    expect(passage!.content).toContain(
      "</p><p><strong>Bee Visits per Hour by Plant Species</strong></p><table><thead><tr><th>Plant species</th>",
    );
    expect(passage!.content).toContain("<tr><td>Salvia</td><td>purple</td><td>11</td></tr>");
    expect(passage!.content).toEndWith("</table><p>The researcher concluded that flower color alone does not explain how often bees visit a plant.</p>");
    expect(passage!.content).not.toContain("[[TABLE");
    expect(q.question_text).not.toContain("<table>");
  });

  test("the graph example imports with its chart drawn inside the passage, where the marker was", async () => {
    const res = await get("/import/schema", { headers: asAdmin() });
    const example = (await res.json()).example_rw_question_with_graph;

    const imported = await importDoc(
      payload({
        modules: [
          {
            section: "reading_writing",
            module: "module_1",
            time_limit_minutes: 32,
            questions: [{ ...example, passage_title: `Grapes ${SUFFIX}` }],
          },
        ],
      }),
    );
    expect(imported.status).toBe(200);
    const { questions } = await readBack((await imported.json()).test_id);
    const q = questions[0]![0]!;
    const passage = await db.query.passages.findFirst({ where: eq(schema.passages.id, q.passage_id!) });
    expect(passage!.content).toMatch(
      new RegExp(
        `^<p>Grapevines climb by wrapping tendrils around supports\\. [^<]+</p>${FIGURE_P}` +
          "<p>The botanist concluded that the species differ in where most of their tendrils grow: ______</p>$",
      ),
    );
    expect(passage!.content).toContain('alt="Tendril Position in Four Grape Species. Bar graph of Number of tendrils by Species');
    expect(decodeFigureSpec(imgSrcs(passage!.content)[0]!)).toEqual(example.figures[0]);
    expect(q.question_text).toBe("<p>Which choice most effectively uses data from the graph to complete the statement?</p>");
    expect(q.correct_answer).toEqual(["C"]);
  });

  test("the geometry example's figure is drawn above its question, and the answer is a grid-in", async () => {
    const res = await get("/import/schema", { headers: asAdmin() });
    const example = (await res.json()).example_math_question_with_figure;

    const imported = await importDoc(
      payload({
        modules: [{ section: "math", module: "module_1", time_limit_minutes: 35, questions: [example] }],
      }),
    );
    expect(imported.status).toBe(200);
    const { questions } = await readBack((await imported.json()).test_id);
    const q = questions[0]![0]!;
    expect(q.question_type).toBe("STUDENT_PRODUCED_RESPONSE");
    expect(q.question_text).toMatch(
      new RegExp(`^${FIGURE_P}${literal("<p>In the figure, line $r$ is parallel to line $s$. What is the value of $x$?</p>")}$`),
    );
    expect(q.question_text).toContain("Note: Figure not drawn to scale.");
    expect(decodeFigureSpec(imgSrcs(q.question_text)[0]!)).toEqual(example.figures[0]);
    expect(q.correct_answer).toEqual(["128"]);
  });

  test("the figure-choices example stores each choice's graph as that choice's image", async () => {
    const res = await get("/import/schema", { headers: asAdmin() });
    const example = (await res.json()).example_math_question_with_figure_choices;

    const imported = await importDoc(
      payload({
        modules: [{ section: "math", module: "module_1", time_limit_minutes: 35, questions: [example] }],
      }),
    );
    expect(imported.status).toBe(200);
    const { questions } = await readBack((await imported.json()).test_id);
    const options = questions[0]![0]!.options as OptionOut[];
    expect(options.map((o) => o.id)).toEqual(["A", "B", "C", "D"]);
    for (const [i, o] of options.entries()) {
      expect(o.text).toBe("");
      expect(o.image_url).toStartWith("data:image/svg+xml;base64,");
      expect(decodeFigureSpec(o.image_url!)).toEqual(example.options[i].figure);
    }
    expect(options[1]!.image_alt).toBe("Graph in the xy-plane, x from −5 to 5 and y from −5 to 5: line y = 2x - 1.");
  });
});

describe("the importer's rows are reachable from the Test Builder", () => {
  test("GET /tests/admin/:id reads back what was written", async () => {
    const created = await importDoc(payload());
    const { test_id } = await created.json();

    const res = await get(`/tests/admin/${test_id}`, { headers: asAdmin() });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.title).toBe(TITLE);
    expect(body.is_published).toBe(false);
    expect(body.modules).toHaveLength(1);
    expect(body.modules[0].questions).toHaveLength(1);
    expect(body.modules[0].questions[0].question_text).toBe("<p>What is the value of x?</p>");
  });

  test("a duplicate question number inside one module is the unique constraint's plain-text 500", async () => {
    const res = await importDoc(
      payload({
        modules: [
          {
            section: "math",
            module: "module_1",
            time_limit_minutes: 35,
            questions: [question({ question_number: 1 }), question({ question_number: 1 })],
          },
        ],
      }),
    );
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("Internal Server Error");
    const left = await db.select().from(schema.tests).where(eq(schema.tests.title, TITLE));
    expect(left).toEqual([]);
  });
});
