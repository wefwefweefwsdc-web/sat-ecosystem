/**
 * How far a teacher has opened a course for a pupil — "Open up to N lessons", set for a whole
 * group (`group_course_links.unlocked_lesson_count`) and, wider, for one pupil of that group
 * (`group_student_unlocks`). Counted in published lessons along the pupil's walk (./topicOrder).
 *
 * The window does two things, and the two must not be confused:
 *
 *   - **It caps lessons** for a group pupil without a paid plan (the topic route). A group whose
 *     own count is 0 caps nothing — that is how it has always read — so a pupil's own count only
 *     widens a cap that a group already sets; it never adds a cap where there was none.
 *   - **It skips the 70% gate** (the course route), only in a course whose admin switched that on
 *     (`courses.window_skips_gate` — English yes, Math no): a topic inside the window opens even
 *     when the pupil is short of 70% on the homework before it. Here a pupil's own count counts on
 *     its own. Elsewhere the window only caps, and the 70% gate decides inside it.
 *
 * A pupil's own row counts only while the group is active, still links the course and still has
 * the pupil — the joins below — so unlinking a course or leaving a group drops it.
 *
 * Apart from the window, a teacher can open **one topic** for one pupil
 * (`group_student_topic_opens`) or for the whole group (`group_topic_opens`), both read by
 * `openedTopics`: its lessons are never capped and it skips the 70% gate, wherever it sits in the
 * walk. Same joins, same rule.
 */
import { and, eq, inArray } from "drizzle-orm";
import { db, schema } from "../../db/client";
import { pgErrorOf } from "../../lib/pgError";

const {
  courses,
  group_course_links,
  group_enrollments,
  group_student_topic_opens,
  group_student_unlocks,
  group_topic_opens,
  teacher_groups,
} = schema;

/** The homework score that opens the next topic by itself. */
export const PASS_PCT = 70;

/**
 * `group_student_unlocks` does not exist yet: its migration could not take its lock and will be
 * retried on the next deploy. Only that is forgiven — every other failure is a real one.
 */
export function unlocksTableMissing(err: unknown): boolean {
  return pgErrorOf(err)?.code === "42P01";
}

export interface TeacherWindow {
  /** The lesson cap the topic route applies, or null for none. */
  cap: number | null;
  /** How many lessons skip the 70% gate; 0 for none, and always 0 where the course keeps the gate. */
  open: number;
}

/**
 * Whether "Open up to" also skips the 70% gate in this course — the admin's switch in the course
 * editor. Off by default: the window caps lessons and a pupil still needs 70% on the homework
 * before. One topic opened by hand skips the gate either way.
 */
export async function windowSkipsGate(courseId: number): Promise<boolean> {
  const [row] = await db
    .select({ on: courses.window_skips_gate })
    .from(courses)
    .where(eq(courses.id, courseId))
    .limit(1);
  return row?.on ?? false;
}

/**
 * One pupil's own counts in one course, `groupId -> count`. Empty when the table is not there
 * yet: a migration that could not take its lock is retried on the next deploy, and until then
 * everybody simply follows their group.
 */
async function ownCounts(studentId: number, courseId: number, groupIds: number[]): Promise<Map<number, number>> {
  if (!groupIds.length) return new Map();
  try {
    const rows = await db
      .select({ group_id: group_student_unlocks.group_id, n: group_student_unlocks.unlocked_lesson_count })
      .from(group_student_unlocks)
      .where(
        and(
          eq(group_student_unlocks.student_id, studentId),
          eq(group_student_unlocks.course_id, courseId),
          inArray(group_student_unlocks.group_id, groupIds),
        ),
      );
    return new Map(rows.map((r) => [r.group_id, r.n]));
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
    return new Map();
  }
}

/** This pupil's window in this course, across every active group they are in that links it. */
export async function teacherWindow(userId: number, courseId: number): Promise<TeacherWindow> {
  const groups = await db
    .select({ group_id: group_course_links.group_id, n: group_course_links.unlocked_lesson_count })
    .from(group_course_links)
    .innerJoin(teacher_groups, eq(group_course_links.group_id, teacher_groups.id))
    .innerJoin(group_enrollments, eq(group_enrollments.group_id, teacher_groups.id))
    .where(
      and(
        eq(group_enrollments.student_id, userId),
        eq(group_enrollments.is_active, true),
        eq(group_course_links.course_id, courseId),
        eq(teacher_groups.is_active, true),
      ),
    );
  if (!groups.length) return { cap: null, open: 0 };

  const own = await ownCounts(userId, courseId, groups.map((g) => g.group_id));
  let capped = false;
  let widest = 0;
  for (const g of groups) {
    if (g.n > 0) capped = true;
    widest = Math.max(widest, g.n, own.get(g.group_id) ?? 0);
  }
  return { cap: capped ? widest : null, open: (await windowSkipsGate(courseId)) ? widest : 0 };
}

/**
 * The topics opened one by one in this course for this pupil or for a whole group of theirs, across
 * every active group they are in that links it. A table not there yet adds nothing.
 */
export async function openedTopics(userId: number, courseId: number): Promise<Set<number>> {
  const [mine, groups] = await Promise.all([pupilOpens(userId, courseId), groupWideOpens(userId, courseId)]);
  return new Set([...mine, ...groups]);
}

async function pupilOpens(userId: number, courseId: number): Promise<number[]> {
  try {
    const rows = await db
      .selectDistinct({ topic_id: group_student_topic_opens.topic_id })
      .from(group_student_topic_opens)
      .innerJoin(teacher_groups, eq(teacher_groups.id, group_student_topic_opens.group_id))
      .innerJoin(
        group_enrollments,
        and(
          eq(group_enrollments.group_id, group_student_topic_opens.group_id),
          eq(group_enrollments.student_id, group_student_topic_opens.student_id),
        ),
      )
      .innerJoin(
        group_course_links,
        and(
          eq(group_course_links.group_id, group_student_topic_opens.group_id),
          eq(group_course_links.course_id, group_student_topic_opens.course_id),
        ),
      )
      .where(
        and(
          eq(group_student_topic_opens.student_id, userId),
          eq(group_student_topic_opens.course_id, courseId),
          eq(group_enrollments.is_active, true),
          eq(teacher_groups.is_active, true),
        ),
      );
    return rows.map((r) => r.topic_id);
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
    return [];
  }
}

async function groupWideOpens(userId: number, courseId: number): Promise<number[]> {
  try {
    const rows = await db
      .selectDistinct({ topic_id: group_topic_opens.topic_id })
      .from(group_topic_opens)
      .innerJoin(teacher_groups, eq(teacher_groups.id, group_topic_opens.group_id))
      .innerJoin(group_enrollments, eq(group_enrollments.group_id, group_topic_opens.group_id))
      .innerJoin(
        group_course_links,
        and(
          eq(group_course_links.group_id, group_topic_opens.group_id),
          eq(group_course_links.course_id, group_topic_opens.course_id),
        ),
      )
      .where(
        and(
          eq(group_enrollments.student_id, userId),
          eq(group_enrollments.is_active, true),
          eq(group_topic_opens.course_id, courseId),
          eq(teacher_groups.is_active, true),
        ),
      );
    return rows.map((r) => r.topic_id);
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
    return [];
  }
}

/** The topics opened for the whole of one group in one course. Empty when the table is not there yet. */
export async function groupOpenedTopicIds(groupId: number, courseId: number): Promise<Set<number>> {
  try {
    const rows = await db
      .select({ topic_id: group_topic_opens.topic_id })
      .from(group_topic_opens)
      .where(and(eq(group_topic_opens.group_id, groupId), eq(group_topic_opens.course_id, courseId)));
    return new Set(rows.map((r) => r.topic_id));
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
    return new Set();
  }
}

/**
 * Every topic opened one by one in one group, `courseId -> (studentId -> topicIds)`, for the
 * teacher views. Empty when the table is not there yet.
 */
export async function groupTopicOpens(groupId: number): Promise<Map<number, Map<number, Set<number>>>> {
  const out = new Map<number, Map<number, Set<number>>>();
  try {
    const rows = await db
      .select({
        course_id: group_student_topic_opens.course_id,
        student_id: group_student_topic_opens.student_id,
        topic_id: group_student_topic_opens.topic_id,
      })
      .from(group_student_topic_opens)
      .where(eq(group_student_topic_opens.group_id, groupId));
    for (const r of rows) {
      const perCourse = out.get(r.course_id) ?? new Map<number, Set<number>>();
      const mine = perCourse.get(r.student_id) ?? new Set<number>();
      mine.add(r.topic_id);
      perCourse.set(r.student_id, mine);
      out.set(r.course_id, perCourse);
    }
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
  }
  return out;
}

/**
 * Every pupil's own count in one group, `courseId -> (studentId -> count)`, for the teacher views.
 * Empty when the table is not there yet.
 */
export async function groupOwnCounts(groupId: number): Promise<Map<number, Map<number, number>>> {
  const out = new Map<number, Map<number, number>>();
  try {
    const rows = await db
      .select({
        course_id: group_student_unlocks.course_id,
        student_id: group_student_unlocks.student_id,
        n: group_student_unlocks.unlocked_lesson_count,
      })
      .from(group_student_unlocks)
      .where(eq(group_student_unlocks.group_id, groupId));
    for (const r of rows) {
      const perCourse = out.get(r.course_id) ?? new Map<number, number>();
      perCourse.set(r.student_id, r.n);
      out.set(r.course_id, perCourse);
    }
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
    // No table yet: everybody follows the group.
  }
  return out;
}

/**
 * The homeworks a pupil is short on inside a window: for each topic the window reaches past the
 * first, the topic before it, when that topic has homework and the pupil's best is under 70%.
 * Exactly the topics whose 70% gate the window skipped — what a teacher wants to see highlighted.
 *
 * `topics` is the pupil's walk; `published` and `pool` count each topic's published lessons and
 * homework questions; `best` is the pupil's best completed homework % per topic.
 */
export function belowPass<T extends { id: number; title: string }>(
  topics: T[],
  published: Map<number, number>,
  pool: Map<number, number>,
  best: Map<number, number>,
  window: number,
): { topic_id: number; topic_title: string; best_pct: number | null }[] {
  const out: { topic_id: number; topic_title: string; best_pct: number | null }[] = [];
  let walked = 0;
  for (let i = 0; i < topics.length && walked < window; i++) {
    const prev = i > 0 ? topics[i - 1] : undefined;
    if (prev && (pool.get(prev.id) ?? 0) > 0) {
      const b = best.get(prev.id);
      if (b === undefined || b < PASS_PCT) {
        out.push({ topic_id: prev.id, topic_title: prev.title, best_pct: b === undefined ? null : Math.floor(b) });
      }
    }
    walked += published.get(topics[i]!.id) ?? 0;
  }
  return out;
}
