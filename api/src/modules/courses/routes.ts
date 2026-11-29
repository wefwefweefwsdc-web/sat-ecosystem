/**
 * Port of backend/app/api/v1/endpoints/courses.py — courses, topics, video lessons, the
 * homework pool built on top of the question bank, and the admin views over enrollments and
 * student progress.
 *
 * A Course holds ordered CourseTopics; a topic holds ordered TopicLessons (videos) and a
 * HomeworkPool of question ids. A student starts a homework attempt, gets up to twenty
 * questions sampled from that pool, submits answers, and reads the review afterwards.
 *
 * Python behaviours reproduced deliberately rather than "fixed":
 *   - `complete_lesson` ignores `course_id` and `topic_id` completely: it takes the lesson id
 *     and nothing else, so a lesson from a different course still completes, and a lesson id
 *     that does not exist is an unhandled FK violation — a plain-text 500, not a 404.
 *   - `update_lesson` and `delete_lesson` look a lesson up by `(lesson_id, topic_id)` only, so
 *     `course_id` is parsed and then never used; the same goes for the `pool` and `homework`
 *     routes, which key off `topic_id` alone.
 *   - `POST .../pool` checks the question and the existing row but never the topic, so a bad
 *     topic id is again an FK violation → 500.
 *   - `review_homework` checks only `(attempt_id, user_id)` — not the topic — and then echoes
 *     the *path's* `topic_id` back in the body, so an attempt belonging to another topic
 *     reviews fine under any topic in the URL and reports the wrong one.
 *   - `get_course`'s `lesson_count` counts every lesson, draft ones included, while
 *     `get_topic`'s counts only the published ones. The same field, two meanings.
 *   - `get_topic` wraps the completions lookup in a bare `except Exception` (the table may not
 *     exist on a first deploy) and answers with nothing completed if it fails.
 *   - `submit_homework` scores out of `len(data.answers)`: an answer whose question row is
 *     missing is skipped — no HomeworkAnswer is written — but it still counts in the total.
 *   - `HomeworkAttempt.answers` has no `order_by`, so the review's answer order is whatever
 *     Postgres returns; this port pins it to `id` to stay deterministic.
 *   - `FREE_LESSONS_COUNT` is one, and it counts *topics* in `get_course` and `start_homework`
 *     but *lessons* in `get_topic`, despite the name.
 *   - Percentages go through Python's `round(x, 1)`, which breaks a tie toward the even digit
 *     — `pyRound1`, not `Math.round(x * 10) / 10`.
 *   - `POST /admin/shuffle-pool-options` rewrites the stored options of every pooled
 *     MULTIPLE_CHOICE question in the database. It is registered before the `:course_id`
 *     routes here, exactly as reachable as in FastAPI, and is never exercised by the tests or
 *     the parity harness.
 *   - `POST .../import-pdf` is deliberately NOT registered: it renders PDF pages with PyMuPDF
 *     and reads them with Gemini, which stays Python. It returns with the OCR sidecar in
 *     Phase 6; until then the path answers 404 here and 201 there.
 */
import { Hono } from "hono";
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import {
  CourseCreate,
  CourseQuestionsImportRequest,
  CourseUpdate,
  EnrollRequest,
  HomeworkStatsQuery,
  HomeworkSubmitRequest,
  LessonCreate,
  LessonUpdate,
  PoolAddRequest,
  PoolBulkImportRequest,
  TopicCreate,
  TopicOrderCreate,
  TopicOrderUpdate,
  TopicUpdate,
  type CourseDetail,
  type CourseQuestionsImportResponse,
  type CourseSummary,
  type EnrollResult,
  type EnrollmentOut,
  type HomeworkAnswerReview,
  type HomeworkAttemptResult,
  type HomeworkQuestionOut,
  type HomeworkReviewResponse,
  type HomeworkStartResponse,
  type HomeworkSubmitResponse,
  type LessonCompleteResult,
  type LessonResponse,
  type PoolAddResult,
  type PoolBulkImportResponse,
  type PoolItemOut,
  type ShufflePoolResult,
  type StudentProgressResponse,
  type TopicDetail,
  type TopicOrderOut,
  type TopicProgressItem,
  type TopicSummary,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import {
  apiDomainToDb,
  apiQuestionDifficultyToDb,
  apiQuestionTypeToDb,
  dbQuestionTypeToApi,
} from "../../lib/enums";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { opensEveryLesson } from "../../lib/offlineTeacher";
import { isAppClient } from "../../lib/request";
import { pyRound1 } from "../../lib/scoring";
import { iso, pyIsoformat } from "../../lib/serialize";
import { pathInt, pathInts, validate } from "../../lib/validation";
import { isQuestionUnusable } from "../questions/quality";
import { groupStudentIds, homeworkQuestionStats, topicHeader } from "./homeworkStats";
import {
  LESSON_ORDER,
  TOPIC_ORDER,
  applyTopicOrder,
  orderedTopicsFor,
  topicOrderFor,
  topicOrdersForCourse,
} from "./topicOrder";
import { PASS_PCT, openedTopics, teacherWindow } from "./teacherWindow";
import {
  FREE_LESSONS_COUNT,
  countPool,
  countPublishedLessons,
  courseWalk,
  hasPaidPlan,
  isEnrolled,
} from "./access";
import { studentUnitTests } from "./unitTests";
import { activeUser, adminUser, type AuthEnv } from "../../middleware/auth";

const {
  course_enrollments,
  course_topic_order_students,
  course_topic_orders,
  course_topics,
  courses,
  group_course_links,
  group_enrollments,
  homework_answers,
  homework_attempts,
  homework_pool,
  lesson_completions,
  passages,
  questions,
  subscriptions,
  teacher_groups,
  test_modules,
  tests,
  topic_lessons,
  users,
} = schema;

type DbCourse = typeof courses.$inferSelect;
type DbTopic = typeof course_topics.$inferSelect;
type DbLesson = typeof topic_lessons.$inferSelect;
type DbQuestionType = (typeof questions.$inferSelect)["question_type"];
type DbDifficulty = (typeof questions.$inferSelect)["difficulty"];
type DbDomain = (typeof questions.$inferSelect)["domain"];
type Opt = Record<string, unknown>;

/** FastAPI's 204 still carries the JSON content type its route was declared with. */
const NO_CONTENT = { "content-type": "application/json" } as const;

const now = () => new Date().toISOString();

// ─── Small helpers ───────────────────────────────────────────────────────────────────────────

/**
 * `random.sample(pool, k)` — k distinct items, in a random order. The order matters here:
 * `start_homework` stores the sample as it comes out, so two students on the same pool see
 * the same questions in different sequences.
 */
function sample<T>(pool: readonly T[], k: number): T[] {
  const copy = [...pool];
  for (let i = 0; i < k; i++) {
    const j = i + Math.floor(Math.random() * (copy.length - i));
    [copy[i], copy[j]] = [copy[j]!, copy[i]!];
  }
  return copy.slice(0, k);
}

/** `random.shuffle(xs)` — in place, Fisher-Yates. */
function shuffle<T>(xs: T[]): T[] {
  for (let i = xs.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [xs[i], xs[j]] = [xs[j]!, xs[i]!];
  }
  return xs;
}

const PG_TIMESTAMP =
  /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,6}))?(?:([+-])(\d{2}):?(\d{2})?|Z)?$/;

/**
 * Microseconds since the epoch, straight off the text postgres.js hands us. `int(delta
 * .total_seconds())` truncates, so a difference computed through a millisecond `Date` would
 * land on the wrong second whenever the two stamps straddle a boundary by less than a
 * millisecond — which a homework attempt, started and finished in the same minute, does.
 */
function tsMicros(value: string): number {
  const m = PG_TIMESTAMP.exec(value.trim());
  if (!m) return Date.parse(value) * 1000;
  const [, y, mo, d, h, mi, s, frac, sign, offH, offM] = m;
  const micros = frac ? Number(frac.padEnd(6, "0")) : 0;
  let ms = Date.UTC(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s));
  if (sign) {
    const offset = (Number(offH) * 60 + Number(offM ?? 0)) * 60_000;
    ms += sign === "-" ? offset : -offset;
  }
  return ms * 1000 + micros;
}

/** `max(...)` over timestamp text, comparing the instants rather than the strings. */
function latest(values: (string | null | undefined)[]): string | null {
  let best: string | null = null;
  let bestAt = -Infinity;
  for (const v of values) {
    if (!v) continue;
    const at = tsMicros(v);
    if (at > bestAt) {
      bestAt = at;
      best = v;
    }
  }
  return best;
}

/**
 * `_shuffle_options` — randomise option order and relabel the answer key, so an imported
 * batch does not end up with every correct answer at A.
 *
 * Two early exits matter. Fewer than two options (or none at all) returns `options or []`,
 * which is how a grid-in question's missing options become a stored `[]` rather than NULL.
 * And if no entry of `correct_answer` is an option id — a grid-in's numeric answer — both
 * lists come back untouched, order included.
 */
function shuffleOptions(
  options: Opt[] | null | undefined,
  correctAnswer: string[],
): [Opt[], string[]] {
  if (!options || options.length < 2) return [options ?? [], correctAnswer];

  const optionIds = new Set(options.map((opt) => (opt?.id ?? "") as string));
  if (!correctAnswer.some((ca) => optionIds.has(ca))) return [options, correctAnswer];

  const oldCorrect = new Set(correctAnswer);
  const shuffled = shuffle([...options]);

  const labels = ["A", "B", "C", "D", "E"];
  const newOptions: Opt[] = [];
  const newCorrect: string[] = [];
  shuffled.forEach((opt, i) => {
    const oldId = (opt?.id ?? "") as string;
    const newId = i < labels.length ? labels[i]! : String(i);
    if (oldCorrect.has(oldId)) newCorrect.push(newId);
    // `{**opt, "id": new_id}` keeps `id` where it already was in the dict, and JS object
    // spread does the same — the key order of every stored option survives the relabel.
    newOptions.push({ ...opt, id: newId });
  });

  return [newOptions, newCorrect];
}

async function courseOr404(courseId: number): Promise<DbCourse> {
  const course = await db.query.courses.findFirst({ where: eq(courses.id, courseId) });
  if (!course) throw notFound("Course not found");
  return course;
}

async function topicOr404(courseId: number, topicId: number): Promise<DbTopic> {
  const topic = await db.query.course_topics.findFirst({
    where: and(eq(course_topics.id, topicId), eq(course_topics.course_id, courseId)),
  });
  if (!topic) throw notFound("Topic not found");
  return topic;
}

async function lessonOr404(topicId: number, lessonId: number): Promise<DbLesson> {
  const lesson = await db.query.topic_lessons.findFirst({
    where: and(eq(topic_lessons.id, lessonId), eq(topic_lessons.topic_id, topicId)),
  });
  if (!lesson) throw notFound("Lesson not found");
  return lesson;
}

async function countTopics(courseIds: number[]): Promise<Map<number, number>> {
  if (!courseIds.length) return new Map();
  const rows = await db
    .select({ course_id: course_topics.course_id, n: sql<number>`count(*)::int` })
    .from(course_topics)
    .where(inArray(course_topics.course_id, courseIds))
    .groupBy(course_topics.course_id);
  return new Map(rows.map((r) => [r.course_id, r.n]));
}

async function countLessons(topicIds: number[]): Promise<Map<number, number>> {
  if (!topicIds.length) return new Map();
  const rows = await db
    .select({ topic_id: topic_lessons.topic_id, n: sql<number>`count(*)::int` })
    .from(topic_lessons)
    .where(inArray(topic_lessons.topic_id, topicIds))
    .groupBy(topic_lessons.topic_id);
  return new Map(rows.map((r) => [r.topic_id, r.n]));
}

function toCourseSummary(course: DbCourse, topicCount: number): CourseSummary {
  return {
    id: course.id,
    title: course.title,
    description: course.description,
    cover_color: course.cover_color,
    cover_image_url: course.cover_image_url,
    order_index: course.order_index,
    is_published: course.is_published,
    is_mock_course: course.is_mock_course,
    is_book_course: course.is_book_course,
    coming_soon: course.coming_soon,
    window_skips_gate: course.window_skips_gate,
    topic_count: topicCount,
    unit_test_every: course.unit_test_every,
    show_in_app: course.show_in_app,
  };
}

/** The three trailing flags are schema defaults; only the two student reads overwrite them. */
function toTopicSummary(
  topic: DbTopic,
  lessonCount: number,
  poolCount: number,
  isAccessible = true,
  isPaywallLocked = false,
): TopicSummary {
  return {
    id: topic.id,
    course_id: topic.course_id,
    title: topic.title,
    description: topic.description,
    order_index: topic.order_index,
    lesson_count: lessonCount,
    pool_count: poolCount,
    is_accessible: isAccessible,
    is_paywall_locked: isPaywallLocked,
  };
}

function toLessonResponse(
  lesson: DbLesson,
  isLocked = false,
  isCompleted = false,
  isAccessible = true,
): LessonResponse {
  return {
    id: lesson.id,
    topic_id: lesson.topic_id,
    title: lesson.title,
    video_url: lesson.video_url,
    description: lesson.description,
    duration_minutes: lesson.duration_minutes,
    order_index: lesson.order_index,
    is_published: lesson.is_published,
    is_locked: isLocked,
    is_completed: isCompleted,
    is_accessible: isAccessible,
  };
}

// ─── Per-pupil topic order: topicOrder.ts ─────────────────────────────────────────────────────

async function topicOrdersOut(courseId: number, orderId?: number): Promise<TopicOrderOut[]> {
  const orders = await db
    .select()
    .from(course_topic_orders)
    .where(
      orderId === undefined
        ? eq(course_topic_orders.course_id, courseId)
        : and(eq(course_topic_orders.course_id, courseId), eq(course_topic_orders.id, orderId)),
    )
    .orderBy(asc(course_topic_orders.id));
  if (!orders.length) return [];

  const members = await db
    .select({
      order_id: course_topic_order_students.order_id,
      user_id: users.id,
      full_name: users.full_name,
      email: users.email,
    })
    .from(course_topic_order_students)
    .innerJoin(users, eq(users.id, course_topic_order_students.user_id))
    .where(
      inArray(
        course_topic_order_students.order_id,
        orders.map((o) => o.id),
      ),
    )
    .orderBy(asc(users.full_name), asc(users.id));

  return orders.map((o) => ({
    id: o.id,
    course_id: o.course_id,
    name: o.name,
    topic_ids: o.topic_ids,
    students: members
      .filter((m) => m.order_id === o.id)
      .map((m) => ({ user_id: m.user_id, full_name: m.full_name, email: m.email })),
    created_at: iso(o.created_at)!,
    updated_at: iso(o.updated_at)!,
  }));
}

/** Every id must be one of this course's topics, and none may repeat. */
async function checkTopicIds(courseId: number, topicIds: number[]): Promise<void> {
  if (new Set(topicIds).size !== topicIds.length) throw badRequest("A topic appears twice");
  if (!topicIds.length) return;
  const rows = await db
    .select({ id: course_topics.id })
    .from(course_topics)
    .where(and(eq(course_topics.course_id, courseId), inArray(course_topics.id, topicIds)));
  if (rows.length !== topicIds.length) throw badRequest("A topic does not belong to this course");
}

async function checkUserIds(userIds: number[]): Promise<number[]> {
  const unique = [...new Set(userIds)];
  if (!unique.length) return unique;
  const rows = await db
    .select({ id: users.id })
    .from(users)
    .where(inArray(users.id, unique));
  if (rows.length !== unique.length) throw badRequest("A student does not exist");
  return unique;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Replaces an order's pupils with `userIds`. A pupil already in a different order of the same
 * course is moved here — one pupil, one order per course — rather than refused.
 */
async function setOrderMembers(
  tx: Tx,
  courseId: number,
  orderId: number,
  userIds: number[],
): Promise<void> {
  await tx
    .delete(course_topic_order_students)
    .where(eq(course_topic_order_students.order_id, orderId));
  if (!userIds.length) return;
  await tx
    .insert(course_topic_order_students)
    .values(userIds.map((user_id) => ({ order_id: orderId, course_id: courseId, user_id })))
    .onConflictDoUpdate({
      target: [course_topic_order_students.course_id, course_topic_order_students.user_id],
      set: { order_id: orderId, created_at: now() },
    });
}

// ─────────────────────────────────────────────────────────────────────────────────────────────

export const coursesRoutes = new Hono<AuthEnv>()

  // ─── Student ──────────────────────────────────────────────────────────────────────────────

  .get("/", activeUser, async (c) => {
    const user = c.get("user");
    const isAdmin = user.role === "ADMIN";
    // The phone app lists only the courses switched on for it (Admin → Mobile app), whoever is
    // signed in; the website lists them all.
    const fromApp = isAppClient(c);

    const rows = await db
      .select()
      .from(courses)
      .where(
        and(
          isAdmin ? undefined : eq(courses.is_published, true),
          fromApp ? eq(courses.show_in_app, true) : undefined,
        ),
      )
      .orderBy(asc(courses.order_index));

    // `len(c.topics)` after a selectinload — one grouped count says the same thing.
    const topicCount = await countTopics(rows.map((r) => r.id));

    const body: CourseSummary[] = rows.map((r) => toCourseSummary(r, topicCount.get(r.id) ?? 0));
    return c.json(body);
  })

  /**
   * `POST /courses/admin/shuffle-pool-options` sits here, before `/:course_id`, because that
   * is where FastAPI's matcher leaves it reachable: the only two-segment POSTs registered
   * earlier demand a literal `topics` or `enroll` as their second segment, so neither can
   * swallow `admin/shuffle-pool-options`.
   */
  .post("/admin/shuffle-pool-options", adminUser, async (c) => {
    const pooled = await db.selectDistinct({ question_id: homework_pool.question_id }).from(homework_pool);
    const poolIds = pooled.map((r) => r.question_id);
    if (!poolIds.length) {
      const empty: ShufflePoolResult = { shuffled: 0, skipped: 0 };
      return c.json(empty);
    }

    // MULTIPLE_CHOICE only — a math MCQ (MULTIPLE_CHOICE_MATH) is left alone, which is the
    // Python behaviour and not obviously the intended one.
    const rows = await db
      .select()
      .from(questions)
      .where(
        and(inArray(questions.id, poolIds), eq(questions.question_type, "MULTIPLE_CHOICE")),
      );

    let shuffled = 0;
    let skipped = 0;
    for (const q of rows) {
      const opts = Array.isArray(q.options) ? (q.options as Opt[]) : null;
      if (!opts || opts.length < 2) {
        skipped += 1;
        continue;
      }
      const correct = Array.isArray(q.correct_answer) ? (q.correct_answer as string[]) : [];
      const [newOpts, newAns] = shuffleOptions(opts, correct);
      await db
        .update(questions)
        .set({ options: newOpts, correct_answer: newAns, updated_at: now() })
        .where(eq(questions.id, q.id));
      shuffled += 1;
    }

    const body: ShufflePoolResult = { shuffled, skipped };
    return c.json(body);
  })

  .get("/:course_id", activeUser, async (c) => {
    const courseId = pathInt(c, "course_id");
    const user = c.get("user");

    const course = await courseOr404(courseId);
    // The paywall, the 70% gate and a teacher's window, in this user's walk (./access.ts).
    const walk = await courseWalk(user, courseId);
    const { ungated, unlocked, topics, poolCount, gates } = walk;
    const topicIds = topics.map((t) => t.id);

    // Every lesson, published or not — `len(t.lessons)` does not filter.
    const lessonCount = await countLessons(topicIds);

    const topicsOut: TopicSummary[] = topics.map((topic) => {
      const gate = gates.get(topic.id)!;
      const summary = toTopicSummary(
        topic,
        lessonCount.get(topic.id) ?? 0,
        poolCount.get(topic.id) ?? 0,
        gate.isAccessible,
        gate.isPaywallLocked,
      );
      if (ungated) return summary;
      // Floored, so a locked topic never reads "your best: 70%" off a 69.6.
      return {
        ...summary,
        homework_best_pct: gate.best === undefined ? null : Math.floor(gate.best),
        opened_below_pass: gate.openedBelowPass,
      };
    });

    const body: CourseDetail = {
      ...toCourseSummary(course, topics.length),
      topics: topicsOut,
      // `unlocked`, not `enrolled`. No client reads this as "there is a course_enrollments
      // row" — all three (web course-detail-page.ts:241,355 and mobile
      // courses/[courseId].tsx:43) read it as "has full access", and the first two show the
      // "write to us on Telegram for full access" card when it is false. Sending the literal
      // enrollment would leave somebody who had just paid staring at that card above a course
      // this same response had already unlocked for them.
      is_enrolled: unlocked,
      // The course's unit tests, each after the lesson it follows (./unitTests.ts).
      unit_tests: await studentUnitTests(user, course, walk),
    };
    return c.json(body);
  })

  .get("/:course_id/topics/:topic_id", activeUser, async (c) => {
    const [courseId, topicId] = pathInts(c, "course_id", "topic_id");
    const user = c.get("user");
    const ungated = opensEveryLesson(user.role);

    // Python asks this before it even knows the topic exists, so a 404 still costs the query.
    const enrolled = ungated || (await isEnrolled(user.id, courseId));
    // Asked even when already enrolled, unlike the course route above, because the group
    // allowance below must not cap somebody who has paid for the whole course — and a pupil
    // can easily be both in a teacher's group and a Pro subscriber.
    const paidPlan = ungated || (await hasPaidPlan(user.id));
    const unlocked = enrolled || paidPlan;

    const topic = await topicOr404(courseId, topicId);

    const publishedLessons = await db
      .select()
      .from(topic_lessons)
      .where(and(eq(topic_lessons.topic_id, topicId), eq(topic_lessons.is_published, true)))
      .orderBy(...LESSON_ORDER);
    const lessonIds = publishedLessons.map((l) => l.id);

    const completedIds = new Set<number>();
    try {
      if (lessonIds.length) {
        const rows = await db
          .select({ lesson_id: lesson_completions.lesson_id })
          .from(lesson_completions)
          .where(
            and(
              eq(lesson_completions.user_id, user.id),
              inArray(lesson_completions.lesson_id, lessonIds),
            ),
          );
        for (const r of rows) completedIds.add(r.lesson_id);
      }
    } catch {
      // `except Exception` in the Python: the table may not exist yet on a first deploy, and
      // an un-personalised lesson list beats a 500.
    }

    // A teacher group can unlock lessons a few at a time; the largest allowance wins. A paid
    // plan is not an allowance — it is the whole course — so it skips this lookup rather than
    // being capped by a group's count, which would otherwise take lessons away from a pupil
    // for the crime of also being in a class.
    // A pupil's own "Open up to" (./teacherWindow) only ever widens the group's.
    // A topic a teacher opened for this pupil alone is not capped at all.
    const windowCap = enrolled && !paidPlan ? (await teacherWindow(user.id, courseId)).cap : null;
    const groupUnlockCount =
      windowCap !== null && (await openedTopics(user.id, courseId)).has(topicId) ? null : windowCap;

    // That allowance counts lessons across the whole course, so this topic's lessons start at
    // however many published lessons sit in the topics walked before it — by position in the
    // pupil's walk (their custom order, or the course's own). Not `order_index <`: topics share
    // an `order_index` in most courses, and every tied topic used to count from zero, so a group
    // that had unlocked 3 lessons got the first 3 of each of them.
    let preceding = 0;
    if (groupUnlockCount !== null) {
      const walk = await orderedTopicsFor(user.id, courseId);
      const before = walk.slice(0, walk.findIndex((t) => t.id === topic.id)).map((t) => t.id);
      if (before.length) {
        const [row] = await db
          .select({ n: sql<number>`count(*)::int` })
          .from(topic_lessons)
          .where(and(inArray(topic_lessons.topic_id, before), eq(topic_lessons.is_published, true)));
        preceding = row?.n ?? 0;
      }
    }

    const lessons: LessonResponse[] = publishedLessons.map((lesson, idx) => {
      const isLocked =
        groupUnlockCount !== null
          ? preceding + idx + 1 > groupUnlockCount
          : !unlocked && idx >= FREE_LESSONS_COUNT;
      return toLessonResponse(lesson, isLocked, completedIds.has(lesson.id), !isLocked);
    });

    const [poolRow] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(homework_pool)
      .where(eq(homework_pool.topic_id, topicId));

    const body: TopicDetail = {
      // `lesson_count` here is the published count, unlike the one `get_course` sends.
      ...toTopicSummary(topic, publishedLessons.length, poolRow?.n ?? 0),
      lessons,
    };
    return c.json(body);
  })

  // ─── Lesson completion ────────────────────────────────────────────────────────────────────

  .post("/:course_id/topics/:topic_id/lessons/:lesson_id/complete", activeUser, async (c) => {
    // `course_id` and `topic_id` are parsed for the 422 and then ignored entirely.
    const [, , lessonId] = pathInts(c, "course_id", "topic_id", "lesson_id");
    const user = c.get("user");

    const existing = await db.query.lesson_completions.findFirst({
      where: and(
        eq(lesson_completions.user_id, user.id),
        eq(lesson_completions.lesson_id, lessonId),
      ),
    });
    if (existing) {
      // Idempotent: a repeat completion pays nothing and reports the original timestamp.
      const repeat: LessonCompleteResult = {
        completed_at: pyIsoformat(existing.completed_at),
        points_earned: 0,
      };
      return c.json(repeat);
    }

    // A lesson id that does not exist fails the foreign key here — unhandled, so a 500.
    const [created] = await db
      .insert(lesson_completions)
      .values({ user_id: user.id, lesson_id: lessonId, completed_at: now() })
      .returning();

    const points = user.total_points + 10;
    await db
      .update(users)
      .set({
        total_points: points,
        level: Math.min(50, Math.floor(points / 100) + 1),
        updated_at: now(),
      })
      .where(eq(users.id, user.id));

    const body: LessonCompleteResult = {
      completed_at: pyIsoformat(created!.completed_at),
      points_earned: 10,
    };
    return c.json(body);
  })

  // ─── Homework ─────────────────────────────────────────────────────────────────────────────

  .get("/:course_id/topics/:topic_id/homework/attempts", activeUser, async (c) => {
    const [, topicId] = pathInts(c, "course_id", "topic_id");
    const user = c.get("user");

    const attempts = await db
      .select()
      .from(homework_attempts)
      .where(
        and(
          eq(homework_attempts.user_id, user.id),
          eq(homework_attempts.topic_id, topicId),
          isNotNull(homework_attempts.completed_at),
        ),
      )
      .orderBy(desc(homework_attempts.completed_at));

    const attemptIds = attempts.map((a) => a.id);
    const answers = attemptIds.length
      ? await db
          .select({
            attempt_id: homework_answers.attempt_id,
            is_correct: homework_answers.is_correct,
            user_answer: homework_answers.user_answer,
          })
          .from(homework_answers)
          .where(inArray(homework_answers.attempt_id, attemptIds))
      : [];

    const wrongBy = new Map<number, number>();
    const blankBy = new Map<number, number>();
    for (const a of answers) {
      // "Wrong" means answered and wrong; a skipped question is neither right nor wrong.
      if (!a.is_correct && a.user_answer !== null) {
        wrongBy.set(a.attempt_id, (wrongBy.get(a.attempt_id) ?? 0) + 1);
      }
      if (a.user_answer === null) {
        blankBy.set(a.attempt_id, (blankBy.get(a.attempt_id) ?? 0) + 1);
      }
    }

    const body: HomeworkAttemptResult[] = attempts.map((attempt) => {
      const correct = attempt.score_correct ?? 0;
      const total = attempt.score_total ?? 0;
      const pct = total > 0 ? pyRound1((correct / total) * 100) : 0;
      return {
        attempt_id: attempt.id,
        score_correct: correct,
        score_total: total,
        score_wrong: wrongBy.get(attempt.id) ?? 0,
        score_unanswered: blankBy.get(attempt.id) ?? 0,
        percentage: pct,
        time_spent_seconds: attempt.completed_at
          ? Math.trunc((tsMicros(attempt.completed_at) - tsMicros(attempt.started_at)) / 1e6)
          : null,
        completed_at: iso(attempt.completed_at)!,
        passed: pct >= 70,
      };
    });
    return c.json(body);
  })

  .get("/:course_id/topics/:topic_id/homework/:attempt_id/questions", activeUser, async (c) => {
    // The topic is not checked: any attempt of this user's answers under any topic id.
    const [, , attemptId] = pathInts(c, "course_id", "topic_id", "attempt_id");
    const user = c.get("user");

    const attempt = await db.query.homework_attempts.findFirst({
      where: and(eq(homework_attempts.id, attemptId), eq(homework_attempts.user_id, user.id)),
    });
    if (!attempt) throw notFound("Attempt not found");

    const ids = (attempt.question_ids_used ?? []) as number[];
    const rows = ids.length
      ? await db
          .select({
            id: questions.id,
            question_text: questions.question_text,
            question_type: questions.question_type,
            options: questions.options,
            question_image_url: questions.question_image_url,
            passage_content: passages.content,
          })
          .from(questions)
          .leftJoin(passages, eq(questions.passage_id, passages.id))
          .where(inArray(questions.id, ids))
      : [];
    const byId = new Map(rows.map((r) => [r.id, r]));

    // The stored order is the order the student answers in; a question deleted since the
    // attempt started simply drops out of the list.
    const body: HomeworkQuestionOut[] = [];
    for (const qid of ids) {
      const q = byId.get(qid);
      if (!q) continue;
      body.push({
        id: q.id,
        question_text: q.question_text,
        question_type: dbQuestionTypeToApi[q.question_type],
        options: q.options,
        question_image_url: q.question_image_url,
        passage: q.passage_content !== null ? { text: q.passage_content } : null,
      });
    }
    return c.json(body);
  })

  .post("/:course_id/topics/:topic_id/homework/start", activeUser, async (c) => {
    const [courseId, topicId] = pathInts(c, "course_id", "topic_id");
    const user = c.get("user");
    const ungated = opensEveryLesson(user.role);

    if (!ungated && !(await isEnrolled(user.id, courseId)) && !(await hasPaidPlan(user.id))) {
      // Neither is still fine inside the free preview window.
      const topic = await topicOr404(courseId, topicId);
      // The free topic is the first one in the pupil's walk, as `get_course` shows it.
      const walk = await orderedTopicsFor(user.id, courseId);
      const earlier = walk.findIndex((t) => t.id === topic.id);
      if (earlier >= FREE_LESSONS_COUNT) {
        throw forbidden("Not enrolled in this course");
      }
    }

    const poolItems = await db
      .select({ question_id: homework_pool.question_id })
      .from(homework_pool)
      .where(eq(homework_pool.topic_id, topicId))
      .orderBy(asc(homework_pool.order_index));
    if (!poolItems.length) throw badRequest("No questions in homework pool for this topic");

    const allIds = poolItems.map((p) => p.question_id);

    // A stray blank row in the pool must never reach a student, so the unusable ones are
    // filtered out before sampling — and a pool of nothing but blanks is the same 400 as an
    // empty one.
    const quality = await db
      .select({
        id: questions.id,
        question_text: questions.question_text,
        question_image_url: questions.question_image_url,
        options: questions.options,
        question_type: questions.question_type,
      })
      .from(questions)
      .where(inArray(questions.id, allIds));
    const usable = new Set(
      quality
        .filter(
          (row) =>
            !isQuestionUnusable(
              row.question_text,
              row.question_image_url,
              row.options,
              dbQuestionTypeToApi[row.question_type],
            ),
        )
        .map((row) => row.id),
    );
    const filteredIds = allIds.filter((qid) => usable.has(qid));
    if (!filteredIds.length) throw badRequest("No questions in homework pool for this topic");

    const selectedIds = sample(filteredIds, Math.min(20, filteredIds.length));

    const [attempt] = await db
      .insert(homework_attempts)
      .values({
        user_id: user.id,
        topic_id: topicId,
        question_ids_used: selectedIds,
        started_at: now(),
      })
      .returning();

    const body: HomeworkStartResponse = {
      attempt_id: attempt!.id,
      topic_id: topicId,
      question_ids: selectedIds,
      total: selectedIds.length,
    };
    return c.json(body);
  })

  .post(
    "/:course_id/topics/:topic_id/homework/:attempt_id/submit",
    activeUser,
    validate("json", HomeworkSubmitRequest),
    async (c) => {
      const [, topicId, attemptId] = pathInts(c, "course_id", "topic_id", "attempt_id");
      const data = c.req.valid("json");
      const user = c.get("user");

      const attempt = await db.query.homework_attempts.findFirst({
        where: and(
          eq(homework_attempts.id, attemptId),
          eq(homework_attempts.user_id, user.id),
          eq(homework_attempts.topic_id, topicId),
          isNull(homework_attempts.completed_at),
        ),
      });
      if (!attempt) throw notFound("Attempt not found or already submitted");

      const qIds = data.answers.map((a) => a.question_id);
      const qRows = qIds.length
        ? await db
            .select({
              id: questions.id,
              options: questions.options,
              correct_answer: questions.correct_answer,
            })
            .from(questions)
            .where(inArray(questions.id, qIds))
        : [];
      const byId = new Map(qRows.map((q) => [q.id, q]));

      let correctCount = 0;
      const rows: (typeof homework_answers.$inferInsert)[] = [];
      for (const ans of data.answers) {
        const q = byId.get(ans.question_id);
        // A question deleted since the attempt started writes no answer row at all — but
        // still counts against the total below.
        if (!q) continue;

        const correct = Array.isArray(q.correct_answer) ? (q.correct_answer as string[]) : [];
        let isCorrect = false;
        if (ans.answer) {
          isCorrect = correct.includes(ans.answer);
          const opts = Array.isArray(q.options) ? (q.options as Opt[]) : null;
          if (!isCorrect && opts && opts.length) {
            // Older imports stored the answer as the option's *text* rather than its id.
            const match = opts.find(
              (o) => o !== null && typeof o === "object" && o.id === ans.answer,
            );
            const selectedText = match ? ((match.text ?? "") as string) : null;
            if (selectedText) isCorrect = correct.includes(selectedText);
          }
        }
        if (isCorrect) correctCount += 1;
        rows.push({
          attempt_id: attemptId,
          question_id: ans.question_id,
          user_answer: ans.answer ?? null,
          is_correct: isCorrect,
        });
      }
      if (rows.length) await db.insert(homework_answers).values(rows);

      const total = data.answers.length;
      await db
        .update(homework_attempts)
        .set({ score_correct: correctCount, score_total: total, completed_at: now() })
        .where(eq(homework_attempts.id, attemptId));

      // Finishing the homework is the definition of "covered the material": every published
      // lesson in the topic is marked complete, video watched or not. No coins for these.
      const publishedIds = (
        await db
          .select({ id: topic_lessons.id })
          .from(topic_lessons)
          .where(and(eq(topic_lessons.topic_id, topicId), eq(topic_lessons.is_published, true)))
      ).map((l) => l.id);

      if (publishedIds.length) {
        const done = new Set(
          (
            await db
              .select({ lesson_id: lesson_completions.lesson_id })
              .from(lesson_completions)
              .where(
                and(
                  eq(lesson_completions.user_id, user.id),
                  inArray(lesson_completions.lesson_id, publishedIds),
                ),
              )
          ).map((r) => r.lesson_id),
        );
        const missing = publishedIds
          .filter((lid) => !done.has(lid))
          .map((lid) => ({ user_id: user.id, lesson_id: lid, completed_at: now() }));
        if (missing.length) await db.insert(lesson_completions).values(missing);
      }

      const body: HomeworkSubmitResponse = {
        attempt_id: attemptId,
        score_correct: correctCount,
        score_total: total,
        percentage: total > 0 ? pyRound1((correctCount / total) * 100) : 0,
      };
      return c.json(body);
    },
  )

  .get("/:course_id/topics/:topic_id/homework/:attempt_id/review", activeUser, async (c) => {
    // The attempt is found by id and owner alone; the topic in the path is echoed back
    // unchecked, so a mismatched URL reports a topic the attempt does not belong to.
    const [, topicId, attemptId] = pathInts(c, "course_id", "topic_id", "attempt_id");
    const user = c.get("user");

    const attempt = await db.query.homework_attempts.findFirst({
      where: and(eq(homework_attempts.id, attemptId), eq(homework_attempts.user_id, user.id)),
    });
    if (!attempt) throw notFound("Attempt not found");

    // The relationship has no `order_by`; `id` keeps the insertion order the submit wrote.
    const answers = await db
      .select()
      .from(homework_answers)
      .where(eq(homework_answers.attempt_id, attemptId))
      .orderBy(asc(homework_answers.id));

    const qIds = answers.map((a) => a.question_id);
    const qRows = qIds.length
      ? await db.select().from(questions).where(inArray(questions.id, qIds))
      : [];
    const byId = new Map(qRows.map((q) => [q.id, q]));

    const answersOut: HomeworkAnswerReview[] = [];
    for (const ans of answers) {
      const q = byId.get(ans.question_id);
      if (!q) continue;
      answersOut.push({
        question_id: ans.question_id,
        user_answer: ans.user_answer,
        is_correct: ans.is_correct,
        correct_answer: q.correct_answer as string[],
        question_text: q.question_text,
        question_image_url: q.question_image_url,
        options: q.options as unknown[] | null,
        question_type: dbQuestionTypeToApi[q.question_type],
        explanation: q.explanation,
      });
    }

    const total = attempt.score_total ?? 0;
    const correct = attempt.score_correct ?? 0;
    const body: HomeworkReviewResponse = {
      attempt_id: attemptId,
      topic_id: topicId,
      score_correct: correct,
      score_total: total,
      percentage: total > 0 ? pyRound1((correct / total) * 100) : 0,
      completed_at: iso(attempt.completed_at),
      answers: answersOut,
    };
    return c.json(body);
  })

  // ─── Admin ────────────────────────────────────────────────────────────────────────────────

  .get(
    "/:course_id/topics/:topic_id/homework/stats",
    adminUser,
    validate("query", HomeworkStatsQuery),
    async (c) => {
      // Which questions this topic's homework trips pupils up on, most-missed first. Every
      // student in the school by default; `group_id` narrows it to one group's active members.
      const [courseId, topicId] = pathInts(c, "course_id", "topic_id");
      const { group_id } = c.req.valid("query");
      const head = await topicHeader(topicId);
      if (head.course_id !== courseId) throw notFound("Topic not found");
      const userIds = group_id != null ? await groupStudentIds(group_id) : null;
      return c.json(await homeworkQuestionStats(topicId, { userIds, groupId: group_id ?? null }));
    },
  )

  .post("/", adminUser, validate("json", CourseCreate), async (c) => {
    const data = c.req.valid("json");
    const [course] = await db
      .insert(courses)
      .values({
        title: data.title,
        description: data.description ?? null,
        cover_color: data.cover_color,
        cover_image_url: data.cover_image_url ?? null,
        order_index: data.order_index,
        is_published: data.is_published,
        is_mock_course: data.is_mock_course,
        is_book_course: data.is_book_course,
        coming_soon: data.coming_soon,
      })
      .returning();

    return c.json(toCourseSummary(course!, 0), 201);
  })

  .patch("/:course_id", adminUser, validate("json", CourseUpdate), async (c) => {
    const courseId = pathInt(c, "course_id");
    const data = c.req.valid("json");
    const course = await courseOr404(courseId);

    // `model_dump(exclude_none=True)`: an explicit null is dropped, and an empty patch never
    // touches the row at all — which is also why `updated_at` only moves when something did.
    const patch = {
      ...(data.title != null ? { title: data.title } : {}),
      ...(data.description != null ? { description: data.description } : {}),
      ...(data.cover_color != null ? { cover_color: data.cover_color } : {}),
      ...(data.cover_image_url != null ? { cover_image_url: data.cover_image_url } : {}),
      ...(data.order_index != null ? { order_index: data.order_index } : {}),
      ...(data.is_published != null ? { is_published: data.is_published } : {}),
      ...(data.is_mock_course != null ? { is_mock_course: data.is_mock_course } : {}),
      ...(data.is_book_course != null ? { is_book_course: data.is_book_course } : {}),
      ...(data.coming_soon != null ? { coming_soon: data.coming_soon } : {}),
      ...(data.window_skips_gate != null ? { window_skips_gate: data.window_skips_gate } : {}),
      ...(data.unit_test_every != null ? { unit_test_every: data.unit_test_every } : {}),
      ...(data.show_in_app != null ? { show_in_app: data.show_in_app } : {}),
    };
    const updated = Object.keys(patch).length
      ? (
          await db
            .update(courses)
            .set({ ...patch, updated_at: now() })
            .where(eq(courses.id, courseId))
            .returning()
        )[0]!
      : course;

    const topicCount = await countTopics([courseId]);
    return c.json(toCourseSummary(updated, topicCount.get(courseId) ?? 0));
  })

  .delete("/:course_id", adminUser, async (c) => {
    const courseId = pathInt(c, "course_id");
    await courseOr404(courseId);
    // ON DELETE CASCADE carries the topics, their lessons, pools, attempts and enrollments.
    await db.delete(courses).where(eq(courses.id, courseId));
    return c.body(null, 204, NO_CONTENT);
  })

  .post("/:course_id/topics", adminUser, validate("json", TopicCreate), async (c) => {
    const courseId = pathInt(c, "course_id");
    const data = c.req.valid("json");
    await courseOr404(courseId);

    const [topic] = await db
      .insert(course_topics)
      .values({
        course_id: courseId,
        title: data.title,
        description: data.description ?? null,
        order_index: data.order_index,
      })
      .returning();

    return c.json(toTopicSummary(topic!, 0, 0), 201);
  })

  .patch("/:course_id/topics/:topic_id", adminUser, validate("json", TopicUpdate), async (c) => {
    const [courseId, topicId] = pathInts(c, "course_id", "topic_id");
    const data = c.req.valid("json");
    const topic = await topicOr404(courseId, topicId);

    const patch = {
      ...(data.title != null ? { title: data.title } : {}),
      ...(data.description != null ? { description: data.description } : {}),
      ...(data.order_index != null ? { order_index: data.order_index } : {}),
    };
    const updated = Object.keys(patch).length
      ? (
          await db
            .update(course_topics)
            .set({ ...patch, updated_at: now() })
            .where(eq(course_topics.id, topicId))
            .returning()
        )[0]!
      : topic;

    const lessonCount = await countLessons([topicId]);
    const poolCount = await countPool([topicId]);
    return c.json(
      toTopicSummary(updated, lessonCount.get(topicId) ?? 0, poolCount.get(topicId) ?? 0),
    );
  })

  .delete("/:course_id/topics/:topic_id", adminUser, async (c) => {
    const [courseId, topicId] = pathInts(c, "course_id", "topic_id");
    await topicOr404(courseId, topicId);
    await db.delete(course_topics).where(eq(course_topics.id, topicId));
    return c.body(null, 204, NO_CONTENT);
  })

  .post(
    "/:course_id/topics/:topic_id/lessons",
    adminUser,
    validate("json", LessonCreate),
    async (c) => {
      const [courseId, topicId] = pathInts(c, "course_id", "topic_id");
      const data = c.req.valid("json");
      await topicOr404(courseId, topicId);

      const [lesson] = await db
        .insert(topic_lessons)
        .values({
          topic_id: topicId,
          title: data.title,
          video_url: data.video_url ?? null,
          description: data.description ?? null,
          duration_minutes: data.duration_minutes ?? null,
          order_index: data.order_index,
          is_published: data.is_published,
        })
        .returning();

      return c.json(toLessonResponse(lesson!), 201);
    },
  )

  .patch(
    "/:course_id/topics/:topic_id/lessons/:lesson_id",
    adminUser,
    validate("json", LessonUpdate),
    async (c) => {
      // `course_id` is parsed and then never used — the lookup is lesson → topic only.
      const [, topicId, lessonId] = pathInts(c, "course_id", "topic_id", "lesson_id");
      const data = c.req.valid("json");
      const lesson = await lessonOr404(topicId, lessonId);

      const patch = {
        ...(data.title != null ? { title: data.title } : {}),
        ...(data.video_url != null ? { video_url: data.video_url } : {}),
        ...(data.description != null ? { description: data.description } : {}),
        ...(data.duration_minutes != null ? { duration_minutes: data.duration_minutes } : {}),
        ...(data.order_index != null ? { order_index: data.order_index } : {}),
        ...(data.is_published != null ? { is_published: data.is_published } : {}),
      };
      const updated = Object.keys(patch).length
        ? (
            await db
              .update(topic_lessons)
              .set({ ...patch, updated_at: now() })
              .where(eq(topic_lessons.id, lessonId))
              .returning()
          )[0]!
        : lesson;

      return c.json(toLessonResponse(updated));
    },
  )

  .delete("/:course_id/topics/:topic_id/lessons/:lesson_id", adminUser, async (c) => {
    const [, topicId, lessonId] = pathInts(c, "course_id", "topic_id", "lesson_id");
    await lessonOr404(topicId, lessonId);
    await db.delete(topic_lessons).where(eq(topic_lessons.id, lessonId));
    return c.body(null, 204, NO_CONTENT);
  })

  .post(
    "/:course_id/topics/:topic_id/pool",
    adminUser,
    validate("json", PoolAddRequest),
    async (c) => {
      const [, topicId] = pathInts(c, "course_id", "topic_id");
      const data = c.req.valid("json");

      const existing = await db.query.homework_pool.findFirst({
        where: and(
          eq(homework_pool.topic_id, topicId),
          eq(homework_pool.question_id, data.question_id),
        ),
      });
      if (existing) throw badRequest("Question already in pool");

      const question = await db.query.questions.findFirst({
        where: eq(questions.id, data.question_id),
      });
      if (!question) throw notFound("Question not found");

      // The topic itself is never checked: a bad topic id fails the foreign key → 500.
      await db.insert(homework_pool).values({ topic_id: topicId, question_id: data.question_id });

      const body: PoolAddResult = { message: "Added to pool", question_id: data.question_id };
      return c.json(body, 201);
    },
  )

  .get("/:course_id/topics/:topic_id/pool", adminUser, async (c) => {
    const [, topicId] = pathInts(c, "course_id", "topic_id");

    const rows = await db
      .select({
        question_id: homework_pool.question_id,
        question_text: questions.question_text,
      })
      .from(homework_pool)
      .innerJoin(questions, eq(questions.id, homework_pool.question_id))
      .where(eq(homework_pool.topic_id, topicId))
      .orderBy(asc(homework_pool.question_id));

    const body: PoolItemOut[] = rows.map((r) => ({
      question_id: r.question_id,
      // The admin list only needs enough of the stem to recognise the question.
      question_text: (r.question_text ?? "").slice(0, 100),
    }));
    return c.json(body);
  })

  .post(
    "/:course_id/topics/:topic_id/pool/bulk",
    adminUser,
    validate("json", PoolBulkImportRequest),
    async (c) => {
      const [, topicId] = pathInts(c, "course_id", "topic_id");
      const data = c.req.valid("json");

      const existingIds = new Set(
        (
          await db
            .select({ question_id: homework_pool.question_id })
            .from(homework_pool)
            .where(eq(homework_pool.topic_id, topicId))
        ).map((r) => r.question_id),
      );
      const validIds = new Set(
        data.question_ids.length
          ? (
              await db
                .select({ id: questions.id })
                .from(questions)
                .where(inArray(questions.id, data.question_ids))
            ).map((r) => r.id)
          : [],
      );

      let added = 0;
      let skipped = 0;
      let notFoundCount = 0;
      const rows: (typeof homework_pool.$inferInsert)[] = [];
      // Walked in request order, and `existing_ids` grows as it goes: the same id twice in
      // one request is added once and skipped once.
      for (const qid of data.question_ids) {
        if (!validIds.has(qid)) {
          notFoundCount += 1;
        } else if (existingIds.has(qid)) {
          skipped += 1;
        } else {
          rows.push({ topic_id: topicId, question_id: qid });
          existingIds.add(qid);
          added += 1;
        }
      }
      if (rows.length) await db.insert(homework_pool).values(rows);

      const body: PoolBulkImportResponse = { added, skipped, not_found: notFoundCount };
      return c.json(body, 201);
    },
  )

  .post(
    "/:course_id/topics/:topic_id/questions/import",
    adminUser,
    validate("json", CourseQuestionsImportRequest),
    async (c) => {
      const [courseId, topicId] = pathInts(c, "course_id", "topic_id");
      const data = c.req.valid("json");
      await topicOr404(courseId, topicId);

      if (!data.questions.length) {
        const empty: CourseQuestionsImportResponse = {
          created: 0,
          added_to_pool: 0,
          errors: ["No questions provided"],
          with_images: 0,
        };
        return c.json(empty, 201);
      }

      // `questions.module_id` is NOT NULL, so imported questions need somewhere to live: a
      // hidden, unpublished MINI_TEST with a single math module, one per import.
      const stamp = Math.floor(Date.now() / 1000);
      const [hiddenTest] = await db
        .insert(tests)
        .values({
          title: `__import_c${courseId}_t${topicId}_${stamp}__`,
          test_type: "MINI_TEST",
          is_published: false,
          is_premium: false,
          order_index: 0,
        })
        .returning({ id: tests.id });
      const [hiddenModule] = await db
        .insert(test_modules)
        .values({
          test_id: hiddenTest!.id,
          section: "MATH",
          module: "MODULE_1",
          difficulty: "STANDARD",
          time_limit_minutes: 60,
          order_index: 0,
        })
        .returning({ id: test_modules.id });

      const passageCache = new Map<string, number>();
      let created = 0;
      let addedToPool = 0;
      const errors: string[] = [];

      for (const [idx, item] of data.questions.entries()) {
        const label = `Q${idx + 1}`;
        const qtype = (apiQuestionTypeToDb as Record<string, DbQuestionType | undefined>)[
          item.question_type
        ];
        if (!qtype) {
          // A bare `str` on the Pydantic side, so an unknown type is one bad row, not a 422.
          errors.push(`${label}: unknown question_type '${item.question_type}'`);
          continue;
        }
        try {
          // `db.begin_nested()` — one savepoint per item, so a bad row loses only itself.
          await db.transaction(async (tx) => {
            let passageId: number | null = null;
            if (item.passage_text) {
              const key = item.passage_text.trim();
              const cached = passageCache.get(key);
              if (cached !== undefined) {
                passageId = cached;
              } else {
                const [passage] = await tx
                  .insert(passages)
                  .values({ content: key })
                  .returning({ id: passages.id });
                passageId = passage!.id;
                passageCache.set(key, passageId);
              }
            }

            // Unknown difficulty falls back to medium, unknown domain to NULL — neither is
            // an error, because both fields are plain strings in the request schema.
            const difficulty =
              (apiQuestionDifficultyToDb as Record<string, DbDifficulty | undefined>)[
                item.difficulty
              ] ?? "MEDIUM";
            const domain = item.domain
              ? ((apiDomainToDb as Record<string, DbDomain | undefined>)[item.domain] ?? null)
              : null;

            const [shuffledOpts, shuffledAns] = shuffleOptions(
              item.options as Opt[] | null | undefined,
              item.correct_answer,
            );

            const [question] = await tx
              .insert(questions)
              .values({
                module_id: hiddenModule!.id,
                // The 1-based request position, holes and all — a row rejected above still
                // consumes its number.
                question_number: idx + 1,
                question_text: item.question_text,
                question_type: qtype,
                options: shuffledOpts,
                correct_answer: shuffledAns,
                difficulty,
                domain,
                explanation: item.explanation ?? null,
                passage_id: passageId,
                question_image_url: item.question_image_url ?? null,
                times_answered: 0,
                times_correct: 0,
              })
              .returning({ id: questions.id });

            await tx
              .insert(homework_pool)
              .values({ topic_id: topicId, question_id: question!.id });
          });
          created += 1;
          addedToPool += 1;
        } catch (err) {
          // The savepoint rolled back, so a passage this row inserted is gone: drop it from
          // the cache or the next row would reference an id that no longer exists.
          if (item.passage_text) passageCache.delete(item.passage_text.trim());
          errors.push(`${label}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const body: CourseQuestionsImportResponse = {
        created,
        added_to_pool: addedToPool,
        errors,
        with_images: 0,
      };
      return c.json(body, 201);
    },
  )

  .delete("/:course_id/topics/:topic_id/pool/:question_id", adminUser, async (c) => {
    const [, topicId, questionId] = pathInts(c, "course_id", "topic_id", "question_id");

    const item = await db.query.homework_pool.findFirst({
      where: and(
        eq(homework_pool.topic_id, topicId),
        eq(homework_pool.question_id, questionId),
      ),
    });
    if (!item) throw notFound("Question not in pool");

    await db.delete(homework_pool).where(eq(homework_pool.id, item.id));
    return c.body(null, 204, NO_CONTENT);
  })

  .post("/:course_id/enroll", adminUser, validate("json", EnrollRequest), async (c) => {
    const courseId = pathInt(c, "course_id");
    const data = c.req.valid("json");
    const admin = c.get("user");

    const existing = await db.query.course_enrollments.findFirst({
      where: and(
        eq(course_enrollments.user_id, data.user_id),
        eq(course_enrollments.course_id, courseId),
      ),
    });
    if (existing) throw badRequest("User already enrolled");

    // Neither the course nor the user is checked: a bad id is a foreign key violation → 500.
    await db.insert(course_enrollments).values({
      user_id: data.user_id,
      course_id: courseId,
      enrolled_by_admin_id: admin.id,
      enrolled_at: now(),
    });

    const body: EnrollResult = { message: "Enrolled", user_id: data.user_id, course_id: courseId };
    return c.json(body, 201);
  })

  .delete("/:course_id/enroll/:user_id", adminUser, async (c) => {
    const [courseId, userId] = pathInts(c, "course_id", "user_id");

    const enrollment = await db.query.course_enrollments.findFirst({
      where: and(
        eq(course_enrollments.user_id, userId),
        eq(course_enrollments.course_id, courseId),
      ),
    });
    if (!enrollment) throw notFound("Enrollment not found");

    await db.delete(course_enrollments).where(eq(course_enrollments.id, enrollment.id));
    return c.body(null, 204, NO_CONTENT);
  })

  .get("/:course_id/enrollments", adminUser, async (c) => {
    const courseId = pathInt(c, "course_id");

    const rows = await db
      .select({
        user_id: course_enrollments.user_id,
        full_name: users.full_name,
        email: users.email,
        enrolled_at: course_enrollments.enrolled_at,
      })
      .from(course_enrollments)
      .innerJoin(users, eq(course_enrollments.user_id, users.id))
      .where(eq(course_enrollments.course_id, courseId))
      .orderBy(asc(course_enrollments.enrolled_at));

    // Bare dicts, so `datetime.isoformat()` writes `+00:00` where Pydantic would write `Z`.
    const body: EnrollmentOut[] = rows.map((r) => ({
      user_id: r.user_id,
      full_name: r.full_name,
      email: r.email,
      enrolled_at: pyIsoformat(r.enrolled_at),
    }));
    return c.json(body);
  })

  .get("/:course_id/progress", adminUser, async (c) => {
    const courseId = pathInt(c, "course_id");

    const enrollments = await db
      .select({
        enrolled_at: course_enrollments.enrolled_at,
        user_id: users.id,
        full_name: users.full_name,
        email: users.email,
      })
      .from(course_enrollments)
      .innerJoin(users, eq(users.id, course_enrollments.user_id))
      .where(eq(course_enrollments.course_id, courseId))
      .orderBy(asc(course_enrollments.enrolled_at));

    const topics = await db
      .select()
      .from(course_topics)
      .where(eq(course_topics.course_id, courseId))
      .orderBy(...TOPIC_ORDER);
    const topicIds = topics.map((t) => t.id);

    const allLessons = topicIds.length
      ? await db
          .select({ id: topic_lessons.id, topic_id: topic_lessons.topic_id })
          .from(topic_lessons)
          .where(
            and(
              inArray(topic_lessons.topic_id, topicIds),
              eq(topic_lessons.is_published, true),
            ),
          )
          .orderBy(...LESSON_ORDER)
      : [];
    const allLessonIds = allLessons.map((l) => l.id);
    const totalLessons = allLessonIds.length;

    const lessonsByTopic = new Map<number, number[]>();
    for (const lesson of allLessons) {
      const list = lessonsByTopic.get(lesson.topic_id);
      if (list) list.push(lesson.id);
      else lessonsByTopic.set(lesson.topic_id, [lesson.id]);
    }

    const hwAttempts = topicIds.length
      ? await db
          .select({
            user_id: homework_attempts.user_id,
            topic_id: homework_attempts.topic_id,
            completed_at: homework_attempts.completed_at,
            score_correct: homework_attempts.score_correct,
            score_total: homework_attempts.score_total,
          })
          .from(homework_attempts)
          .where(
            and(
              inArray(homework_attempts.topic_id, topicIds),
              isNotNull(homework_attempts.completed_at),
            ),
          )
      : [];

    // Every completed attempt's percentage, per (student, topic) — averaged per topic below.
    const hwScores = new Map<string, number[]>();
    for (const a of hwAttempts) {
      if (a.score_total && a.score_total > 0) {
        const key = `${a.user_id}:${a.topic_id}`;
        const pct = ((a.score_correct ?? 0) / a.score_total) * 100;
        const list = hwScores.get(key);
        if (list) list.push(pct);
        else hwScores.set(key, [pct]);
      }
    }

    // Each pupil's custom order, if they have one: "current topic" is the first unfinished one
    // along the order they actually walk. The grid itself stays in the course's order so the
    // columns line up across pupils.
    const customOrders = await topicOrdersForCourse(courseId);

    const nowMicros = tsMicros(now());
    const out: StudentProgressResponse[] = [];

    for (const enrollment of enrollments) {
      const userId = enrollment.user_id;

      let completions: { lesson_id: number; completed_at: string }[] = [];
      try {
        completions = allLessonIds.length
          ? await db
              .select({
                lesson_id: lesson_completions.lesson_id,
                completed_at: lesson_completions.completed_at,
              })
              .from(lesson_completions)
              .where(
                and(
                  eq(lesson_completions.user_id, userId),
                  inArray(lesson_completions.lesson_id, allLessonIds),
                ),
              )
          : [];
      } catch {
        // Same `except Exception` as `get_topic`: no completions table, no progress.
        completions = [];
      }
      const completedLessonIds = new Set(completions.map((r) => r.lesson_id));

      const userHw = hwAttempts.filter((a) => a.user_id === userId);
      let lastActivity = latest(completions.map((r) => r.completed_at));
      const hwLast = latest(userHw.map((a) => a.completed_at));
      if (hwLast && (lastActivity === null || tsMicros(hwLast) > tsMicros(lastActivity))) {
        lastActivity = hwLast;
      }

      const topicItems: TopicProgressItem[] = [];
      let currentTopicTitle: string | null = null;

      for (const topic of topics) {
        const publishedIds = lessonsByTopic.get(topic.id) ?? [];
        const lessonsTotal = publishedIds.length;

        // A finished homework counts the whole topic done: the video is optional.
        const topicHwDone = userHw.filter((a) => a.topic_id === topic.id && a.completed_at);
        const lessonsCompleted = topicHwDone.length
          ? lessonsTotal
          : publishedIds.filter((id) => completedLessonIds.has(id)).length;

        const inTopic = new Set(publishedIds);
        const lastCompletedAt = latest([
          ...completions.filter((r) => inTopic.has(r.lesson_id)).map((r) => r.completed_at),
          ...topicHwDone.map((a) => a.completed_at),
        ]);

        const scores = hwScores.get(`${userId}:${topic.id}`) ?? [];
        const hwAvg = scores.length
          ? pyRound1(scores.reduce((sum, s) => sum + s, 0) / scores.length)
          : null;

        topicItems.push({
          topic_id: topic.id,
          title: topic.title,
          lessons_completed: lessonsCompleted,
          lessons_total: lessonsTotal,
          last_completed_at: iso(lastCompletedAt),
          homework_score: hwAvg,
        });
      }

      const byTopic = new Map(topicItems.map((t) => [t.topic_id, t]));
      for (const topic of applyTopicOrder(topics, customOrders.get(userId) ?? null)) {
        const item = byTopic.get(topic.id)!;
        if (item.lessons_completed < item.lessons_total) {
          currentTopicTitle = topic.title;
          break;
        }
      }

      // The real completion rows only — the homework shortcut above does not count here.
      const totalCompleted = completedLessonIds.size;

      let status: string;
      if (lastActivity === null) {
        status = "inactive";
      } else {
        // `timedelta.days` floors, so a stamp in the future reads as active rather than stale.
        const daysAgo = Math.floor((nowMicros - tsMicros(lastActivity)) / 86_400_000_000);
        status = daysAgo < 3 ? "active" : daysAgo <= 7 ? "slow" : "inactive";
      }

      out.push({
        user_id: userId,
        full_name: enrollment.full_name || enrollment.email,
        email: enrollment.email,
        enrolled_at: iso(enrollment.enrolled_at)!,
        topics: topicItems,
        current_topic_title: currentTopicTitle,
        last_activity: iso(lastActivity),
        total_lessons_completed: totalCompleted,
        total_lessons: totalLessons,
        status,
      });
    }

    // Whoever needs chasing first: inactive, then slow, then active; inside each, whoever has
    // done the least. Both sorts are stable, so enrollment order breaks the remaining ties.
    const statusOrder: Record<string, number> = { inactive: 0, slow: 1, active: 2 };
    out.sort(
      (a, b) =>
        (statusOrder[a.status] ?? 0) - (statusOrder[b.status] ?? 0) ||
        b.total_lessons_completed - a.total_lessons_completed,
    );
    return c.json(out);
  })

  // ─── Custom topic orders: some pupils walk the course's topics in a different order ─────────

  .get("/:course_id/topic-orders", adminUser, async (c) => {
    const courseId = pathInt(c, "course_id");
    await courseOr404(courseId);
    return c.json(await topicOrdersOut(courseId));
  })

  .post("/:course_id/topic-orders", adminUser, validate("json", TopicOrderCreate), async (c) => {
    const courseId = pathInt(c, "course_id");
    const admin = c.get("user");
    const data = c.req.valid("json");
    await courseOr404(courseId);
    await checkTopicIds(courseId, data.topic_ids);
    const userIds = await checkUserIds(data.user_ids);

    const stamp = now();
    const orderId = await db.transaction(async (tx) => {
      const [order] = await tx
        .insert(course_topic_orders)
        .values({
          course_id: courseId,
          name: data.name,
          topic_ids: data.topic_ids,
          created_by_user_id: admin.id,
          created_at: stamp,
          updated_at: stamp,
        })
        .returning({ id: course_topic_orders.id });
      await setOrderMembers(tx, courseId, order!.id, userIds);
      return order!.id;
    });

    const [body] = await topicOrdersOut(courseId, orderId);
    return c.json(body, 201);
  })

  .patch(
    "/:course_id/topic-orders/:order_id",
    adminUser,
    validate("json", TopicOrderUpdate),
    async (c) => {
      const [courseId, orderId] = pathInts(c, "course_id", "order_id");
      const data = c.req.valid("json");
      const [existing] = await db
        .select({ id: course_topic_orders.id })
        .from(course_topic_orders)
        .where(and(eq(course_topic_orders.id, orderId), eq(course_topic_orders.course_id, courseId)));
      if (!existing) throw notFound("Topic order not found");
      if (data.topic_ids !== undefined) await checkTopicIds(courseId, data.topic_ids);
      const userIds = data.user_ids !== undefined ? await checkUserIds(data.user_ids) : undefined;

      await db.transaction(async (tx) => {
        await tx
          .update(course_topic_orders)
          .set({
            ...(data.name !== undefined ? { name: data.name } : {}),
            ...(data.topic_ids !== undefined ? { topic_ids: data.topic_ids } : {}),
            updated_at: now(),
          })
          .where(eq(course_topic_orders.id, orderId));
        if (userIds !== undefined) await setOrderMembers(tx, courseId, orderId, userIds);
      });

      const [body] = await topicOrdersOut(courseId, orderId);
      return c.json(body);
    },
  )

  .delete("/:course_id/topic-orders/:order_id", adminUser, async (c) => {
    const [courseId, orderId] = pathInts(c, "course_id", "order_id");
    const [gone] = await db
      .delete(course_topic_orders)
      .where(and(eq(course_topic_orders.id, orderId), eq(course_topic_orders.course_id, courseId)))
      .returning({ id: course_topic_orders.id });
    if (!gone) throw notFound("Topic order not found");
    return c.body(null, 204, NO_CONTENT);
  });
