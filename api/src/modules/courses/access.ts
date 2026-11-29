/**
 * Who can open what in a course: the paywall, the 70% gate between topics, and a teacher's
 * "Open up to N lessons". Shared by the course routes (./routes.ts) and the unit-test gate
 * (./unitTests.ts), so a unit test opens exactly when the lesson it follows opens.
 *
 * Two rules, kept apart because the API has always kept them apart:
 *
 *   - **Topics** (`courseWalk`, what GET /courses/:id answers): past the free first topic a paid
 *     plan or an enrollment is needed; after that a topic opens when the homework of the topic
 *     before it is at 70%, or when a teacher opened it.
 *   - **Lessons inside a topic** (`openLessonIds`, the same rule GET /courses/:id/topics/:id
 *     applies): one free lesson without access; a group pupil without a paid plan is capped at
 *     the group's window, counted in published lessons along the pupil's walk.
 */
import { and, eq, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { opensEveryLesson } from "../../lib/offlineTeacher";
import { LESSON_ORDER, TOPIC_ORDER, applyTopicOrder, topicOrderFor, type DbTopic } from "./topicOrder";
import { PASS_PCT, openedTopics, teacherWindow } from "./teacherWindow";

const {
  course_enrollments,
  course_topics,
  group_course_links,
  group_enrollments,
  homework_attempts,
  homework_pool,
  subscriptions,
  topic_lessons,
} = schema;

/** One free topic before the paywall — and one free lesson inside a topic. Same constant. */
export const FREE_LESSONS_COUNT = 1;

/**
 * `_is_enrolled` — a direct course enrollment, or membership of any active teacher group
 * that has the course linked. The group fallback is what lets a teacher's class reach a
 * course nobody enrolled them into one by one.
 */
export async function isEnrolled(userId: number, courseId: number): Promise<boolean> {
  const direct = await db.query.course_enrollments.findFirst({
    where: and(
      eq(course_enrollments.user_id, userId),
      eq(course_enrollments.course_id, courseId),
    ),
  });
  if (direct) return true;

  const [viaGroup] = await db
    .select({ id: group_enrollments.id })
    .from(group_enrollments)
    .innerJoin(group_course_links, eq(group_course_links.group_id, group_enrollments.group_id))
    .where(
      and(
        eq(group_enrollments.student_id, userId),
        eq(group_enrollments.is_active, true),
        eq(group_course_links.course_id, courseId),
      ),
    )
    .limit(1);
  return !!viaGroup;
}

/**
 * An active paid subscription — what the student actually bought, as opposed to a row an
 * admin put in `course_enrollments`.
 *
 * Until now every gate in this file asked only `isEnrolled`, and enrollment is admin-only
 * (POST /:course_id/enroll). Nothing grants it on payment, so somebody who had just paid for
 * Standard or Pro saw exactly the same one free topic as somebody who had paid nothing, with
 * a button offering to sell them the plan they already owned. Both paid tiers are sold as
 * "barcha video kurslar", so both open every published course here.
 *
 * `subscriptions.user_id` is unique, so this can only ever match one row. A null `expires_at`
 * means the grant never expires, not that it has run out — the same reading as
 * modules/content/routes.ts and modules/tests/service.ts, where this predicate was already
 * written twice before this one.
 */
export async function hasPaidPlan(userId: number): Promise<boolean> {
  const sub = await db.query.subscriptions.findFirst({
    where: and(
      eq(subscriptions.user_id, userId),
      eq(subscriptions.status, "ACTIVE"),
      ne(subscriptions.plan, "FREE"),
    ),
  });
  if (!sub) return false;
  return sub.expires_at === null || new Date(sub.expires_at).getTime() > Date.now();
}

/** Published lessons only — what a group's "Open up to N lessons" counts. */
export async function countPublishedLessons(topicIds: number[]): Promise<Map<number, number>> {
  if (!topicIds.length) return new Map();
  const rows = await db
    .select({ topic_id: topic_lessons.topic_id, n: sql<number>`count(*)::int` })
    .from(topic_lessons)
    .where(and(inArray(topic_lessons.topic_id, topicIds), eq(topic_lessons.is_published, true)))
    .groupBy(topic_lessons.topic_id);
  return new Map(rows.map((r) => [r.topic_id, r.n]));
}

export async function countPool(topicIds: number[]): Promise<Map<number, number>> {
  if (!topicIds.length) return new Map();
  const rows = await db
    .select({ topic_id: homework_pool.topic_id, n: sql<number>`count(*)::int` })
    .from(homework_pool)
    .where(inArray(homework_pool.topic_id, topicIds))
    .groupBy(homework_pool.topic_id);
  return new Map(rows.map((r) => [r.topic_id, r.n]));
}

export interface TopicGate {
  isAccessible: boolean;
  isPaywallLocked: boolean;
  /** Open only because the teacher opened it: the 70% gate would have kept it shut. */
  openedBelowPass: boolean;
  /** Best homework percentage on this topic, unrounded; undefined for none (or ungated). */
  best: number | undefined;
}

export interface CourseWalk {
  /** An admin or an offline teacher (lib/offlineTeacher.ts): no paywall, no 70%. */
  ungated: boolean;
  enrolled: boolean;
  /** Enrolled or on a paid plan: past the free first topic. */
  unlocked: boolean;
  /** The topics in the order this user walks them. */
  topics: DbTopic[];
  poolCount: Map<number, number>;
  gates: Map<number, TopicGate>;
}

interface Viewer {
  id: number;
  role: Parameters<typeof opensEveryLesson>[0];
}

/** The topic gates of GET /courses/:id, for one user. */
export async function courseWalk(user: Viewer, courseId: number): Promise<CourseWalk> {
  const ungated = opensEveryLesson(user.role);
  const enrolled = ungated || (await isEnrolled(user.id, courseId));
  // A paid plan opens the course too. `enrolled ||` short-circuits, so an admin or an
  // enrolled student never pays for the extra query.
  const unlocked = enrolled || (await hasPaidPlan(user.id));

  // A pupil an admin put in a custom order walks the topics in that order — the list, the
  // free first topic and the 70% gate below all follow it. An admin edits the course, so an
  // admin always sees the real `order_index` order.
  const defaultOrder = await db
    .select()
    .from(course_topics)
    .where(eq(course_topics.course_id, courseId))
    .orderBy(...TOPIC_ORDER);
  const topics =
    user.role === "ADMIN"
      ? defaultOrder
      : applyTopicOrder(defaultOrder, await topicOrderFor(user.id, courseId));
  const topicIds = topics.map((t) => t.id);
  const poolCount = await countPool(topicIds);

  // Best homework percentage per topic, for the 70% gate below. Skipped for whoever is never
  // gated.
  const bestHw = new Map<number, number>();
  if (topicIds.length && !ungated) {
    const attempts = await db
      .select({
        topic_id: homework_attempts.topic_id,
        score_correct: homework_attempts.score_correct,
        score_total: homework_attempts.score_total,
      })
      .from(homework_attempts)
      .where(
        and(
          eq(homework_attempts.user_id, user.id),
          inArray(homework_attempts.topic_id, topicIds),
          isNotNull(homework_attempts.completed_at),
        ),
      );
    for (const a of attempts) {
      if (a.score_total && a.score_total > 0) {
        const pct = ((a.score_correct ?? 0) / a.score_total) * 100;
        const best = bestHw.get(a.topic_id);
        if (best === undefined || pct > best) bestHw.set(a.topic_id, pct);
      }
    }
  }

  // A teacher's "Open up to N lessons" — for the group, or wider for this pupil alone — opens
  // those lessons outright: a topic whose first lesson falls inside the window does not also
  // wait on 70% on the homework before it. Counted along the same walk, over published
  // lessons, as the topic route's lock.
  const openedByTeacher = new Set<number>();
  if (!ungated && enrolled && topicIds.length) {
    const { open } = await teacherWindow(user.id, courseId);
    if (open > 0) {
      const published = await countPublishedLessons(topicIds);
      let walked = 0;
      for (const t of topics) {
        if (walked < open) openedByTeacher.add(t.id);
        walked += published.get(t.id) ?? 0;
      }
    }
    // A topic opened for this pupil alone, wherever it sits in the walk.
    for (const id of await openedTopics(user.id, courseId)) openedByTeacher.add(id);
  }

  const gates = new Map<number, TopicGate>();
  topics.forEach((topic, idx) => {
    let isAccessible: boolean;
    let isPaywallLocked = false;
    let openedBelowPass = false;
    if (ungated) {
      isAccessible = true;
    } else if (idx >= FREE_LESSONS_COUNT && !unlocked) {
      // Past the free preview, a paid plan or an enrollment is the price of entry.
      isAccessible = false;
      isPaywallLocked = true;
    } else if (idx === 0) {
      isAccessible = true;
    } else {
      const prev = topics[idx - 1]!;
      const prevHasHw = (poolCount.get(prev.id) ?? 0) > 0;
      const passed = !prevHasHw || (bestHw.get(prev.id) ?? 0) >= PASS_PCT;
      isAccessible = passed || openedByTeacher.has(topic.id);
      openedBelowPass = !passed && isAccessible;
    }
    gates.set(topic.id, { isAccessible, isPaywallLocked, openedBelowPass, best: bestHw.get(topic.id) });
  });

  return { ungated, enrolled, unlocked, topics, poolCount, gates };
}

/**
 * The published lessons of the course this user can open, by the lesson rule of
 * GET /courses/:id/topics/:id (which keeps its own per-topic copy of it, for one topic):
 * without access only the first lesson of a topic; a group pupil without a paid plan up to the
 * window, counted along the walk, except inside a topic a teacher opened for them.
 *
 * Says nothing about the topic gate — pair it with `courseWalk(...).gates`.
 */
export async function openLessonIds(user: Viewer, courseId: number, walk: CourseWalk): Promise<Set<number>> {
  const topicIds = walk.topics.map((t) => t.id);
  if (!topicIds.length) return new Set();
  const lessons = await db
    .select({ id: topic_lessons.id, topic_id: topic_lessons.topic_id })
    .from(topic_lessons)
    .where(and(inArray(topic_lessons.topic_id, topicIds), eq(topic_lessons.is_published, true)))
    .orderBy(...LESSON_ORDER);
  if (walk.ungated) return new Set(lessons.map((l) => l.id));

  // The topic route asks for a paid plan even when enrolled: a paid plan is the whole course and
  // is never capped by a group's window.
  const windowCap =
    walk.enrolled && !(await hasPaidPlan(user.id)) ? (await teacherWindow(user.id, courseId)).cap : null;
  const opened = windowCap !== null ? await openedTopics(user.id, courseId) : new Set<number>();

  const byTopic = new Map<number, number[]>();
  for (const l of lessons) {
    const list = byTopic.get(l.topic_id) ?? [];
    list.push(l.id);
    byTopic.set(l.topic_id, list);
  }

  const open = new Set<number>();
  let preceding = 0;
  for (const topic of walk.topics) {
    const ids = byTopic.get(topic.id) ?? [];
    const cap = opened.has(topic.id) ? null : windowCap;
    ids.forEach((id, idx) => {
      const locked = cap !== null ? preceding + idx + 1 > cap : !walk.unlocked && idx >= FREE_LESSONS_COUNT;
      if (!locked) open.add(id);
    });
    preceding += ids.length;
  }
  return open;
}
