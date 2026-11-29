/**
 * `GET /import/tests/:id/json` — any test back out as the document `POST /import/json` takes.
 *
 * The claim it makes is a round trip: import a document, export the test, import the export, and
 * the second test is stored exactly as the first — text, money, math, tables, drawn figures,
 * photos and shared passages included. The rest is what an export does with HTML the Test
 * Builder wrote rather than the importer, what `?photos=0` leaves out, and the photo addresses
 * the import now takes and refuses.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { authHeaders, cleanup, get, post, testAdmin, testStudent, tokenFor } from "./helpers";

const SUFFIX = "[bun-test]";
const TITLE = `Exported SAT ${SUFFIX}`;

let adminToken: string;
let studentToken: string;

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

const importDoc = (body: unknown) => post("/import/json", { json: body, headers: asAdmin() });
const exportTest = (id: number, query = "") => get(`/import/tests/${id}/json${query}`, { headers: asAdmin() });

async function imported(body: unknown): Promise<number> {
  const res = await importDoc(body);
  expect(res.status).toBe(200);
  return (await res.json()).test_id;
}

async function readBack(testId: number) {
  const modules = await db
    .select()
    .from(schema.test_modules)
    .where(eq(schema.test_modules.test_id, testId))
    .orderBy(schema.test_modules.order_index);
  const questions = await Promise.all(
    modules.map((m) =>
      db.select().from(schema.questions).where(eq(schema.questions.module_id, m.id)).orderBy(schema.questions.question_number),
    ),
  );
  return { modules, questions };
}

const PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const line = {
  type: "graph",
  x: { min: -5, max: 5, step: 1, label: "x" },
  y: { min: -5, max: 5, step: 1, label: "y" },
  lines: ["y = 2x - 1"],
};
const bars = { type: "bar_chart", categories: ["Mon", "Tue"], values: [3, 5], y: { min: 0, max: 6, step: 2 } };

const PASSAGE = `The museum's ticket costs \\$12 for adults. ${SUFFIX}\n\nIt opened in <u>1998</u>.`;

/** One of everything the import writes. */
function richDoc(title = TITLE) {
  return {
    title,
    test_type: "section_test",
    description: "A test with everything in it",
    modules: [
      {
        section: "reading_writing",
        module: "module_1",
        time_limit_minutes: 32,
        questions: [
          {
            question_number: 1,
            passage: PASSAGE,
            passage_title: `Museum ${SUFFIX}`,
            question_text: "Which choice best states the <em>main idea</em>?",
            options: [
              { id: "A", text: "It is cheap." },
              { id: "B", text: "x < 5 & y > 2" },
              { id: "C", text: "H<sub>2</sub>O and x<sup>2</sup>" },
              { id: "D", text: "<strong>None</strong>" },
            ],
            correct_answer: "A",
            domain: "information_and_ideas",
            difficulty: "hard",
            explanation: "Because it says so.\nSecond line.",
            skill_tags: ["main-idea"],
          },
          {
            question_number: 2,
            passage: PASSAGE,
            passage_title: `Museum ${SUFFIX}`,
            question_text: "Use the table.\n\n[[TABLE 1]]\n\nWhich day sold more?",
            options: [
              { id: "A", text: "Mon" },
              { id: "B", text: "Tue" },
            ],
            correct_answer: "B",
            tables: [{ title: "Sales", headers: ["Day", "Units"], rows: [["Mon", 3], ["Tue", "5"]] }],
          },
        ],
      },
      {
        section: "math",
        module: "module_1",
        time_limit_minutes: 35,
        questions: [
          {
            question_number: 1,
            question_text: "The graph is shown.\n[[FIGURE 1]]\nWhat is $f(0)$ if $x^2 < 4$?",
            figures: [line],
            options: [
              { id: "A", text: "", figure: line },
              { id: "B", text: "$-1$" },
              { id: "C", text: "\\$3" },
            ],
            correct_answer: ["A"],
            domain: "algebra",
          },
          {
            question_number: 2,
            question_type: "student_produced_response",
            question_text: "Solve $\\frac{1}{2}x = 1$ for $x$.",
            correct_answer: ["2", "2.0"],
            explanation: "Count the bars.\n\n[[FIGURE 1]]",
            figures: [bars],
          },
          {
            question_number: 3,
            question_text: "Look at the photo.\n\n[[IMAGE 1]]\n\nWhat is it?",
            images: [{ url: PNG, alt: "a red dot", width: "120px" }],
            question_image_url: "https://example.com/q.png",
            question_image_alt: "A diagram",
            options: [
              { id: "A", text: "", image_url: "/static/uploads/a.png", image_alt: "choice A photo" },
              { id: "B", text: "Bee" },
            ],
            correct_answer: "A",
          },
        ],
      },
      {
        section: "math",
        module: "module_2",
        difficulty: "harder",
        time_limit_minutes: 35,
        questions: [{ question_number: 1, question_text: "Is it hard?", options: [{ id: "A", text: "Yes" }, { id: "B", text: "No" }], correct_answer: "A" }],
      },
    ],
  };
}

/** What the clients see of a stored question — everything but its row ids and counters. */
function stored(q: typeof schema.questions.$inferSelect) {
  return {
    question_number: q.question_number,
    question_type: q.question_type,
    question_text: q.question_text,
    question_image_url: q.question_image_url,
    question_image_alt: q.question_image_alt,
    options: q.options,
    correct_answer: q.correct_answer,
    explanation: q.explanation,
    difficulty: q.difficulty,
    domain: q.domain,
    skill_tags: q.skill_tags,
    has_passage: q.passage_id !== null,
  };
}

async function passageOf(q: typeof schema.questions.$inferSelect) {
  if (q.passage_id === null) return null;
  const p = await db.query.passages.findFirst({ where: eq(schema.passages.id, q.passage_id) });
  return p?.content ?? null;
}

describe("GET /import/tests/:id/json — access", () => {
  test("anonymous is 401, a student is 403", async () => {
    const id = await imported(richDoc());
    expect((await get(`/import/tests/${id}/json`)).status).toBe(401);
    expect((await get(`/import/tests/${id}/json`, { headers: authHeaders(studentToken) })).status).toBe(403);
  });

  test("an unknown test is 404, a test id that is not a number is 422", async () => {
    const res = await exportTest(2_000_000_000);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Test not found" });
    expect((await get("/import/tests/abc/json", { headers: asAdmin() })).status).toBe(422);
  });
});

describe("GET /import/tests/:id/json — round trip", () => {
  test("the export imports as a test stored exactly like the original", async () => {
    const first = await imported(richDoc());
    const res = await exportTest(first);
    expect(res.status).toBe(200);
    const doc = await res.json();
    expect(doc.title).toBe(TITLE);
    expect(doc.test_type).toBe("section_test");

    const second = await imported({ ...doc, title: `Copy ${SUFFIX}` });
    const a = await readBack(first);
    const b = await readBack(second);

    const moduleShape = (m: typeof schema.test_modules.$inferSelect) => [m.section, m.module, m.difficulty, m.time_limit_minutes, m.order_index];
    expect(b.modules.map(moduleShape)).toEqual(a.modules.map(moduleShape));
    expect(b.questions.map((qs) => qs.map(stored))).toEqual(a.questions.map((qs) => qs.map(stored)));
    for (const [mi, qs] of a.questions.entries()) {
      for (const [qi, q] of qs.entries()) {
        expect(await passageOf(b.questions[mi]![qi]!)).toBe(await passageOf(q));
      }
    }
    // The two RW questions still share one passage row.
    const [rw1, rw2] = b.questions[0]!;
    expect(rw1!.passage_id).not.toBeNull();
    expect(rw2!.passage_id).toBe(rw1!.passage_id);
  });

  test("an export reads like a document a model wrote", async () => {
    const doc = await (await exportTest(await imported(richDoc()))).json();
    const [rw, math1, math2] = doc.modules;
    expect(rw.section).toBe("reading_writing");
    expect(math2).toMatchObject({ section: "math", module: "module_2", difficulty: "harder", time_limit_minutes: 35 });

    const [q1, q2] = rw.questions;
    expect(q1.passage).toBe(PASSAGE);
    expect(q2.passage).toBe(PASSAGE);
    expect(q1.passage_title).toBe(`Museum ${SUFFIX}`);
    expect(q1.question_text).toBe("Which choice best states the <em>main idea</em>?");
    expect(q1.options.map((o: { text: string }) => o.text)).toEqual([
      "It is cheap.",
      "x < 5 & y > 2",
      "H<sub>2</sub>O and x<sup>2</sup>",
      "<strong>None</strong>",
    ]);
    expect(q1).toMatchObject({
      correct_answer: ["A"],
      domain: "information_and_ideas",
      difficulty: "hard",
      explanation: "Because it says so.\nSecond line.",
      skill_tags: ["main-idea"],
      tables: [],
      figures: [],
    });
    expect(q2.question_text).toBe("Use the table.\n\n[[TABLE 1]]\n\nWhich day sold more?");
    expect(q2.tables).toEqual([{ title: "Sales", headers: ["Day", "Units"], rows: [["Mon", "3"], ["Tue", "5"]] }]);

    const [m1, m2, m3] = math1.questions;
    expect(m1.question_text).toBe("The graph is shown.\n\n[[FIGURE 1]]\n\nWhat is $f(0)$ if $x^2 < 4$?");
    expect(m1.figures).toEqual([line]);
    expect(m1.options[0]).toEqual({ id: "A", text: "", figure: line });
    expect(m1.options[2]).toEqual({ id: "C", text: "\\$3" });
    expect(m2).toMatchObject({ question_type: "student_produced_response", options: null, correct_answer: ["2", "2.0"] });
    expect(m2.question_text).toBe("Solve $\\frac{1}{2}x = 1$ for $x$.");
    expect(m2.explanation).toBe("Count the bars.\n\n[[FIGURE 1]]");
    expect(m2.figures).toEqual([bars]);

    expect(m3.question_text).toBe("Look at the photo.\n\n[[IMAGE 1]]\n\nWhat is it?");
    expect(m3.images).toEqual([{ url: PNG, alt: "a red dot", width: "120px" }]);
    expect(m3.question_image_url).toBe("https://example.com/q.png");
    expect(m3.question_image_alt).toBe("A diagram");
    expect(m3.options[0]).toEqual({ id: "A", text: "", image_url: "/static/uploads/a.png", image_alt: "choice A photo" });
    // A question with no photos carries no photo keys at all.
    expect("images" in m1).toBe(false);
    expect("question_image_url" in m1).toBe(false);
  });

  test("photos=0 leaves every photo out as a note, and keeps the figures as specs", async () => {
    const id = await imported(richDoc());
    const doc = await (await exportTest(id, "?photos=0")).json();
    expect(JSON.stringify(doc)).not.toContain("data:image");
    expect(JSON.stringify(doc)).not.toContain("example.com");
    const [m1, , m3] = doc.modules[1].questions;
    expect(m1.figures).toEqual([line]);
    expect(m1.options[0].figure).toEqual(line);
    expect(m3.question_text).toBe("Look at the photo.\n\n[IMAGE: a red dot]\n\nWhat is it?");
    expect("images" in m3).toBe(false);
    expect("question_image_url" in m3).toBe(false);
    expect(m3.image_note).toBe("A diagram");
    expect(m3.options[0]).toEqual({ id: "A", text: "", image_note: "choice A photo" });
    // And it still imports.
    expect((await importDoc({ ...doc, title: `No photos ${SUFFIX}` })).status).toBe(200);
  });

  test("a figure in the question's image column travels as a figure, photos or not", async () => {
    const id = await imported(richDoc());
    const { questions } = await readBack(id);
    const figureUrl = (questions[1]![0]!.options as { image_url: string | null }[])[0]!.image_url!;
    const target = questions[1]![1]!;
    await db.update(schema.questions).set({ question_image_url: figureUrl }).where(eq(schema.questions.id, target.id));

    const withPhotos = await (await exportTest(id)).json();
    expect(withPhotos.modules[1].questions[1].question_image_url).toBe(figureUrl);

    const without = await (await exportTest(id, "?photos=0")).json();
    const q = without.modules[1].questions[1];
    expect(q.question_text).toBe("[[FIGURE 2]]\n\nSolve $\\frac{1}{2}x = 1$ for $x$.");
    expect(q.figures).toEqual([bars, line]);
    expect("question_image_url" in q).toBe(false);
  });
});

describe("GET /import/tests/:id/json — HTML the Test Builder wrote", () => {
  test("paragraphs, lists, an editor table and an inline photo come out as import text", async () => {
    const id = await imported(richDoc());
    const { questions } = await readBack(id);
    const target = questions[0]![0]!;
    await db
      .update(schema.questions)
      .set({
        question_text:
          "<p>Read <b>this</b>&nbsp;now &amp; <span style=\"color: red\">then</span>.</p>" +
          "<ul><li><p>one</p></li><li><p>two</p></li></ul>" +
          "<ol><li><p>first</p></li></ol>" +
          "<table><tbody><tr><th><p>A</p></th><th><p>B</p></th></tr><tr><td><p>1</p></td><td><p>2 &lt; 3</p></td></tr></tbody></table>" +
          '<p><img src="https://example.com/p.png?a=1&amp;b=2" alt="pic" class="rounded-lg my-2 max-w-full" style="width: 200px; max-width: 100%; height: auto;"></p>' +
          "<p>Price: <span>&#36;</span>5</p>",
      })
      .where(eq(schema.questions.id, target.id));

    const q = (await (await exportTest(id)).json()).modules[0].questions[0];
    expect(q.question_text).toBe(
      "Read <strong>this</strong> now & then.\n\n- one\n- two\n\n1. first\n\n[[TABLE 1]]\n\n[[IMAGE 1]]\n\nPrice: \\$5",
    );
    expect(q.tables).toEqual([{ title: null, headers: ["A", "B"], rows: [["1", "2 < 3"]] }]);
    expect(q.images).toEqual([{ url: "https://example.com/p.png?a=1&b=2", alt: "pic", width: "200px" }]);

    // It imports, and the photo comes back as the Test Builder sizes one.
    const copy = await imported({ ...(await (await exportTest(id)).json()), title: `Copy ${SUFFIX}` });
    const html = (await readBack(copy)).questions[0]![0]!.question_text;
    expect(html).toContain(
      '<p><img src="https://example.com/p.png?a=1&amp;b=2" alt="pic" width="200px" style="width:200px;max-width:100%;height:auto;"></p>',
    );
    expect(html).toContain("<table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2 &lt; 3</td></tr></tbody></table>");
    expect(html).toContain("<p>Price: <span>&#36;</span>5</p>");
  });

  test("a picture inside a table cell becomes a note, since a cell has no list to put it in", async () => {
    const id = await imported(richDoc());
    const target = (await readBack(id)).questions[0]![0]!;
    await db
      .update(schema.questions)
      .set({ question_text: '<table><tbody><tr><td><img src="https://example.com/c.png" alt="a cat"></td></tr></tbody></table>' })
      .where(eq(schema.questions.id, target.id));
    const q = (await (await exportTest(id)).json()).modules[0].questions[0];
    expect(q.question_text).toBe("[[TABLE 1]]");
    expect(q.tables).toEqual([{ title: null, headers: [], rows: [["[IMAGE: a cat]"]] }]);
  });
});

describe("POST /import/json — photos", () => {
  const mathDoc = (q: Record<string, unknown>) => ({
    title: TITLE,
    modules: [
      {
        section: "math",
        module: "module_1",
        time_limit_minutes: 35,
        questions: [{ question_number: 1, options: [{ id: "A", text: "1" }, { id: "B", text: "2" }], correct_answer: "A", ...q }],
      },
    ],
  });

  test("an address that is not https, a / path or data:image is a visible note, never a src", async () => {
    const id = await imported(
      mathDoc({
        question_text: "Look.\n\n[[IMAGE 1]]",
        images: [{ url: "javascript:alert(1)" }],
        question_image_url: "ftp://example.com/q.png",
        options: [
          { id: "A", text: "1", image_url: "javascript:alert(2)" },
          { id: "B", text: "2" },
        ],
      }),
    );
    const q = (await readBack(id)).questions[0]![0]!;
    const why = "the photo address must start with https://, / or data:image/";
    expect(q.question_text).toBe(`<p>[IMAGE: ${why}]</p><p>Look.</p><p>[IMAGE 1: ${why}]</p>`);
    expect(q.question_image_url).toBeNull();
    expect(q.question_image_alt).toBeNull();
    expect((q.options as { id: string; text: string; image_url: string | null }[])[0]).toEqual({
      id: "A",
      text: `1[IMAGE: ${why}]`,
      image_url: null,
    });
    expect(JSON.stringify(q)).not.toContain("javascript:");
  });

  test("a space or a quote in an address is percent-encoded, so it cannot leave the src", async () => {
    const id = await imported(
      mathDoc({
        question_text: "[[IMAGE 1]]\n\n[[IMAGE 2]]",
        images: [{ url: "/static/a b.png", alt: 'say "hi"' }, { url: 'https://example.com/x.png" onerror="alert(1)' }],
      }),
    );
    const html = (await readBack(id)).questions[0]![0]!.question_text;
    expect(html).toBe(
      '<p><img src="/static/a%20b.png" alt="say &quot;hi&quot;"></p>' +
        '<p><img src="https://example.com/x.png%22%20onerror=%22alert(1)" alt=""></p>',
    );
  });

  test("a photo no marker names is appended after the stem, and a width that is not a size is dropped", async () => {
    const id = await imported(
      mathDoc({ question_text: "Look.", images: [{ url: PNG, alt: "dot", width: "200px;color:red" }] }),
    );
    expect((await readBack(id)).questions[0]![0]!.question_text).toBe(`<p>Look.</p><p><img src="${PNG}" alt="dot"></p>`);
  });
});
