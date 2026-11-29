/**
 * A question's copies, and one edit carried to all of them (modules/questions/copies.ts).
 *
 * A copy is a separate row holding the same question, recognised by content alone: nothing records
 * which row was copied from which. So most of this file is about the two ways that can go wrong -
 * a copy missed (costs the admin one more edit) and a different question matched (silently
 * rewrites it) - and about translating an edit onto a copy whose options were shuffled and
 * relabelled by an import.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like, sql } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  COPY_CHANGED,
  COPY_DELETED,
  COPY_REORDERED,
  COPY_UNMAPPABLE,
  IMAGE_IN_TEXT,
  NO_STEM,
  SHORT_STEM,
  stemKey,
  stemKeySql,
} from "../src/modules/questions/copies";
import {
  authHeaders,
  cleanup,
  cleanupSat,
  createTest,
  get,
  post,
  testAdmin,
  testStudent,
  testTeacher,
  tokenFor,
} from "./helpers";

const MARKER = "[bun-test]";
const { book_unit_pool, book_units, course_topics, courses, homework_pool, passages, questions } = schema;

let adminToken: string;
let studentToken: string;
let teacherToken: string;
let studentId: number;

beforeEach(async () => {
  await cleanup();
  await cleanupSat();
  adminToken = await tokenFor(await testAdmin());
  const student = await testStudent();
  studentId = student.id;
  studentToken = await tokenFor(student);
  teacherToken = await tokenFor(await testTeacher());
});

afterAll(async () => {
  await cleanup();
  await cleanupSat();
  await db.delete(courses).where(like(courses.title, `%${MARKER}`));
  await db.delete(questions).where(like(questions.question_text, `%${MARKER}%`));
});

const admin = () => ({ headers: authHeaders(adminToken) });
const nowIso = () => new Date().toISOString();
const tag = () => crypto.randomUUID().slice(0, 8);

type Opt = { id: string; text: string; image_url: string | null };
const opts = (...texts: string[]): Opt[] =>
  texts.map((text, i) => ({ id: String.fromCharCode(65 + i), text, image_url: null }));
/** The same options under new labels, in a new order: what the course and OCR imports store. */
const relabel = (list: Opt[], order: number[]): Opt[] =>
  order.map((from, i) => ({ ...list[from]!, id: String.fromCharCode(65 + i) }));

/** A test with one Math module 1, the home of every question below. */
async function makeModule(title: string) {
  const test = await createTest({ title: `${title} ${MARKER}` });
  const now = nowIso();
  const [module] = await db
    .insert(schema.test_modules)
    .values({
      test_id: test.id,
      section: "MATH",
      module: "MODULE_1",
      difficulty: "STANDARD",
      time_limit_minutes: 35,
      order_index: 0,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return { test, module: module! };
}

interface QOptions {
  text: string;
  options?: Opt[] | null;
  answer?: string[];
  type?: "MULTIPLE_CHOICE" | "MULTIPLE_CHOICE_MATH" | "STUDENT_PRODUCED_RESPONSE";
  passage_id?: number | null;
  image?: string | null;
  explanation?: string | null;
}

async function addQ(moduleId: number, n: number, o: QOptions) {
  const now = nowIso();
  const [row] = await db
    .insert(questions)
    .values({
      module_id: moduleId,
      question_number: n,
      question_text: o.text,
      question_type: o.type ?? "MULTIPLE_CHOICE",
      question_image_url: o.image ?? null,
      options: o.options === undefined ? opts("12", "15", "18", "21") : o.options,
      correct_answer: o.answer ?? ["B"],
      explanation: o.explanation ?? "The old explanation.",
      passage_id: o.passage_id ?? null,
      difficulty: "HARD",
      times_answered: 0,
      times_correct: 0,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return row!;
}

async function addPassage(content: string) {
  const now = nowIso();
  const [row] = await db
    .insert(passages)
    .values({ title: `Passage ${MARKER}`, content, created_at: now, updated_at: now })
    .returning();
  return row!;
}

const rowOf = async (id: number) => (await db.select().from(questions).where(eq(questions.id, id)))[0];

async function copiesOf(id: number) {
  const res = await get(`/questions/${id}/copies`, admin());
  return { status: res.status, body: await res.json() };
}

async function applyEdit(id: number, json: Record<string, unknown>) {
  const res = await post(`/questions/${id}/apply-edit`, { ...admin(), json });
  return { status: res.status, body: await res.json() };
}

/** Three places holding one question: the original, a verbatim copy and a <p>-wrapped copy. */
async function threeCopies() {
  const stem = `If 3x + 5 = 41, what is the value of x? ${tag()} ${MARKER}`;
  const a = await makeModule("Mock A");
  const b = await makeModule("Mock B");
  const c = await makeModule("Mock C");
  const primary = await addQ(a.module.id, 1, { text: stem });
  const verbatim = await addQ(b.module.id, 4, { text: stem });
  const wrapped = await addQ(c.module.id, 9, { text: `<p>${stem.replace("3x", "3x&nbsp;")}</p>` });
  return { stem, primary, verbatim, wrapped, tests: [a.test, b.test, c.test] };
}

describe("the match key", () => {
  test("JavaScript and Postgres compute the same key", async () => {
    const corpus = [
      "Plain text",
      "<p>If <em>x</em> &gt; 3</p>",
      "a&nbsp;b&#160;c",
      "&amp;lt; stays text",
      "tab\there\nnewline\r\n",
      "NBSP here, em space, zero​width, ideographic　space",
      "UPPER Case ÄÖÜ",
      "x ≤ 3 and y ≥ 4",
      "&quot;quoted&quot; &#39;single&#39; &#x27;hex&#x27;",
      "x < 25 and x > 2",
      '<p class="a">Hi</p>',
      "<br/>",
      '<IMG SRC="x">',
      "x<b and b>0",
      "",
    ];
    for (const s of corpus) {
      const rows = (await db.execute(sql`select ${stemKeySql(sql`${s}::text`)} as k`)) as unknown as {
        k: string;
      }[];
      expect(rows[0]!.k).toBe(stemKey(s));
    }
  });

  test("markup, entities, whitespace and case do not count; symbols do", () => {
    expect(stemKey("<p>If&nbsp;X  is <b>odd</b></p>")).toBe(stemKey("if x is odd"));
    expect(stemKey("x ≤ 3")).not.toBe(stemKey("x ≥ 3"));
    expect(stemKey("&amp;lt;")).toBe("&lt;");
    expect(stemKey(null)).toBe("");
  });

  test("an inequality is text, not a tag; a real tag with attributes is still dropped", () => {
    expect(stemKey("x < 25 and x > 2")).toBe("x<25andx>2");
    expect(stemKey("x < 25 and x > 2")).not.toBe(stemKey("x < 29 and x > 2"));
    expect(stemKey("x<b and b>0")).toBe("x<bandb>0");
    expect(stemKey('<p class="a">Hi</p><br/>')).toBe("hi");
    expect(stemKey('<IMG SRC="x">')).toBe("");
  });
});

describe("GET /questions/:id/copies", () => {
  test("finds a verbatim copy, a <p>-wrapped copy and a shuffled, relabelled copy", async () => {
    const { stem, primary, verbatim, wrapped } = await threeCopies();
    const d = await makeModule("Course import");
    const shuffled = await addQ(d.module.id, 2, {
      text: stem,
      options: relabel(opts("12", "15", "18", "21"), [3, 1, 0, 2]),
      answer: ["B"],
    });

    const { status, body } = await copiesOf(primary.id);
    expect(status).toBe(200);
    expect(body.fingerprintable).toBe(true);
    expect(body.reason).toBeNull();
    expect(body.primary.id).toBe(primary.id);
    expect(body.primary.test_title).toBe(`Mock A ${MARKER}`);
    expect(body.primary.section).toBe("math");
    expect(body.primary.module).toBe("module_1");
    expect(body.copies.map((c: { id: number }) => c.id)).toEqual([verbatim.id, wrapped.id, shuffled.id]);
    // The shuffled copy's key is B too - but B is "15" in both, so it is the same answer.
    const byId = new Map(body.copies.map((c: { id: number }) => [c.id, c]));
    expect((byId.get(shuffled.id) as { same_answer: boolean }).same_answer).toBe(true);
    expect((byId.get(verbatim.id) as { correct_answer_text: string }).correct_answer_text).toBe("15");
  });

  test("a stale key on a copy is shown as a different answer", async () => {
    const { primary, verbatim } = await threeCopies();
    await db.update(questions).set({ correct_answer: ["C"] }).where(eq(questions.id, verbatim.id));

    const { body } = await copiesOf(primary.id);
    const copy = body.copies.find((c: { id: number }) => c.id === verbatim.id);
    expect(copy.same_answer).toBe(false);
    expect(copy.correct_answer_text).toBe("18");
    expect(body.primary.correct_answer_text).toBe("15");
  });

  test("a different option, passage or stem image is a different question", async () => {
    const generic = `Which choice completes the text with the most logical and precise word?`;
    const p1 = await addPassage(`The committee's findings were ${tag()} surprising.`);
    const p2 = await addPassage(`The committee's findings were ${tag()} predictable.`);
    const m = await makeModule("Near misses");
    const rw = ["tentative", "definitive", "arbitrary", "redundant"];
    const primary = await addQ(m.module.id, 1, { text: generic, options: opts(...rw), passage_id: p1.id });
    await addQ(m.module.id, 2, { text: generic, options: opts(...rw), passage_id: p2.id });
    await addQ(m.module.id, 3, {
      text: generic,
      options: opts("tentative", "definitive", "arbitrary", "cautious"),
      passage_id: p1.id,
    });
    const samePassage = await addQ(m.module.id, 4, { text: generic, options: opts(...rw), passage_id: p1.id });

    const stem = `A circle has radius 4. What is its area? ${tag()} ${MARKER}`;
    const withImage = await addQ(m.module.id, 5, { text: stem, image: "https://example.com/a.png" });
    await addQ(m.module.id, 6, { text: stem, image: "https://example.com/b.png" });
    await addQ(m.module.id, 7, { text: stem });
    const sameImage = await addQ(m.module.id, 8, { text: stem, image: "https://example.com/a.png" });
    // A grid-in with the same stem is a different question type, not a copy.
    await addQ(m.module.id, 9, { text: stem, image: "https://example.com/a.png", type: "STUDENT_PRODUCED_RESPONSE", options: null, answer: ["16"] });

    expect((await copiesOf(primary.id)).body.copies.map((c: { id: number }) => c.id)).toEqual([samePassage.id]);
    expect((await copiesOf(withImage.id)).body.copies.map((c: { id: number }) => c.id)).toEqual([sameImage.id]);
  });

  test("an image-only question and a short stem with no passage are not fingerprinted", async () => {
    const m = await makeModule("Unfingerprintable");
    const imageOnly = await addQ(m.module.id, 1, { text: "<p><br></p>", image: "https://example.com/q.png" });
    await addQ(m.module.id, 2, { text: "<p><br></p>", image: "https://example.com/q.png" });
    const short = await addQ(m.module.id, 3, { text: `Solve x ${MARKER}` });
    await addQ(m.module.id, 4, { text: `Solve x ${MARKER}` });

    const a = await copiesOf(imageOnly.id);
    expect(a.body).toMatchObject({ fingerprintable: false, reason: NO_STEM, copies: [] });
    const b = await copiesOf(short.id);
    expect(b.body).toMatchObject({ fingerprintable: false, reason: SHORT_STEM, copies: [] });
  });

  test("a figure inside the stem or the passage makes a question unfingerprintable", async () => {
    const m = await makeModule("Figures");
    // The key drops the <img> tag, so two different figures under one stem would key alike.
    const stem = `<p>The figure shows a triangle. What is the value of x? ${tag()} ${MARKER}</p><img src="data:image/png;base64,AAAA">`;
    const inStem = await addQ(m.module.id, 1, { text: stem });
    await addQ(m.module.id, 2, { text: stem });

    const chart = await addPassage(`<p>Rainfall by month ${tag()}.</p><img src="https://example.com/chart.png">`);
    const generic = `Which choice best describes the data in the graph? ${MARKER}`;
    const inPassage = await addQ(m.module.id, 3, { text: generic, passage_id: chart.id });
    await addQ(m.module.id, 4, { text: generic, passage_id: chart.id });

    for (const id of [inStem.id, inPassage.id]) {
      const { status, body } = await copiesOf(id);
      expect(status).toBe(200);
      expect(body).toMatchObject({ fingerprintable: false, reason: IMAGE_IN_TEXT, copies: [] });
    }
  });

  test("a passage that differs only by a figure is not the same passage", async () => {
    const text = `<p>The survey of ${tag()} coastal towns found that most residents opposed the plan.</p>`;
    const plain = await addPassage(text);
    const figured = await addPassage(`${text}<img src="https://example.com/map.png">`);
    const m = await makeModule("Figured passage");
    const generic = `Which choice best states the main idea of the text? ${MARKER}`;
    const primary = await addQ(m.module.id, 1, { text: generic, passage_id: plain.id });
    await addQ(m.module.id, 2, { text: generic, passage_id: figured.id });

    const { body } = await copiesOf(primary.id);
    expect(body.fingerprintable).toBe(true);
    expect(body.copies).toEqual([]);
  });

  test("two grid-ins that differ only inside an inequality are different questions", async () => {
    const t = tag();
    const spr = { type: "STUDENT_PRODUCED_RESPONSE" as const, options: null };
    const m = await makeModule("Inequalities");
    const a = await addQ(m.module.id, 1, {
      ...spr,
      text: `What is the greatest integer x for which 4x - 3 < 25 and x > 2? ${t} ${MARKER}`,
      answer: ["6"],
    });
    await addQ(m.module.id, 2, {
      ...spr,
      text: `What is the greatest integer x for which 4x - 3 < 29 and x > 2? ${t} ${MARKER}`,
      answer: ["7"],
    });
    const same = await addQ(m.module.id, 3, {
      ...spr,
      text: `<p>What is the greatest integer x for which 4x - 3 &lt; 25 and x &gt; 2? ${t} ${MARKER}</p>`,
      answer: ["6"],
    });

    const { body } = await copiesOf(a.id);
    expect(body.copies.map((c: { id: number }) => c.id)).toEqual([same.id]);
  });

  test("usage counts homework pools, book units, answers and running attempts", async () => {
    const { primary, verbatim, tests } = await threeCopies();
    const now = nowIso();
    const [course] = await db.insert(courses).values({ title: `Usage ${MARKER}` }).returning();
    const topics = await db
      .insert(course_topics)
      .values([
        { course_id: course!.id, title: "Topic 1" },
        { course_id: course!.id, title: "Topic 2", order_index: 1 },
      ])
      .returning();
    const [unit] = await db.insert(book_units).values({ topic_id: topics[0]!.id, title: "Unit" }).returning();
    await db.insert(homework_pool).values(topics.map((t) => ({ topic_id: t.id, question_id: verbatim.id })));
    await db.insert(book_unit_pool).values({ unit_id: unit!.id, question_id: verbatim.id });
    await db.update(questions).set({ times_answered: 7 }).where(eq(questions.id, verbatim.id));
    await db.insert(schema.test_attempts).values({
      user_id: studentId,
      test_id: tests[1]!.id,
      status: "IN_PROGRESS",
      started_at: now,
      current_question_number: 1,
    });

    const { body } = await copiesOf(primary.id);
    expect(body.primary.usage).toEqual({ homework_pools: 0, book_units: 0, answered: 0, in_progress: 0 });
    const copy = body.copies.find((c: { id: number }) => c.id === verbatim.id);
    expect(copy.usage).toEqual({ homework_pools: 2, book_units: 1, answered: 7, in_progress: 1 });
  });

  test("404 for an unknown question", async () => {
    expect((await copiesOf(2_000_000_000)).status).toBe(404);
  });
});

describe("POST /questions/:id/apply-edit", () => {
  test("a new answer and explanation reach every copy, and nothing else about them changes", async () => {
    const { primary, verbatim, wrapped } = await threeCopies();
    const { status, body } = await applyEdit(primary.id, {
      changes: { correct_answer: ["A"], explanation: "3x = 36, so x = 12." },
      copy_ids: [verbatim.id, wrapped.id],
    });
    expect(status).toBe(200);
    expect(body.question.correct_answer).toEqual(["A"]);
    expect(body.applied.map((p: { id: number }) => p.id).sort()).toEqual([verbatim.id, wrapped.id].sort());
    expect(body.skipped).toEqual([]);
    expect(body.applied.every((p: { same_answer: boolean }) => p.same_answer)).toBe(true);

    for (const id of [primary.id, verbatim.id, wrapped.id]) {
      const row = await rowOf(id);
      expect(row!.correct_answer).toEqual(["A"]);
      expect(row!.explanation).toBe("3x = 36, so x = 12.");
    }
    // The copies keep their own place and their own stem markup.
    expect((await rowOf(verbatim.id))!.question_number).toBe(4);
    expect((await rowOf(wrapped.id))!.question_text).toBe(wrapped.question_text);
  });

  test("a copy not ticked is left alone", async () => {
    const { primary, verbatim, wrapped } = await threeCopies();
    const { body } = await applyEdit(primary.id, { changes: { correct_answer: ["D"] }, copy_ids: [verbatim.id] });
    expect(body.applied.map((p: { id: number }) => p.id)).toEqual([verbatim.id]);
    expect((await rowOf(wrapped.id))!.correct_answer).toEqual(["B"]);
  });

  test("on a shuffled copy the answer follows the option text, and edited text lands on the right ids", async () => {
    const { stem, primary } = await threeCopies();
    const d = await makeModule("Course import");
    // Copy order: 21, 15, 12, 18 -> A=21, B=15, C=12, D=18.
    const shuffled = await addQ(d.module.id, 2, {
      text: stem,
      options: relabel(opts("12", "15", "18", "21"), [3, 1, 0, 2]),
      answer: ["B"],
    });

    const { status, body } = await applyEdit(primary.id, {
      changes: {
        correct_answer: ["A"],
        options: [
          { id: "A", text: "12.0", image_url: null },
          { id: "B", text: "15", image_url: null },
          { id: "C", text: "18", image_url: null },
          { id: "D", text: "21", image_url: null },
        ],
      },
      copy_ids: [shuffled.id],
    });
    expect(status).toBe(200);
    expect(body.skipped).toEqual([]);

    const row = await rowOf(shuffled.id);
    // "12" was the copy's C: it is still C, now reading "12.0", and the key names it.
    expect(row!.correct_answer).toEqual(["C"]);
    expect((row!.options as Opt[]).map((o) => [o.id, o.text])).toEqual([
      ["A", "21"],
      ["B", "15"],
      ["C", "12.0"],
      ["D", "18"],
    ]);
    expect(body.applied[0].same_answer).toBe(true);
    expect(body.applied[0].correct_answer_text).toBe("12.0");
  });

  test("adding an option reaches a verbatim copy but skips a shuffled one", async () => {
    const { stem, primary, verbatim } = await threeCopies();
    const d = await makeModule("Course import");
    const shuffled = await addQ(d.module.id, 2, {
      text: stem,
      options: relabel(opts("12", "15", "18", "21"), [1, 0, 2, 3]),
      answer: ["A"],
    });

    const five = [...opts("12", "15", "18", "21"), { id: "E", text: "24", image_url: null }];
    const { status, body } = await applyEdit(primary.id, {
      changes: { options: five, correct_answer: ["E"] },
      copy_ids: [verbatim.id, shuffled.id],
    });
    expect(status).toBe(200);
    expect(body.applied.map((p: { id: number }) => p.id)).toEqual([verbatim.id]);
    expect(body.skipped).toEqual([{ id: shuffled.id, test_title: `Course import ${MARKER}`, reason: COPY_REORDERED }]);

    expect((await rowOf(verbatim.id))!.options).toEqual(five.map((o) => ({ ...o, image_alt: null })));
    expect((await rowOf(verbatim.id))!.correct_answer).toEqual(["E"]);
    expect((await rowOf(shuffled.id))!.options).toEqual(shuffled.options);
    expect((await rowOf(shuffled.id))!.correct_answer).toEqual(["A"]);
  });

  test("options that differ only in case are matched by position, never guessed between", async () => {
    const stem = `Which expression is equivalent to the one shown? ${tag()} ${MARKER}`;
    const list = opts("x", "X", "2x", "3x");
    const a = await makeModule("Case A");
    const b = await makeModule("Case B");
    const c = await makeModule("Case C");
    const primary = await addQ(a.module.id, 1, { text: stem, options: list, answer: ["B"] });
    const sameOrder = await addQ(b.module.id, 1, { text: stem, options: list, answer: ["B"] });
    // "x" and "X" key alike, so once they swap places nothing says which is which.
    const swapped = await addQ(c.module.id, 1, { text: stem, options: relabel(list, [1, 0, 2, 3]), answer: ["A"] });

    const found = await copiesOf(primary.id);
    expect(found.body.copies.map((x: { id: number }) => x.id)).toEqual([sameOrder.id, swapped.id]);

    const { status, body } = await applyEdit(primary.id, {
      changes: { correct_answer: ["A"] },
      copy_ids: [sameOrder.id, swapped.id],
    });
    expect(status).toBe(200);
    expect(body.applied.map((p: { id: number }) => p.id)).toEqual([sameOrder.id]);
    expect(body.skipped).toEqual([{ id: swapped.id, test_title: `Case C ${MARKER}`, reason: COPY_UNMAPPABLE }]);
    expect((await rowOf(sameOrder.id))!.correct_answer).toEqual(["A"]);
    expect((await rowOf(swapped.id))!.correct_answer).toEqual(["A"]);
    expect((await rowOf(swapped.id))!.options).toEqual(swapped.options);
  });

  test("a copy changed or deleted after the admin looked is skipped, not overwritten", async () => {
    const { primary, verbatim, wrapped } = await threeCopies();
    expect((await copiesOf(primary.id)).body.copies).toHaveLength(2);

    await db
      .update(questions)
      .set({ options: opts("12", "15", "18", "22") })
      .where(eq(questions.id, verbatim.id));
    await db.delete(questions).where(eq(questions.id, wrapped.id));

    const { status, body } = await applyEdit(primary.id, {
      changes: { correct_answer: ["A"] },
      copy_ids: [verbatim.id, wrapped.id],
    });
    expect(status).toBe(200);
    expect(body.applied).toEqual([]);
    expect(body.skipped).toEqual(
      [
        { id: verbatim.id, test_title: `Mock B ${MARKER}`, reason: COPY_CHANGED },
        { id: wrapped.id, test_title: null, reason: COPY_DELETED },
      ].sort((a, b) => a.id - b.id),
    );
    expect((await rowOf(verbatim.id))!.correct_answer).toEqual(["B"]);
    expect((await rowOf(primary.id))!.correct_answer).toEqual(["A"]);
  });

  test("an id that is not a copy at all is skipped", async () => {
    const { primary } = await threeCopies();
    const m = await makeModule("Unrelated");
    const other = await addQ(m.module.id, 1, { text: `Something else entirely ${tag()} ${MARKER}` });
    const { body } = await applyEdit(primary.id, { changes: { correct_answer: ["A"] }, copy_ids: [other.id] });
    expect(body.skipped).toEqual([{ id: other.id, test_title: `Unrelated ${MARKER}`, reason: COPY_CHANGED }]);
    expect((await rowOf(other.id))!.correct_answer).toEqual(["B"]);
  });

  test("an unfingerprintable question edits itself only", async () => {
    const m = await makeModule("Unfingerprintable");
    const a = await addQ(m.module.id, 1, { text: `Solve x ${MARKER}` });
    const b = await addQ(m.module.id, 2, { text: `Solve x ${MARKER}` });
    const { body } = await applyEdit(a.id, { changes: { correct_answer: ["D"] }, copy_ids: [b.id] });
    expect(body.skipped).toEqual([{ id: b.id, test_title: `Unfingerprintable ${MARKER}`, reason: SHORT_STEM }]);
    expect((await rowOf(a.id))!.correct_answer).toEqual(["D"]);
    expect((await rowOf(b.id))!.correct_answer).toEqual(["B"]);
  });

  test("question_number is the question's own and never reaches a copy", async () => {
    const { primary, verbatim } = await threeCopies();
    const { status } = await applyEdit(primary.id, {
      changes: { question_number: 20, difficulty: "easy" },
      copy_ids: [verbatim.id],
    });
    expect(status).toBe(200);
    expect((await rowOf(primary.id))!.question_number).toBe(20);
    expect((await rowOf(verbatim.id))!.question_number).toBe(4);
    expect((await rowOf(verbatim.id))!.difficulty).toBe("EASY");
  });

  test("the passage is rewritten in place, for the question and its copies, with no new rows", async () => {
    const text = `Researchers tracked ${tag()} migrating birds across three seasons.`;
    const shared = await addPassage(text);
    const own = await addPassage(`<p>${text}</p>`);
    const generic = "Which choice best states the main idea of the text?";
    const m = await makeModule("Passages");
    const primary = await addQ(m.module.id, 1, { text: generic, passage_id: shared.id });
    const sharing = await addQ(m.module.id, 2, { text: generic, passage_id: shared.id });
    const separate = await addQ(m.module.id, 3, { text: generic, passage_id: own.id });

    const before = await db.select({ id: passages.id }).from(passages).where(like(passages.title, `%${MARKER}`));
    const { status, body } = await applyEdit(primary.id, {
      changes: { passage_id: 999_999 },
      passage: { title: `Passage ${MARKER}`, content: "<p>Researchers tracked migrating birds.</p>" },
      copy_ids: [sharing.id, separate.id],
    });
    expect(status).toBe(200);
    expect(body.applied).toHaveLength(2);
    expect(body.question.passage_id).toBe(shared.id);

    const after = await db.select().from(passages).where(like(passages.title, `%${MARKER}`));
    expect(after).toHaveLength(before.length);
    for (const id of [shared.id, own.id]) {
      expect(after.find((p) => p.id === id)!.content).toBe("<p>Researchers tracked migrating birds.</p>");
    }
    expect((await rowOf(sharing.id))!.passage_id).toBe(shared.id);
    expect((await rowOf(separate.id))!.passage_id).toBe(own.id);
  });

  test("an empty passage is refused", async () => {
    const { primary } = await threeCopies();
    const { status, body } = await applyEdit(primary.id, { changes: {}, passage: { content: "<p><br></p>" } });
    expect(status).toBe(400);
    expect(body.detail).toBe("Passage content cannot be empty");
  });

  test("an invalid edit changes nothing anywhere", async () => {
    const { primary, verbatim } = await threeCopies();
    const { status, body } = await applyEdit(primary.id, {
      changes: { correct_answer: ["Z"], explanation: "new" },
      copy_ids: [verbatim.id],
    });
    expect(status).toBe(400);
    expect(body.detail).toContain("Z");
    for (const id of [primary.id, verbatim.id]) {
      expect((await rowOf(id))!.correct_answer).toEqual(["B"]);
      expect((await rowOf(id))!.explanation).toBe("The old explanation.");
    }
  });

  test("a copy the edit would leave invalid rolls back the question too, and says which copy", async () => {
    const { primary, verbatim } = await threeCopies();
    // A copy whose key already names no option: touching its type makes the key check run.
    await db.update(questions).set({ correct_answer: ["E"] }).where(eq(questions.id, verbatim.id));
    const { status, body } = await applyEdit(primary.id, {
      changes: { question_type: "multiple_choice_math", explanation: "new" },
      copy_ids: [verbatim.id],
    });
    expect(status).toBe(400);
    expect(body.detail).toStartWith(`Copy #${verbatim.id}: `);
    const row = await rowOf(primary.id);
    expect(row!.question_type).toBe("MULTIPLE_CHOICE");
    expect(row!.explanation).toBe("The old explanation.");
  });

  test("a number already taken in the module is a 409", async () => {
    const { primary } = await threeCopies();
    await addQ(primary.module_id, 2, { text: `Another question entirely ${tag()} ${MARKER}` });
    const { status, body } = await applyEdit(primary.id, { changes: { question_number: 2 } });
    expect(status).toBe(409);
    expect(body.detail).toBe("Question 2 already exists in this module");
  });

  test("the copy's mock reads the new version, in the builder and for a pupil", async () => {
    const { primary, verbatim, tests } = await threeCopies();
    const { status } = await applyEdit(primary.id, {
      changes: { explanation: "Read live.", options: opts("12", "fifteen", "18", "21") },
      copy_ids: [verbatim.id],
    });
    expect(status).toBe(200);

    const builder = await (await get(`/tests/admin/${tests[1]!.id}`, admin())).json();
    const inBuilder = builder.modules[0].questions.find((x: { id: number }) => x.id === verbatim.id);
    expect(inBuilder.explanation).toBe("Read live.");

    const exam = await (await get(`/tests/${tests[1]!.id}`, { headers: authHeaders(studentToken) })).json();
    const inExam = exam.modules[0].questions.find((x: { id: number }) => x.id === verbatim.id);
    expect(inExam.options.map((o: Opt) => o.text)).toEqual(["12", "fifteen", "18", "21"]);
  });

  test("404 for an unknown question; 422 for too many copies", async () => {
    expect((await applyEdit(2_000_000_000, { changes: {} })).status).toBe(404);
    const ids = Array.from({ length: 201 }, (_, i) => i + 1);
    expect((await applyEdit(1, { changes: {}, copy_ids: ids })).status).toBe(422);
  });
});

describe("who may use them", () => {
  test("a student and a teacher get 403 on both routes", async () => {
    const { primary } = await threeCopies();
    for (const token of [studentToken, teacherToken]) {
      const headers = authHeaders(token);
      expect((await get(`/questions/${primary.id}/copies`, { headers })).status).toBe(403);
      const res = await post(`/questions/${primary.id}/apply-edit`, {
        headers,
        json: { changes: { correct_answer: ["A"] } },
      });
      expect(res.status).toBe(403);
    }
    expect((await rowOf(primary.id))!.correct_answer).toEqual(["B"]);
  });

  test("no token is a 401", async () => {
    const { primary } = await threeCopies();
    expect((await get(`/questions/${primary.id}/copies`)).status).toBe(401);
  });
});
