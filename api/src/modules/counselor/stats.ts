/**
 * The read model behind every counselor-class view.
 *
 * Three surfaces ask the same two questions — "what do these classes look like?" and "who is
 * in this class and how are they doing?" — and they must answer identically:
 *
 *   - `GET /counselor/classes` and `/classes/{id}/students`, the head counselor's own portal;
 *   - `GET /admin/counselors/{id}/classes` and `.../students`, the admin's view over someone
 *     else's classes.
 *
 * So the queries live here once rather than being written twice with a chance to drift. The
 * counts and orderings reproduce the Python (`backend/app/api/v1/endpoints/counselor.py`)
 * exactly; the three fields that did not exist there — `avg_latest_score`, `total_tests_taken`
 * and, per student, `mock_tests_completed` plus `courses` — are additive.
 *
 * Everything is batched: one query per fact for the whole set, never one per class or student.
 */
import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import type { ClassResponse, StudentCourseProgress, StudentStat } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { notFound } from "../../lib/errors";
import { pyRound } from "../../lib/scoring";
import { iso } from "../../lib/serialize";

const {
  counselor_class_members,
  counselor_classes,
  course_enrollments,
  course_topics,
  courses,
  lesson_completions,
  student_analytics,
  subscriptions,
  test_attempts,
  tests,
  topic_lessons,
  users,
} = schema;

/** Drizzle hands back `null`, not `undefined`, for the absent side of a left join. */
export type Analytics = typeof student_analytics.$inferSelect;
export type DbCounselorClass = typeof counselor_classes.$inferSelect;

/**
 * `_sub_active` — a subscription counts only if it exists, is not the free plan, and either
 * never expires or has not expired yet. `status` is not consulted at all, so a CANCELLED
 * premium subscription still opens the door until its expiry passes.
 */
export function subActive(
  sub: { plan: string; expires_at: string | null } | undefined,
  now: Date,
): boolean {
  if (!sub) return false;
  if (sub.plan === "FREE") return false;
  if (sub.expires_at && new Date(sub.expires_at) < now) return false;
  return true;
}

/**
 * `_productivity` (counselor.py:41-48) — a 0-100 blend weighted 35/25/25/15.
 *
 * `latest_score or 400` is Python truthiness, so a stored 0 counts as no score at all and
 * lands on the same floor as a 400. The three counters are NOT NULL in the table, so their
 * `or 0` guards never fire; they are kept because the column list, not this function, is
 * what would have to change for them to matter.
 */
export function productivity(sa: Analytics | null): number {
  if (!sa) return 0;
  const scorePct = Math.max(0, (((sa.latest_score || 400) - 400) / 1200) * 100);
  const testsPct = Math.min((sa.total_tests_taken || 0) / 10, 1) * 100;
  const timePct = Math.min((sa.total_study_time_minutes || 0) / 600, 1) * 100;
  const streakPct = Math.min((sa.current_streak_days || 0) / 30, 1) * 100;
  return pyRound(scorePct * 0.35 + testsPct * 0.25 + timePct * 0.25 + streakPct * 0.15);
}

/**
 * Every class route starts the same way: find the class by id *and* counselor, or 404. The
 * message is the Python one, and the class's own `is_active` is not consulted.
 */
export async function ownedClass(classId: number, counselorId: number) {
  const [cls] = await db
    .select()
    .from(counselor_classes)
    .where(and(eq(counselor_classes.id, classId), eq(counselor_classes.counselor_id, counselorId)))
    .limit(1);
  if (!cls) throw notFound("Class not found");
  return cls;
}

/** A counselor's classes, newest first — live ones only unless `includeInactive`. */
export async function listClassRows(
  counselorId: number,
  includeInactive = false,
): Promise<DbCounselorClass[]> {
  return db
    .select()
    .from(counselor_classes)
    .where(
      includeInactive
        ? eq(counselor_classes.counselor_id, counselorId)
        : and(
            eq(counselor_classes.counselor_id, counselorId),
            eq(counselor_classes.is_active, true),
          ),
    )
    .orderBy(desc(counselor_classes.created_at));
}

/**
 * The `ClassResponse` body for a set of class rows.
 *
 * Python ran the two member counts once per class; one grouped query per count gives the same
 * numbers, and a class with no members is simply absent from the result — which is what the
 * `or 0` on the Python side produced.
 */
export async function classSummaries(classes: DbCounselorClass[]): Promise<ClassResponse[]> {
  if (classes.length === 0) return [];
  const ids = classes.map((cls) => cls.id);
  const now = new Date().toISOString();

  const totals = await db
    .select({ class_id: counselor_class_members.class_id, n: sql<number>`count(*)::int` })
    .from(counselor_class_members)
    .where(inArray(counselor_class_members.class_id, ids))
    .groupBy(counselor_class_members.class_id);

  const actives = await db
    .select({ class_id: counselor_class_members.class_id, n: sql<number>`count(*)::int` })
    .from(counselor_class_members)
    .innerJoin(subscriptions, eq(subscriptions.user_id, counselor_class_members.student_id))
    .where(
      and(
        inArray(counselor_class_members.class_id, ids),
        ne(subscriptions.plan, "FREE"),
        or(isNull(subscriptions.expires_at), gt(subscriptions.expires_at, now)),
      ),
    )
    .groupBy(counselor_class_members.class_id);

  // `avg` ignores NULLs, so a member who has never sat a test does not drag the mean down to
  // zero — the class average is over the members who actually have a score.
  const scores = await db
    .select({
      class_id: counselor_class_members.class_id,
      avg_latest: sql<number | null>`avg(${student_analytics.latest_score})::float8`,
      total_tests: sql<number>`coalesce(sum(${student_analytics.total_tests_taken}), 0)::int`,
    })
    .from(counselor_class_members)
    .innerJoin(
      student_analytics,
      eq(student_analytics.user_id, counselor_class_members.student_id),
    )
    .where(inArray(counselor_class_members.class_id, ids))
    .groupBy(counselor_class_members.class_id);

  const totalBy = new Map(totals.map((r) => [r.class_id, r.n]));
  const activeBy = new Map(actives.map((r) => [r.class_id, r.n]));
  const scoreBy = new Map(scores.map((r) => [r.class_id, r]));

  return classes.map((cls) => {
    const s = scoreBy.get(cls.id);
    return {
      id: cls.id,
      name: cls.name,
      description: cls.description,
      join_code: cls.join_code,
      is_active: cls.is_active,
      member_count: totalBy.get(cls.id) ?? 0,
      active_member_count: activeBy.get(cls.id) ?? 0,
      avg_latest_score: s?.avg_latest == null ? null : pyRound(Number(s.avg_latest)),
      total_tests_taken: s?.total_tests ?? 0,
      created_at: iso(cls.created_at)!,
    };
  });
}

/**
 * The `StudentStat` roster for one class, ordered exactly as the Python was: SQL by
 * `joined_at DESC`, then a stable re-sort by productivity, so students on the same score stay
 * newest-first.
 */
export async function classRoster(classId: number): Promise<StudentStat[]> {
  const now = new Date();
  const rows = await db
    .select({
      member: counselor_class_members,
      user: users,
      sub: subscriptions,
      sa: student_analytics,
    })
    .from(counselor_class_members)
    .innerJoin(users, eq(users.id, counselor_class_members.student_id))
    .leftJoin(subscriptions, eq(subscriptions.user_id, users.id))
    .leftJoin(student_analytics, eq(student_analytics.user_id, users.id))
    .where(eq(counselor_class_members.class_id, classId))
    .orderBy(desc(counselor_class_members.joined_at));

  if (rows.length === 0) return [];
  const studentIds = rows.map((r) => r.user.id);

  // "Mock tests solved": distinct tests with a completed attempt that belong to the mock course
  // — the same pair of conditions the admin mock-results page uses. Distinct, because sitting
  // one mock twice is still one mock solved.
  const mocks = await db
    .select({ user_id: test_attempts.user_id, n: sql<number>`count(DISTINCT ${test_attempts.test_id})::int` })
    .from(test_attempts)
    .innerJoin(tests, eq(tests.id, test_attempts.test_id))
    .where(
      and(
        inArray(test_attempts.user_id, studentIds),
        eq(test_attempts.status, "COMPLETED"),
        eq(tests.in_mock_course, true),
      ),
    )
    .groupBy(test_attempts.user_id);
  const mockBy = new Map(mocks.map((r) => [r.user_id, r.n]));

  const courseRows = await courseProgress(studentIds);

  const body: StudentStat[] = rows.map(({ member, user, sub, sa }) => ({
    student_id: user.id,
    full_name: user.full_name,
    email: user.email,
    phone: user.phone,
    avatar_url: user.avatar_url,
    subscription_active: subActive(sub ?? undefined, now),
    subscription_expires_at: sub ? iso(sub.expires_at) : null,
    tests_taken: sa ? sa.total_tests_taken : 0,
    latest_score: sa ? sa.latest_score : null,
    highest_score: sa ? sa.highest_score : null,
    average_score: sa ? sa.average_score : null,
    study_time_minutes: sa ? sa.total_study_time_minutes : 0,
    current_streak: sa ? sa.current_streak_days : 0,
    last_activity: sa ? iso(sa.last_activity_date) : null,
    productivity_score: productivity(sa),
    mock_tests_completed: mockBy.get(user.id) ?? 0,
    courses: courseRows.get(user.id) ?? [],
    joined_at: iso(member.joined_at)!,
  }));

  body.sort((a, b) => b.productivity_score - a.productivity_score);
  return body;
}

/**
 * Per-student course progress for a whole roster in three queries: the enrollments, the
 * published lesson count of each course involved, and the completions inside those courses.
 * Batched the same way `computeGroupAnalytics` batches the teacher dashboard.
 */
async function courseProgress(
  studentIds: number[],
): Promise<Map<number, StudentCourseProgress[]>> {
  const out = new Map<number, StudentCourseProgress[]>();
  if (studentIds.length === 0) return out;

  const enrolled = await db
    .select({
      user_id: course_enrollments.user_id,
      course_id: courses.id,
      course_title: courses.title,
      is_book_course: courses.is_book_course,
      is_mock_course: courses.is_mock_course,
    })
    .from(course_enrollments)
    .innerJoin(courses, eq(courses.id, course_enrollments.course_id))
    .where(inArray(course_enrollments.user_id, studentIds))
    .orderBy(asc(courses.order_index), asc(courses.id));
  if (enrolled.length === 0) return out;

  const courseIds = [...new Set(enrolled.map((r) => r.course_id))];

  const totals = await db
    .select({ course_id: course_topics.course_id, n: sql<number>`count(*)::int` })
    .from(topic_lessons)
    .innerJoin(course_topics, eq(course_topics.id, topic_lessons.topic_id))
    .where(
      and(inArray(course_topics.course_id, courseIds), eq(topic_lessons.is_published, true)),
    )
    .groupBy(course_topics.course_id);
  const totalBy = new Map(totals.map((r) => [r.course_id, r.n]));

  const done = await db
    .select({
      user_id: lesson_completions.user_id,
      course_id: course_topics.course_id,
      n: sql<number>`count(*)::int`,
    })
    .from(lesson_completions)
    .innerJoin(topic_lessons, eq(topic_lessons.id, lesson_completions.lesson_id))
    .innerJoin(course_topics, eq(course_topics.id, topic_lessons.topic_id))
    .where(
      and(
        inArray(lesson_completions.user_id, studentIds),
        inArray(course_topics.course_id, courseIds),
      ),
    )
    .groupBy(lesson_completions.user_id, course_topics.course_id);
  const doneBy = new Map(done.map((r) => [`${r.user_id}:${r.course_id}`, r.n]));

  for (const row of enrolled) {
    const list = out.get(row.user_id) ?? [];
    list.push({
      course_id: row.course_id,
      course_title: row.course_title,
      is_book_course: row.is_book_course,
      is_mock_course: row.is_mock_course,
      lessons_completed: doneBy.get(`${row.user_id}:${row.course_id}`) ?? 0,
      total_lessons: totalBy.get(row.course_id) ?? 0,
    });
    out.set(row.user_id, list);
  }
  return out;
}
