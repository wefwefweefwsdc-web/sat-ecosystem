/**
 * The order a pupil walks a course's topics in, shared by the course routes (what a pupil sees and
 * which lessons a group's allowance opens) and the teacher routes (what a teacher is shown about
 * that same allowance). One definition, so the two sides cannot drift apart again.
 *
 * Three layers, first match wins:
 *   1. an order an admin put this pupil in by name (`course_topic_order_students`);
 *   2. the order connected to a group the pupil is in (`course_topic_order_groups`) — the group
 *      with the largest unlocked-lesson allowance for the course, which is the same group whose
 *      allowance `GET /courses/:id/topics/:id` applies, so the window and the order agree;
 *   3. the course's own order: `order_index`, then `id`.
 *
 * The `id` tie-break matters. Topics and lessons created from the editor used to start at
 * `order_index` 0, so most courses hold ties, and Postgres returns tied rows in no promised order.
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "../../db/client";

const { course_topic_order_students, course_topic_orders, course_topics, topic_lessons } = schema;

export type DbTopic = typeof course_topics.$inferSelect;

/** The course's own topic order, ties broken by id. */
export const TOPIC_ORDER = [asc(course_topics.order_index), asc(course_topics.id)] as const;
/** A topic's own lesson order, ties broken by id. */
export const LESSON_ORDER = [asc(topic_lessons.order_index), asc(topic_lessons.id)] as const;

/**
 * The custom order for this pupil in this course, or null for the course's own order.
 *
 * Only a group that still uses the course counts — linked, or the group's legacy `course_id` —
 * because that is the list the admin's "Custom topic order" panel shows. A connection left behind
 * by an unlinked group would otherwise go on steering pupils with no way to see or undo it there.
 *
 * Wrapped in a try: on a deploy where the tables do not exist yet, everybody simply gets the
 * default order rather than a 500.
 */
export async function topicOrderFor(userId: number, courseId: number): Promise<number[] | null> {
  try {
    const [row] = await db
      .select({ topic_ids: course_topic_orders.topic_ids })
      .from(course_topic_order_students)
      .innerJoin(
        course_topic_orders,
        eq(course_topic_orders.id, course_topic_order_students.order_id),
      )
      .where(
        and(
          eq(course_topic_order_students.user_id, userId),
          eq(course_topic_order_students.course_id, courseId),
        ),
      )
      .limit(1);
    if (row) return row.topic_ids;
    const [groupOrder] = await db.execute(sql`SELECT o.topic_ids FROM course_topic_order_groups og
      JOIN course_topic_orders o ON o.id = og.order_id
      JOIN group_enrollments e ON e.group_id = og.group_id AND e.student_id = ${userId} AND e.is_active
      JOIN teacher_groups g ON g.id = og.group_id AND g.is_active
      LEFT JOIN group_course_links gc ON gc.group_id = og.group_id AND gc.course_id = og.course_id
      WHERE og.course_id = ${courseId} AND (gc.id IS NOT NULL OR g.course_id = og.course_id)
      ORDER BY COALESCE(gc.unlocked_lesson_count, 0) DESC, og.group_id ASC LIMIT 1`);
    return (groupOrder?.topic_ids as number[] | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * The custom orders that apply to many pupils of one course at once, for the progress views:
 * user id -> topic ids, with the same precedence as `topicOrderFor`. A pupil missing from the map
 * is on the course's own order.
 */
export async function topicOrdersForCourse(courseId: number): Promise<Map<number, number[]>> {
  const out = new Map<number, number[]>();
  try {
    const rows = await db
      .select({
        user_id: course_topic_order_students.user_id,
        topic_ids: course_topic_orders.topic_ids,
      })
      .from(course_topic_order_students)
      .innerJoin(
        course_topic_orders,
        eq(course_topic_orders.id, course_topic_order_students.order_id),
      )
      .where(eq(course_topic_order_students.course_id, courseId));
    for (const r of rows) out.set(r.user_id, r.topic_ids);
    const groupRows = await db.execute(sql`SELECT e.student_id, o.topic_ids FROM course_topic_order_groups og
      JOIN course_topic_orders o ON o.id = og.order_id
      JOIN group_enrollments e ON e.group_id = og.group_id AND e.is_active
      JOIN teacher_groups g ON g.id = og.group_id AND g.is_active
      LEFT JOIN group_course_links gc ON gc.group_id = og.group_id AND gc.course_id = og.course_id
      WHERE og.course_id = ${courseId} AND (gc.id IS NOT NULL OR g.course_id = og.course_id)
      ORDER BY e.student_id, COALESCE(gc.unlocked_lesson_count, 0) DESC, og.group_id ASC`);
    for (const r of groupRows) {
      const id = Number(r.student_id);
      if (!out.has(id)) out.set(id, r.topic_ids as number[]);
    }
  } catch {
    // No table yet on a first deploy: everybody is on the default order.
  }
  return out;
}

/**
 * The orders that apply to the pupils of one group, for that group's teacher views:
 * `courseId -> (userId -> topic ids)`. A pupil's own order wins; otherwise the order connected to
 * this group. (A pupil in two groups with different orders sees the one of the group with the
 * larger allowance; the teacher of the other group is shown their own group's order.)
 */
export async function topicOrdersForGroup(
  groupId: number,
  courseIds: number[],
  userIds: number[],
): Promise<Map<number, Map<number, number[]>>> {
  const out = new Map<number, Map<number, number[]>>();
  if (!courseIds.length) return out;
  try {
    const groupRows = await db.execute(sql`SELECT og.course_id, o.topic_ids FROM course_topic_order_groups og
      JOIN course_topic_orders o ON o.id = og.order_id
      WHERE og.group_id = ${groupId} AND og.course_id IN ${courseIds}`);
    const groupOrder = new Map<number, number[]>();
    for (const r of groupRows) groupOrder.set(Number(r.course_id), r.topic_ids as number[]);

    const own = userIds.length
      ? await db
          .select({
            user_id: course_topic_order_students.user_id,
            course_id: course_topic_order_students.course_id,
            topic_ids: course_topic_orders.topic_ids,
          })
          .from(course_topic_order_students)
          .innerJoin(
            course_topic_orders,
            eq(course_topic_orders.id, course_topic_order_students.order_id),
          )
          .where(
            and(
              inArray(course_topic_order_students.course_id, courseIds),
              inArray(course_topic_order_students.user_id, userIds),
            ),
          )
      : [];

    for (const courseId of courseIds) {
      const perUser = new Map<number, number[]>();
      const fallback = groupOrder.get(courseId);
      if (fallback) for (const uid of userIds) perUser.set(uid, fallback);
      for (const r of own) if (r.course_id === courseId) perUser.set(r.user_id, r.topic_ids);
      out.set(courseId, perUser);
    }
  } catch {
    // No table yet on a first deploy: everybody is on the default order.
  }
  return out;
}

/** The order connected to one group for one course, or null for the course's own order. */
export async function groupTopicOrder(groupId: number, courseId: number): Promise<number[] | null> {
  try {
    const [row] = await db.execute(sql`SELECT o.topic_ids FROM course_topic_order_groups og
      JOIN course_topic_orders o ON o.id = og.order_id
      WHERE og.group_id = ${groupId} AND og.course_id = ${courseId}`);
    return (row?.topic_ids as number[] | undefined) ?? null;
  } catch {
    return null;
  }
}

/**
 * `topics` (already in the course's own order) rearranged by a stored order: the listed ids first,
 * in the stored sequence, then every topic the order does not mention, in their default place.
 * A topic added to the course after the order was saved therefore still appears — at the end —
 * and an id whose topic was since deleted is simply skipped.
 */
export function applyTopicOrder<T extends { id: number }>(topics: T[], order: number[] | null): T[] {
  if (!order?.length) return topics;
  const byId = new Map(topics.map((t) => [t.id, t]));
  const out: T[] = [];
  const placed = new Set<number>();
  for (const id of order) {
    const topic = byId.get(id);
    if (!topic || placed.has(id)) continue;
    out.push(topic);
    placed.add(id);
  }
  for (const topic of topics) if (!placed.has(topic.id)) out.push(topic);
  return out;
}

/** The course's topics as this pupil walks them: their custom order, or the course's own. */
export async function orderedTopicsFor(userId: number, courseId: number): Promise<DbTopic[]> {
  const topics = await db
    .select()
    .from(course_topics)
    .where(eq(course_topics.course_id, courseId))
    .orderBy(...TOPIC_ORDER);
  return applyTopicOrder(topics, await topicOrderFor(userId, courseId));
}
