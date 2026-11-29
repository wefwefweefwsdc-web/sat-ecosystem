/**
 * Course unit tests: a short exam after every few lessons, sat in the real exam UI.
 *
 * A unit test is an ordinary `tests` row with `unit_course_id` (its course) and
 * `unit_after_lesson_id` (the lesson it follows) set, so the Test Builder, the JSON import and
 * the exam page all work on it unchanged. What is different:
 *
 *   - It is never in the test catalogue (GET /tests) or the mock folders; a pupil reaches it
 *     from the course page only, and only once the lesson it follows is open to them — the
 *     same topic gate and lesson rule as the course itself (./access.ts).
 *   - The attempt runs as `single_module`, whatever the client asked for, so the result page
 *     shows a percentage and the attempt never counts as an SAT score: every aggregate that
 *     reads scores (best score, predictions, leaderboards, investor numbers) already keeps to
 *     full-length attempts.
 *
 * `courses.unit_test_every` (default 5) is only a suggestion: the admin panel offers a slot
 * every N published lessons, and a unit test can sit after any lesson.
 */
import { Hono } from "hono";
import { and, asc, count, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import {
  UnitTestCreate,
  UnitTestImport,
  UnitTestPromptQuery,
  UnitTestUpdate,
  type AdminUnitTest,
  type AdminUnitTestsResponse,
  type ImportJsonResult,
  type StudentUnitTest,
  type UnitTestLesson,
  type UnitTestPrompt,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { apiSectionToDb, dbSectionToApi } from "../../lib/enums";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { opensEveryLesson } from "../../lib/offlineTeacher";
import { pathInts, pathInt, validate } from "../../lib/validation";
import { adminUser, type AuthEnv } from "../../middleware/auth";
import { sortModules } from "../attempts/service";
import { importSchemaDoc } from "../importJson/schemaDoc";
import { importTestFromJson } from "../importJson/service";
import { courseWalk, openLessonIds, type CourseWalk } from "./access";
import { LESSON_ORDER, TOPIC_ORDER } from "./topicOrder";

const { course_topics, courses, module_results, questions, test_attempts, test_modules, tests, topic_lessons } =
  schema;

type DbTest = typeof tests.$inferSelect;
type DbCourse = typeof courses.$inferSelect;
type DbModule = typeof test_modules.$inferSelect;

interface Viewer {
  id: number;
  role: Parameters<typeof opensEveryLesson>[0];
}

const nowIso = () => new Date().toISOString();

// ─── Shared reads ───────────────────────────────────────────────────────────────

interface TestShape {
  section: "reading_writing" | "math" | null;
  module_count: number;
  question_count: number;
  time_limit_minutes: number | null;
  first_module_id: number | null;
}

/** Section, size and timing of each test, read off its modules. */
async function shapesOf(testRows: DbTest[]): Promise<Map<number, TestShape>> {
  const out = new Map<number, TestShape>();
  if (!testRows.length) return out;
  const ids = testRows.map((t) => t.id);
  const mods = await db.select().from(test_modules).where(inArray(test_modules.test_id, ids));
  const qCounts = await db
    .select({ module_id: questions.module_id, n: count() })
    .from(questions)
    .innerJoin(test_modules, eq(questions.module_id, test_modules.id))
    .where(inArray(test_modules.test_id, ids))
    .groupBy(questions.module_id);
  const perModule = new Map(qCounts.map((r) => [r.module_id, r.n]));

  const byTest = new Map<number, DbModule[]>();
  for (const m of mods) byTest.set(m.test_id, [...(byTest.get(m.test_id) ?? []), m]);

  for (const t of testRows) {
    const list = sortModules(byTest.get(t.id) ?? []);
    const first = list[0];
    const minutes = list.reduce((sum, m) => sum + (m.time_limit_minutes ?? 0), 0);
    const section = first?.section ?? t.section;
    out.set(t.id, {
      section: section ? dbSectionToApi[section as keyof typeof dbSectionToApi] : null,
      module_count: list.length,
      question_count: list.reduce((sum, m) => sum + (perModule.get(m.id) ?? 0), 0),
      time_limit_minutes: list.length ? minutes || null : t.time_limit_minutes,
      first_module_id: first?.id ?? null,
    });
  }
  return out;
}

// ─── The random pool ────────────────────────────────────────────────────────────
//
// `tests.unit_pick_count` makes a unit test a pool: the admin imports 50 questions and each
// sitting gets 30 of them, drawn when the attempt starts and kept in its _config (see
// ../attempts/routes.ts) so a refresh resumes the same paper. NULL serves every question.

/** Digital SAT pace, minutes per question: Math is 35 minutes for 22, Reading & Writing 32 for 27. */
const SAT_PACE = { math: 35 / 22, reading_writing: 32 / 27 } as const;

/** Minutes for `n` questions of a section at SAT pace, between 1 and 180. */
export function paceMinutes(section: "reading_writing" | "math" | null, n: number): number {
  return Math.min(180, Math.max(1, Math.round(n * SAT_PACE[section ?? "math"])));
}

/** Questions one sitting gets: the draw's size when the test serves part of its pool. */
function servedCount(t: DbTest, pool: number): number {
  return t.unit_pick_count ? Math.min(t.unit_pick_count, pool) : pool;
}

/**
 * `n` questions of the pool at random, in the pool's own order. The draw keeps the pool's
 * mix of difficulty — each level gets its share of `n` (largest remainder), then its questions
 * are drawn at random — so one pupil's paper is not all easy and the next one's all hard.
 */
export function drawFromPool<T extends { id: number; difficulty: string | null }>(
  pool: T[],
  n: number,
  rand: () => number = Math.random,
): T[] {
  if (n >= pool.length) return pool;
  if (n <= 0) return [];
  const groups = new Map<string, T[]>();
  for (const q of pool) groups.set(q.difficulty ?? "", [...(groups.get(q.difficulty ?? "") ?? []), q]);

  const shares = [...groups.values()].map((group) => {
    const exact = (n * group.length) / pool.length;
    return { group, take: Math.floor(exact), rest: exact - Math.floor(exact), tie: rand() };
  });
  // exact < group.length because n < pool.length, so the +1 never takes more than a group has.
  let left = n - shares.reduce((sum, s) => sum + s.take, 0);
  for (const s of [...shares].sort((a, b) => b.rest - a.rest || a.tie - b.tie)) {
    if (left <= 0) break;
    s.take += 1;
    left -= 1;
  }

  const chosen = new Set<number>();
  for (const { group, take } of shares) {
    const deck = [...group];
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      [deck[i], deck[j]] = [deck[j]!, deck[i]!];
    }
    for (const q of deck.slice(0, take)) chosen.add(q.id);
  }
  return pool.filter((q) => chosen.has(q.id));
}

/**
 * POST /attempts calls this when a unit test sitting starts: the ids of the questions it gets,
 * or null when it gets every one (no pick count, or a pool no bigger than it).
 */
export async function drawUnitQuestions(test: DbTest, moduleId: number): Promise<number[] | null> {
  if (!test.unit_pick_count) return null;
  const pool = await db
    .select({ id: questions.id, difficulty: questions.difficulty })
    .from(questions)
    .where(eq(questions.module_id, moduleId))
    .orderBy(questions.question_number, questions.id);
  if (pool.length <= test.unit_pick_count) return null;
  return drawFromPool(pool, test.unit_pick_count).map((q) => q.id);
}

/**
 * Sets the clock of a unit test's sitting: the minutes given, or SAT pace for the questions a
 * sitting gets. Both the module (what the exam counts down) and the test row (what lists show).
 */
async function setClock(t: DbTest, minutes: number | undefined): Promise<void> {
  const shape = (await shapesOf([t])).get(t.id);
  if (!shape?.first_module_id) return;
  const served = servedCount(t, shape.question_count);
  if (minutes === undefined && served === 0) return;
  const m = minutes ?? paceMinutes(shape.section, served);
  const now = nowIso();
  await db.update(test_modules).set({ time_limit_minutes: m, updated_at: now }).where(eq(test_modules.id, shape.first_module_id));
  await db.update(tests).set({ time_limit_minutes: m, updated_at: now }).where(eq(tests.id, t.id));
}

/** The course's lessons in the default walk; `number` counts published lessons from 1. */
async function courseLessons(courseId: number): Promise<UnitTestLesson[]> {
  const rows = await db
    .select({
      id: topic_lessons.id,
      title: topic_lessons.title,
      topic_id: topic_lessons.topic_id,
      topic_title: course_topics.title,
      is_published: topic_lessons.is_published,
    })
    .from(topic_lessons)
    .innerJoin(course_topics, eq(course_topics.id, topic_lessons.topic_id))
    .where(eq(course_topics.course_id, courseId))
    .orderBy(...TOPIC_ORDER, ...LESSON_ORDER);
  let n = 0;
  return rows.map((r) => ({ ...r, number: r.is_published ? ++n : null }));
}

async function courseOr404(courseId: number): Promise<DbCourse> {
  const course = await db.query.courses.findFirst({ where: eq(courses.id, courseId) });
  if (!course) throw notFound("Course not found");
  return course;
}

async function unitTestOr404(courseId: number, testId: number): Promise<DbTest> {
  const test = await db.query.tests.findFirst({
    where: and(eq(tests.id, testId), eq(tests.unit_course_id, courseId)),
  });
  if (!test) throw notFound("Unit test not found");
  return test;
}

async function lessonInCourse(courseId: number, lessonId: number) {
  const [lesson] = await db
    .select({ id: topic_lessons.id, title: topic_lessons.title })
    .from(topic_lessons)
    .innerJoin(course_topics, eq(course_topics.id, topic_lessons.topic_id))
    .where(and(eq(topic_lessons.id, lessonId), eq(course_topics.course_id, courseId)))
    .limit(1);
  if (!lesson) throw badRequest("That lesson is not in this course");
  return lesson;
}

// ─── The gate ───────────────────────────────────────────────────────────────────

interface LessonRef {
  id: number;
  title: string;
  topic_id: number;
  topic_title: string;
  is_published: boolean;
}

/** Why this pupil cannot sit the test yet, or null when they can. */
function lockReason(
  test: DbTest,
  lesson: LessonRef | undefined,
  walk: CourseWalk,
  open: Set<number>,
): string | null {
  if (walk.ungated) return null;
  if (!lesson || !lesson.is_published || !walk.gates.has(lesson.topic_id)) {
    return "This unit test is not open yet";
  }
  const gate = walk.gates.get(lesson.topic_id)!;
  if (gate.isPaywallLocked) return "Unit tests need full access to the course";
  if (!gate.isAccessible) return `Opens with the topic "${lesson.topic_title}"`;
  if (!open.has(lesson.id)) return `Opens with the lesson "${lesson.title}"`;
  void test;
  return null;
}

async function lessonRefs(ids: number[]): Promise<Map<number, LessonRef>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({
      id: topic_lessons.id,
      title: topic_lessons.title,
      topic_id: topic_lessons.topic_id,
      topic_title: course_topics.title,
      is_published: topic_lessons.is_published,
    })
    .from(topic_lessons)
    .innerJoin(course_topics, eq(course_topics.id, topic_lessons.topic_id))
    .where(inArray(topic_lessons.id, ids));
  return new Map(rows.map((r) => [r.id, r]));
}

/**
 * POST /attempts calls this for any test with `unit_course_id`: a pupil sits a unit test only
 * once the lesson it follows is open to them. Answers the config the attempt must run with —
 * one module, standard timing — so the score stays out of every SAT aggregate.
 */
export async function unitTestAttemptConfig(
  user: Viewer,
  test: DbTest,
): Promise<{ time_multiplier: number; scope: string; selected_module_id: number }> {
  const courseId = test.unit_course_id!;
  if (!opensEveryLesson(user.role)) {
    const walk = await courseWalk(user, courseId);
    const lessonId = test.unit_after_lesson_id;
    const lesson = lessonId !== null ? (await lessonRefs([lessonId])).get(lessonId) : undefined;
    const open = await openLessonIds(user, courseId, walk);
    const reason = lockReason(test, lesson, walk, open);
    if (reason) throw forbidden(reason);
  }
  const shape = (await shapesOf([test])).get(test.id);
  if (!shape?.first_module_id || shape.question_count === 0) throw badRequest("This unit test has no questions yet");
  return { time_multiplier: 1, scope: "single_module", selected_module_id: shape.first_module_id };
}

// ─── The pupil's list, for GET /courses/:id ─────────────────────────────────────

export async function studentUnitTests(user: Viewer, course: DbCourse, walk: CourseWalk): Promise<StudentUnitTest[]> {
  const rows = await db
    .select()
    .from(tests)
    .where(
      and(eq(tests.unit_course_id, course.id), eq(tests.is_published, true), isNotNull(tests.unit_after_lesson_id)),
    );
  if (!rows.length) return [];

  const lessons = await lessonRefs(rows.map((t) => t.unit_after_lesson_id!));
  // A test placed after a draft lesson, or one in a topic this pupil's walk does not have, is
  // not on their page at all.
  const placed = rows.filter((t) => {
    const l = lessons.get(t.unit_after_lesson_id!);
    return l && l.is_published && walk.gates.has(l.topic_id);
  });
  if (!placed.length) return [];

  const open = await openLessonIds(user, course.id, walk);
  const shapes = await shapesOf(placed);
  const ids = placed.map((t) => t.id);

  const attempts = await db
    .select({
      id: test_attempts.id,
      test_id: test_attempts.test_id,
      status: test_attempts.status,
      started_at: test_attempts.started_at,
      correct: sql<number>`coalesce(sum(${module_results.correct_count}), 0)::int`,
      total: sql<number>`coalesce(sum(${module_results.total_count}), 0)::int`,
    })
    .from(test_attempts)
    .leftJoin(module_results, eq(module_results.attempt_id, test_attempts.id))
    .where(and(eq(test_attempts.user_id, user.id), inArray(test_attempts.test_id, ids)))
    .groupBy(test_attempts.id)
    .orderBy(desc(test_attempts.started_at));

  // The walk order: lessons are numbered along it so the list reads top to bottom.
  const lessonOrder = new Map<number, number>();
  const ordered = await db
    .select({ id: topic_lessons.id, topic_id: topic_lessons.topic_id })
    .from(topic_lessons)
    .where(and(inArray(topic_lessons.topic_id, walk.topics.map((t) => t.id)), eq(topic_lessons.is_published, true)))
    .orderBy(...LESSON_ORDER);
  const topicRank = new Map(walk.topics.map((t, i) => [t.id, i]));
  ordered
    .sort((a, b) => topicRank.get(a.topic_id)! - topicRank.get(b.topic_id)!)
    .forEach((l, i) => lessonOrder.set(l.id, i));

  return placed
    .map((t): StudentUnitTest => {
      const lesson = lessons.get(t.unit_after_lesson_id!)!;
      const shape = shapes.get(t.id)!;
      const mine = attempts.filter((a) => a.test_id === t.id);
      const done = mine.filter((a) => a.status === "COMPLETED" && a.total > 0);
      let best: StudentUnitTest["best"] = null;
      for (const a of done) {
        const pct = Math.round((a.correct / a.total) * 100);
        if (!best || pct > best.pct) best = { attempt_id: a.id, correct: a.correct, total: a.total, pct };
      }
      const reason = lockReason(t, lesson, walk, open);
      return {
        id: t.id,
        title: t.title,
        section: shape.section,
        question_count: servedCount(t, shape.question_count),
        time_limit_minutes: shape.time_limit_minutes,
        after_lesson_id: lesson.id,
        after_lesson_title: lesson.title,
        topic_id: lesson.topic_id,
        is_accessible: reason === null,
        locked_reason: reason,
        in_progress_attempt_id: mine.find((a) => a.status === "IN_PROGRESS")?.id ?? null,
        best,
        attempts: done.length,
      };
    })
    .sort(
      (a, b) => (lessonOrder.get(a.after_lesson_id) ?? 0) - (lessonOrder.get(b.after_lesson_id) ?? 0) || a.id - b.id,
    );
}

// ─── Admin ──────────────────────────────────────────────────────────────────────

async function toAdmin(rows: DbTest[]): Promise<AdminUnitTest[]> {
  const shapes = await shapesOf(rows);
  const ids = rows.map((t) => t.id);
  const done = ids.length
    ? await db
        .select({ test_id: test_attempts.test_id, n: count() })
        .from(test_attempts)
        .where(and(inArray(test_attempts.test_id, ids), eq(test_attempts.status, "COMPLETED")))
        .groupBy(test_attempts.test_id)
    : [];
  const doneBy = new Map(done.map((r) => [r.test_id, r.n]));
  return rows.map((t) => {
    const s = shapes.get(t.id)!;
    return {
      id: t.id,
      title: t.title,
      is_published: t.is_published,
      after_lesson_id: t.unit_after_lesson_id,
      section: s.section,
      module_count: s.module_count,
      question_count: s.question_count,
      pick_count: t.unit_pick_count,
      time_limit_minutes: s.time_limit_minutes,
      attempts: doneBy.get(t.id) ?? 0,
      updated_at: t.updated_at,
    };
  });
}

/** "Unit test · lessons 6–10": from just after the unit test before it to the lesson it follows. */
function defaultTitle(lessons: UnitTestLesson[], placedAt: number[], afterLessonId: number): string {
  const range = coveredRange(lessons, placedAt, afterLessonId);
  if (!range) return "Unit test";
  const from = range[0]!.number;
  const to = range[range.length - 1]!.number;
  return from === to ? `Unit test · lesson ${to}` : `Unit test · lessons ${from}–${to}`;
}

/**
 * The published lessons a unit test after `afterLessonId` covers: everything since the
 * nearest unit test placed before it. `placedAt` is where the course's unit tests sit.
 */
function coveredRange(lessons: UnitTestLesson[], placedAt: number[], afterLessonId: number): UnitTestLesson[] | null {
  const published = lessons.filter((l) => l.number !== null);
  const at = published.findIndex((l) => l.id === afterLessonId);
  if (at < 0) return null;
  const before = new Set(placedAt);
  let start = 0;
  for (let i = at - 1; i >= 0; i--) {
    if (before.has(published[i]!.id)) {
      start = i + 1;
      break;
    }
  }
  return published.slice(start, at + 1);
}

/** The AI prompt for a unit test: the lessons it covers, then the import rules and examples. */
function buildPrompt(opts: {
  course: DbCourse;
  covered: UnitTestLesson[];
  descriptions: Map<number, string | null>;
  section: "reading_writing" | "math";
  questions: number;
  minutes: number;
  title: string;
  /** "write": the AI writes new questions. "file": it converts the file it is given, all of it. */
  source: "write" | "file";
}): string {
  const doc = importSchemaDoc() as Record<string, unknown> & { prompt: string; schema: unknown };
  const rulesAt = doc.prompt.indexOf("FORMATTING RULES");
  const fromFile = opts.source === "file";
  let rules = rulesAt >= 0 ? doc.prompt.slice(rulesAt) : doc.prompt;
  // Converting a file keeps both rules: every question of it, and a shared passage copied in.
  if (!fromFile) {
    rules = rules
      .replace("- Do NOT skip questions — include every question in the PDF.\n", "")
      .replace("- For passages shared by multiple questions, copy the full passage text into each question's 'passage' field.\n", "");
  }

  const isMath = opts.section === "math";
  const lessonLines = opts.covered.map((l) => {
    const about = (opts.descriptions.get(l.id) ?? "").replace(/\s+/g, " ").trim().slice(0, 300);
    return `- Lesson ${l.number}: ${l.title} (topic: ${l.topic_title})${about ? ` — ${about}` : ""}`;
  });
  const grid = Math.max(0, Math.round(opts.questions / 4));
  const mix = isMath
    ? `About ${grid} of the ${opts.questions} should be student_produced_response (grid-in); the rest multiple_choice_math with four choices A–D.`
    : `Every question is multiple_choice with four choices A–D, each with its own short passage (25–150 words), as on the Digital SAT.`;

  const examples: [string, string][] = isMath
    ? [
        ["Example Math multiple choice", "example_math_multiple_choice"],
        ["Example Math grid-in", "example_math_grid_in"],
        ["Example Math question with a geometry figure", "example_math_question_with_figure"],
        ["Example Math question whose answer choices are graphs", "example_math_question_with_figure_choices"],
      ]
    : [
        ["Example RW question", "example_rw_question"],
        ["Example RW question with underlined word", "example_rw_question_with_underline"],
        ["Example RW question with a table", "example_rw_question_with_table"],
        ["Example RW question with a graph", "example_rw_question_with_graph"],
      ];

  const moduleLine = `- One module only: "section": "${opts.section}", "module": "module_1", "difficulty": "standard", "time_limit_minutes": ${opts.minutes}.`;
  const topLine = `- Top level: "title": "${opts.title}", "test_type": "module_test".`;
  const lessonsBlock = ["LESSONS THIS TEST COVERS:", ...(lessonLines.length ? lessonLines : ["- (the lessons of this course so far)"])];

  const task = fromFile
    ? [
        `You are converting the attached file of SAT questions (a PDF, a Word file, photos or pasted text) into one JSON ` +
          `document: a unit test for students of the SAT course "${opts.course.title}", sat after the lessons below. ` +
          `The website serves each student a random part of these questions, so the document must hold ALL of them.`,
        "",
        ...lessonsBlock,
        "",
        "WHAT TO DO:",
        "- Include EVERY question in the file, in the file's order. Do not skip, merge, shorten or rewrite any; copy the " +
          "wording, numbers, passages and answer choices exactly. Do not stop early or summarise.",
        "- Answers: take them from the file's answer key. Where the file has none, work the answer out and check it twice.",
        "- Explanations: use the file's own where it has one; otherwise write one that shows how to get the answer in 1–3 sentences.",
        "- Every graph, chart, number line and geometry diagram becomes a figure, and every table becomes a table, by the " +
          "rules below. Never leave one out or replace it with words. Only a real photo or painting goes in image_note.",
        isMath
          ? "- A question with answer choices is multiple_choice_math; one without choices is student_produced_response, " +
            "with every accepted form of the answer in correct_answer (e.g. [\"3/4\", \".75\", \"0.75\"])."
          : "- Every question is multiple_choice with its choices A–D.",
        "- difficulty for each question: the file's own label where it has one, otherwise easy, medium or hard by your judgement.",
        moduleLine,
        topLine,
        "- Number the questions from 1. Output ONLY the JSON document — no commentary, no Markdown fences.",
      ]
    : [
        `You are writing a unit test for students of the SAT course "${opts.course.title}". ` +
          `It checks what they have just learned in the lessons below. Write NEW, original questions at real Digital SAT quality ` +
          `and difficulty — do not copy questions from any book, website or past paper.`,
        "",
        ...lessonsBlock,
        "",
        "WHAT TO WRITE:",
        `- Exactly ${opts.questions} questions, spread evenly over the lessons above, every one answerable with what those lessons teach.`,
        `- ${mix}`,
        "- Difficulty: roughly 30% easy, 40% medium, 30% hard. Wrong choices must be the mistakes a student really makes.",
        "- Every question has exactly one correct answer, and an explanation that shows how to get it in 1–3 sentences.",
        moduleLine,
        topLine,
        "- Number the questions from 1. Output ONLY the JSON document — no commentary, no Markdown fences.",
      ];

  return [
    ...task,
    "",
    rules,
    "",
    "JSON Schema:",
    JSON.stringify(doc.schema, null, 2),
    ...examples.flatMap(([label, key]) =>
      doc[key] === undefined ? [] : ["", `${label}:`, JSON.stringify(doc[key], null, 2)],
    ),
  ].join("\n");
}

export const unitTestRoutes = new Hono<AuthEnv>()

  .get("/admin/:course_id/unit-tests", adminUser, async (c) => {
    const course = await courseOr404(pathInt(c, "course_id"));
    const rows = await db
      .select()
      .from(tests)
      .where(eq(tests.unit_course_id, course.id))
      .orderBy(asc(tests.id));
    const body: AdminUnitTestsResponse = {
      course_id: course.id,
      unit_test_every: course.unit_test_every,
      lessons: await courseLessons(course.id),
      unit_tests: await toAdmin(rows),
    };
    return c.json(body);
  })

  /** An empty unit test with one module, ready for the Test Builder. Starts as a draft. */
  .post("/admin/:course_id/unit-tests", adminUser, validate("json", UnitTestCreate), async (c) => {
    const course = await courseOr404(pathInt(c, "course_id"));
    const data = c.req.valid("json");
    await lessonInCourse(course.id, data.after_lesson_id);

    let title = data.title ?? null;
    if (!title) {
      const lessons = await courseLessons(course.id);
      const placed = await db
        .select({ at: tests.unit_after_lesson_id })
        .from(tests)
        .where(and(eq(tests.unit_course_id, course.id), isNotNull(tests.unit_after_lesson_id)));
      title = defaultTitle(
        lessons,
        placed.map((p) => p.at!),
        data.after_lesson_id,
      );
    }

    const section = apiSectionToDb[data.section];
    const now = nowIso();
    const row = await db.transaction(async (tx) => {
      const [test] = await tx
        .insert(tests)
        .values({
          title,
          description: `Unit test for ${course.title}`,
          test_type: "MODULE_TEST",
          section,
          time_limit_minutes: data.time_limit_minutes,
          is_published: false,
          is_premium: false,
          order_index: 0,
          is_mock: false,
          mock_code: null,
          mock_status: "draft",
          in_mock_course: false,
          is_hero_test: false,
          unit_course_id: course.id,
          unit_after_lesson_id: data.after_lesson_id,
          created_at: now,
          updated_at: now,
        })
        .returning();
      await tx.insert(test_modules).values({
        test_id: test!.id,
        section,
        module: "MODULE_1",
        difficulty: "STANDARD",
        time_limit_minutes: data.time_limit_minutes,
        order_index: 0,
        created_at: now,
        updated_at: now,
      });
      return test!;
    });
    const [out] = await toAdmin([row]);
    return c.json(out, 201);
  })

  /** A JSON document (the same one JSON Import takes) straight into the course, as a draft. */
  .post("/admin/:course_id/unit-tests/import", adminUser, validate("json", UnitTestImport), async (c) => {
    const course = await courseOr404(pathInt(c, "course_id"));
    const { after_lesson_id, document, pick_count, time_limit_minutes } = c.req.valid("json");
    await lessonInCourse(course.id, after_lesson_id);
    if (document.modules.length !== 1) {
      throw badRequest(
        `A unit test is one module — this document has ${document.modules.length}. Keep one "modules" entry.`,
      );
    }
    const result: ImportJsonResult = await importTestFromJson(document, {
      unit_course_id: course.id,
      unit_after_lesson_id: after_lesson_id,
    });
    // A pool: each sitting gets pick_count of the questions, on a clock for that many.
    if (pick_count || time_limit_minutes !== undefined) {
      const [row] = (await db
        .update(tests)
        .set({ unit_pick_count: pick_count ?? null, updated_at: nowIso() })
        .where(eq(tests.id, result.test_id))
        .returning()) as [DbTest];
      await setClock(row, time_limit_minutes);
    }
    return c.json(result, 201);
  })

  .get("/admin/:course_id/unit-tests/prompt", adminUser, validate("query", UnitTestPromptQuery), async (c) => {
    const course = await courseOr404(pathInt(c, "course_id"));
    const q = c.req.valid("query");
    await lessonInCourse(course.id, q.after_lesson_id);
    const lessons = await courseLessons(course.id);
    const placed = await db
      .select({ at: tests.unit_after_lesson_id })
      .from(tests)
      .where(and(eq(tests.unit_course_id, course.id), isNotNull(tests.unit_after_lesson_id)));
    const placedAt = placed.map((p) => p.at!).filter((id) => id !== q.after_lesson_id);
    const covered = coveredRange(lessons, placedAt, q.after_lesson_id) ?? [];
    const descRows = covered.length
      ? await db
          .select({ id: topic_lessons.id, description: topic_lessons.description })
          .from(topic_lessons)
          .where(inArray(topic_lessons.id, covered.map((l) => l.id)))
      : [];
    const body: UnitTestPrompt = {
      prompt: buildPrompt({
        course,
        covered,
        descriptions: new Map(descRows.map((r) => [r.id, r.description])),
        section: q.section,
        questions: q.questions,
        minutes: q.minutes,
        title: defaultTitle(lessons, placedAt, q.after_lesson_id),
        source: q.source,
      }),
    };
    return c.json(body);
  })

  /**
   * Move it after another lesson, rename it, or set how many questions a pupil gets and the
   * clock. Changing the pick count re-times the sitting at SAT pace unless minutes are given.
   * A sitting already under way keeps the paper it drew. Publishing goes through PATCH /tests/:id.
   */
  .patch("/admin/:course_id/unit-tests/:test_id", adminUser, validate("json", UnitTestUpdate), async (c) => {
    const [courseId, testId] = pathInts(c, "course_id", "test_id");
    const test = await unitTestOr404(courseId, testId);
    const data = c.req.valid("json");
    if (data.after_lesson_id !== undefined) await lessonInCourse(courseId, data.after_lesson_id);
    const patch: Partial<DbTest> = {};
    if (data.after_lesson_id !== undefined) patch.unit_after_lesson_id = data.after_lesson_id;
    if (data.title !== undefined) patch.title = data.title;
    if (data.pick_count !== undefined) patch.unit_pick_count = data.pick_count;
    let row = test;
    if (Object.keys(patch).length) {
      [row] = (await db
        .update(tests)
        .set({ ...patch, updated_at: nowIso() })
        .where(eq(tests.id, testId))
        .returning()) as [DbTest];
    }
    if (data.pick_count !== undefined || data.time_limit_minutes !== undefined) {
      await setClock(row, data.time_limit_minutes);
    }
    const [out] = await toAdmin([row]);
    return c.json(out);
  })

  /** Deletes the test, its questions and every pupil's attempts at it. */
  .delete("/admin/:course_id/unit-tests/:test_id", adminUser, async (c) => {
    const [courseId, testId] = pathInts(c, "course_id", "test_id");
    await unitTestOr404(courseId, testId);
    await db.delete(tests).where(eq(tests.id, testId));
    return c.body(null, 204);
  });
