/**
 * Port of backend/app/api/v1/endpoints/teacher.py.
 *
 * That file's router carries no prefix; it spells every path out in full, so the teacher's own
 * routes live under `/teacher/*`, the admin's under `/admin/*`, and the single route a learner
 * may call sits at `/groups/my`. This module is mounted at the API root for that reason.
 *
 * Four routes under `/teacher/*` are guarded by `AdminUser`, not `TeacherOrAdmin`: adding and
 * removing a student, and linking and unlinking a course. A teacher gets 403 on their own
 * group there. That is the Python file's own shape and it is reproduced, not tidied.
 *
 * Three behaviours are worth naming before the routes below rely on them:
 *
 *   - **`is_admin` is not uniform.** `_get_group_or_403` takes an `is_admin` flag that skips the
 *     ownership check, and seven routes never pass it — so an admin reading, patching or
 *     deleting *someone else's* group through `/teacher/groups/{id}` is refused with "Not your
 *     group" even though `/admin/groups` lists it. Three routes compute the flag from the
 *     caller's role, and the four `AdminUser` ones hard-code `True`.
 *
 *   - **A no-op PATCH writes nothing.** SQLAlchemy's `_collect_update_commands` compares each
 *     assigned attribute against the loaded value and drops the ones that did not move, so a
 *     PATCH that re-sends what is already stored emits no UPDATE at all and never fires the
 *     `onupdate` that bumps `updated_at`. `changedOnly` below is that comparison; the JSON
 *     `schedule_days` list compares by value, because that is what `==` does to a Python list.
 *
 *   - **`course_title` goes stale on PATCH.** `_get_group_or_403` loads `group.course` before
 *     the patch is applied, and assigning `course_id` does not reload the relationship, so the
 *     response pairs the *new* `course_id` with the *old* course's title. The GET that follows
 *     is correct; only the PATCH response lies.
 *
 * Deliberate Python behaviours reproduced in the student route at the bottom of this file are
 * documented over it.
 */
import { Hono, type Context } from "hono";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, sql } from "drizzle-orm";
import type {
  AdminGroupOut,
  CourseLessonOut,
  CourseLinkProgressOut,
  GroupCourseLinkOut,
  GroupCourseStudentsOut,
  GroupHomeworkTopicsResponse,
  GroupLessonOut,
  GroupOut,
  GroupStudentUnlockOut,
  GroupSummaryOut,
  HomeworkScoreOut,
  MockTestOut,
  MyGroupOut,
  StudentAnalyticsOut,
  StudentOut,
} from "@sat/contracts";
import {
  AddStudentRequest,
  AssignTestRequest,
  GroupCourseLinkCreate,
  GroupCourseLinkUpdate,
  GroupCreate,
  GroupLessonCreate,
  GroupLessonUpdate,
  GroupListQuery,
  GroupStudentUnlockUpdate,
  GroupUpdate,
  WeeklyQuery,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import {
  groupStudentIds,
  homeworkQuestionStats,
  homeworkTopicSummaries,
  topicHeader,
} from "../courses/homeworkStats";
import { ApiError, badRequest, forbidden, notFound } from "../../lib/errors";
import { pyRound1 } from "../../lib/scoring";
import { definedOnly, iso } from "../../lib/serialize";
import { pathInt, pathInts, pathIntsAndJson, validate } from "../../lib/validation";
import { activeUser, adminUser, getUser, staffUser, type AuthEnv } from "../../middleware/auth";
import { groupScope, weeklyRating } from "../analytics/weekly";
import { folderOf, loadMockFolders } from "../tests/mockFolders";
import { mockScores, mockSittings, noTime, predictScore, timeSpent, type MockSitting } from "./analyticsExtras";
import {
  LESSON_ORDER,
  TOPIC_ORDER,
  applyTopicOrder,
  groupTopicOrder,
  topicOrdersForGroup,
} from "../courses/topicOrder";
import {
  belowPass,
  groupOpenedTopicIds,
  groupOwnCounts,
  groupTopicOpens,
  unlocksTableMissing,
  windowSkipsGate,
} from "../courses/teacherWindow";

const {
  course_enrollments,
  course_topics,
  courses,
  group_course_links,
  group_enrollments,
  group_lessons,
  group_student_topic_opens,
  group_student_unlocks,
  group_test_access,
  group_topic_opens,
  homework_attempts,
  homework_pool,
  lesson_completions,
  teacher_groups,
  test_attempts,
  tests,
  topic_lessons,
  user_test_access,
  users,
} = schema;

type Group = typeof teacher_groups.$inferSelect;
type Lesson = typeof group_lessons.$inferSelect;
type Enrollment = typeof group_enrollments.$inferSelect;
type Topic = typeof course_topics.$inferSelect;
type TopicLesson = typeof topic_lessons.$inferSelect;

export const teacherRoutes = new Hono<AuthEnv>();

/** A 204 carries no body, but FastAPI still labels the empty response as JSON. */
const NO_CONTENT = { "content-type": "application/json" } as const;

// ---------------------------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------------------------

/** `_DAY_MAP` — Python's `date.weekday()` numbering, Monday first. */
const DAY_MAP: Record<string, number> = {
  monday: 0,
  tuesday: 1,
  wednesday: 2,
  thursday: 3,
  friday: 4,
  saturday: 5,
  sunday: 6,
};

/** The local calendar date of a `Date`, which is what `date.today()` and `Date` columns hold. */
function localDate(d: Date): string {
  const month = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${d.getFullYear()}-${month}-${day}`;
}

/**
 * `date.today()` — the *server's* date, not UTC's. FastAPI and this process run on the same
 * host, so reading the local components is the same answer both would give.
 */
function today(): string {
  return localDate(new Date());
}

/**
 * `_lesson_dates_between` — every date in `[start, end]` falling on one of `days`.
 *
 * Unknown day names are skipped rather than rejected, so `["blursday"]` simply produces no
 * lessons. The cursor sits at local noon so a daylight-saving jump can never push `setDate`
 * back onto the day it just left.
 */
function lessonDatesBetween(start: string, end: string, days: string[]): string[] {
  const wanted = new Set<number>();
  for (const name of days) {
    const n = DAY_MAP[name.toLowerCase()];
    if (n !== undefined) wanted.add(n);
  }
  const [sy, sm, sd] = start.split("-").map(Number) as [number, number, number];
  const [ey, em, ed] = end.split("-").map(Number) as [number, number, number];
  const cur = new Date(sy, sm - 1, sd, 12);
  const last = new Date(ey, em - 1, ed, 12);
  const out: string[] = [];
  while (cur.getTime() <= last.getTime()) {
    // JS counts from Sunday, Python from Monday.
    if (wanted.has((cur.getDay() + 6) % 7)) out.push(localDate(cur));
    cur.setDate(cur.getDate() + 1);
  }
  return out;
}

/**
 * `_get_group_or_403`. The 404 comes first, so a teacher probing ids learns which groups exist
 * before learning they are not theirs — Python's order, kept.
 *
 * Python eager-loads the lessons, the enrolments with their students and the course here even
 * when the caller reads none of them; the loaders below are called only where the data is
 * actually used, which is invisible on the wire.
 */
async function getGroupOr403(groupId: number, teacherId: number, isAdmin = false): Promise<Group> {
  const [group] = await db
    .select()
    .from(teacher_groups)
    .where(eq(teacher_groups.id, groupId))
    .limit(1);
  if (!group) throw notFound("Group not found");
  if (!isAdmin && group.teacher_id !== teacherId) throw forbidden("Not your group");
  return group;
}

/**
 * The `GroupOut` body, assembled once. The four routes that predate archiving each build this
 * literal inline — a faithful port of four separate Python blocks — and are left that way so
 * their individual quirks stay visible; archive and restore, which are new, share this.
 *
 * `teacher_name` is the *caller's* name, not the owner's. That is the Python route's own
 * behaviour (see the note above `GET /teacher/groups/{id}`), so an admin archiving somebody
 * else's group reads their own name back. Nothing teacher-facing binds this response.
 */
async function groupOut(group: Group, me: { full_name: string | null }): Promise<GroupOut> {
  const lessons = await lessonsOf(group.id);
  const enrolments = await enrollmentsOf(group.id);
  return {
    id: group.id,
    name: group.name,
    description: group.description,
    sat_exam_date: group.sat_exam_date,
    schedule_days: (group.schedule_days as string[] | null) ?? null,
    lessons_per_week: group.lessons_per_week,
    unlocked_lesson_count: group.unlocked_lesson_count,
    is_active: group.is_active,
    archived_at: iso(group.archived_at),
    course_id: group.course_id,
    course_title: await courseTitleOf(group.course_id),
    teacher_name: me.full_name,
    student_count: enrolments.filter((e) => e.is_active).length,
    lessons: lessons.map(lessonOut),
    created_at: iso(group.created_at)!,
  };
}

/** `TeacherGroup.lessons` — the relationship carries `order_by="GroupLesson.lesson_order"`. */
function lessonsOf(groupId: number): Promise<Lesson[]> {
  return db
    .select()
    .from(group_lessons)
    .where(eq(group_lessons.group_id, groupId))
    .orderBy(asc(group_lessons.lesson_order));
}

/**
 * `TeacherGroup.enrollments` — no `order_by` on the relationship, so `selectinload` fires a bare
 * `WHERE group_id IN (…)` and the order is whatever Postgres returns. The inactive rows come
 * back too: every caller filters them in Python, after the load.
 */
function enrollmentsOf(groupId: number): Promise<Enrollment[]> {
  return db.select().from(group_enrollments).where(eq(group_enrollments.group_id, groupId));
}

/** `TeacherGroup.course` — a nullable many-to-one, so a missing `course_id` is simply null. */
async function courseTitleOf(courseId: number | null): Promise<string | null> {
  if (courseId === null) return null;
  const [row] = await db
    .select({ title: courses.title })
    .from(courses)
    .where(eq(courses.id, courseId))
    .limit(1);
  return row?.title ?? null;
}

/** `LessonOut.model_validate` — the group-lesson row as Pydantic renders it. */
function lessonOut(l: Lesson): GroupLessonOut {
  return {
    id: l.id,
    name: l.name,
    lesson_order: l.lesson_order,
    scheduled_date: l.scheduled_date,
    is_conducted: l.is_conducted,
    is_unlocked: l.is_unlocked,
    notes: l.notes,
    created_at: iso(l.created_at)!,
  };
}

/** `TypeEngine.compare_values`, which is `x == y` — deep for a JSON list, identity-free. */
function sameValue(a: unknown, b: unknown): boolean {
  return a === b || JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * `_collect_update_commands`: of the attributes the PATCH assigned, only the ones that actually
 * differ from the loaded row reach the UPDATE. An empty result means no statement at all, which
 * is why every caller below guards the `db.update` behind `Object.keys(...).length > 0`.
 */
function changedOnly(patch: Record<string, unknown>, row: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!sameValue(value, row[key])) out[key] = value;
  }
  return out;
}

/**
 * A fixed-width key for a Postgres timestamp, so `>` on two of them orders the instants.
 * `iso()` already normalises to UTC and pads the fraction to six digits; all that is missing is
 * a fraction on the whole-second values, whose `Z` would otherwise sort above a `.`.
 */
function stampKey(value: string): string {
  const t = iso(value)!.slice(0, -1);
  return t.includes(".") ? t : `${t}.000000`;
}

/** `max()` over a list of Postgres timestamps, keeping the first of equal instants. */
function latest(times: readonly string[]): string | null {
  let best: string | null = null;
  for (const t of times) {
    if (best === null || stampKey(t) > stampKey(best)) best = t;
  }
  return best;
}

const pairKey = (userId: number, otherId: number) => `${userId}:${otherId}`;

// ---------------------------------------------------------------------------------------------
// Teacher: group CRUD
// ---------------------------------------------------------------------------------------------

/**
 * POST /teacher/groups — create a group and, when both a schedule and an exam date are given,
 * the lessons between today and that date.
 *
 * An empty `schedule_days` list is falsy in Python, so `[]` creates the group and no lessons.
 * The generated names are `Lesson 1…N` and the orders `1…N`; `(group_id, lesson_order)` is
 * unique, but nothing else has written to this group yet so the pair cannot collide.
 *
 * Python flushes the group to learn its id, then flushes the lessons — an explicit flush, so a
 * failure there is loud and the group must not survive it. One transaction gives both.
 */
teacherRoutes.post("/teacher/groups", staffUser, validate("json", GroupCreate), async (c) => {
  const me = getUser(c);
  const data = c.req.valid("json");

  const group = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(teacher_groups)
      .values({
        teacher_id: me.id,
        course_id: data.course_id,
        name: data.name,
        description: data.description,
        sat_exam_date: data.sat_exam_date,
        schedule_days: data.schedule_days,
        lessons_per_week: data.lessons_per_week,
      })
      .returning();

    if (data.schedule_days && data.schedule_days.length > 0 && data.sat_exam_date) {
      const dates = lessonDatesBetween(today(), data.sat_exam_date, data.schedule_days);
      if (dates.length > 0) {
        await tx.insert(group_lessons).values(
          dates.map((d, i) => ({
            group_id: row!.id,
            name: `Lesson ${i + 1}`,
            lesson_order: i + 1,
            scheduled_date: d,
          })),
        );
      }
    }
    return row!;
  });

  const lessons = await lessonsOf(group.id);
  const body: GroupOut = {
    id: group.id,
    name: group.name,
    description: group.description,
    sat_exam_date: group.sat_exam_date,
    schedule_days: (group.schedule_days as string[] | null) ?? null,
    lessons_per_week: group.lessons_per_week,
    unlocked_lesson_count: group.unlocked_lesson_count,
    is_active: group.is_active,
    archived_at: iso(group.archived_at),
    course_id: group.course_id,
    // `db.refresh` reloads the course here, so this one is the real title, not the stale one.
    course_title: await courseTitleOf(group.course_id),
    teacher_name: me.full_name,
    // `len(group.enrollments)` on a group that was created a statement ago: always zero.
    student_count: 0,
    lessons: lessons.map(lessonOut),
    created_at: iso(group.created_at)!,
  };
  return c.json(body, 201);
});

/** GET /teacher/groups — the caller's own groups, newest first, without their lesson lists. */
teacherRoutes.get(
  "/teacher/groups",
  staffUser,
  validate("query", GroupListQuery),
  async (c) => {
  const me = getUser(c);
  const { include_archived } = c.req.valid("query");

  const groups = await db
    .select()
    .from(teacher_groups)
    .where(
      include_archived
        ? eq(teacher_groups.teacher_id, me.id)
        : and(
            eq(teacher_groups.teacher_id, me.id),
            isNull(teacher_groups.archived_at),
          ),
    )
    .orderBy(desc(teacher_groups.created_at));
  if (groups.length === 0) return c.json([] as GroupSummaryOut[]);

  const ids = groups.map((g) => g.id);
  const lessons = await db
    .select()
    .from(group_lessons)
    .where(inArray(group_lessons.group_id, ids))
    .orderBy(asc(group_lessons.lesson_order));
  const enrolments = await db
    .select()
    .from(group_enrollments)
    .where(inArray(group_enrollments.group_id, ids));
  const courseIds = [
    ...new Set(groups.map((g) => g.course_id).filter((v): v is number => v !== null)),
  ];
  const courseRows = courseIds.length
    ? await db
        .select({ id: courses.id, title: courses.title })
        .from(courses)
        .where(inArray(courses.id, courseIds))
    : [];
  const titleById = new Map(courseRows.map((r) => [r.id, r.title]));

  const day = today();
  const body: GroupSummaryOut[] = groups.map((g) => {
    // A `date` column round-trips as `YYYY-MM-DD`, so `>=` and `min` are string comparisons.
    const future = lessons
      .filter((l) => l.group_id === g.id && l.scheduled_date !== null && l.scheduled_date >= day)
      .map((l) => l.scheduled_date!);
    return {
      id: g.id,
      name: g.name,
      description: g.description,
      sat_exam_date: g.sat_exam_date,
      schedule_days: (g.schedule_days as string[] | null) ?? null,
      lessons_per_week: g.lessons_per_week,
      unlocked_lesson_count: g.unlocked_lesson_count,
      is_active: g.is_active,
      archived_at: iso(g.archived_at),
      course_id: g.course_id,
      course_title: g.course_id === null ? null : (titleById.get(g.course_id) ?? null),
      student_count: enrolments.filter((e) => e.group_id === g.id && e.is_active).length,
      next_lesson_date: future.length ? future.reduce((a, b) => (b < a ? b : a)) : null,
      created_at: iso(g.created_at)!,
    };
  });
  return c.json(body);
  },
);

/**
 * GET /teacher/groups/{group_id} — one group in full.
 *
 * `is_admin` is not passed, so an admin reading another teacher's group is refused; and
 * `teacher_name` is the *caller's* name, not the owner's, which only agrees with itself.
 */
teacherRoutes.get("/teacher/groups/:group_id", staffUser, async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  const group = await getGroupOr403(groupId, me.id);

  const lessons = await lessonsOf(group.id);
  const enrolments = await enrollmentsOf(group.id);
  const body: GroupOut = {
    id: group.id,
    name: group.name,
    description: group.description,
    sat_exam_date: group.sat_exam_date,
    schedule_days: (group.schedule_days as string[] | null) ?? null,
    lessons_per_week: group.lessons_per_week,
    unlocked_lesson_count: group.unlocked_lesson_count,
    is_active: group.is_active,
    archived_at: iso(group.archived_at),
    course_id: group.course_id,
    course_title: await courseTitleOf(group.course_id),
    teacher_name: me.full_name,
    student_count: enrolments.filter((e) => e.is_active).length,
    lessons: lessons.map(lessonOut),
    created_at: iso(group.created_at)!,
  };
  return c.json(body);
});

/**
 * PATCH /teacher/groups/{group_id} — a bare `setattr` over `exclude_unset`, so an explicit
 * `null` on one of the five NOT NULL columns is an integrity error at flush, which surfaces as
 * a plain-text 500. The route does not defend against it and neither does this port.
 */
teacherRoutes.patch("/teacher/groups/:group_id", staffUser, async (c) => {
  const me = getUser(c);
  const [[groupId], data] = await pathIntsAndJson(c, ["group_id"], GroupUpdate);
  let group = await getGroupOr403(groupId, me.id);
  // Read before the patch, exactly like the relationship Python loaded before it — this is the
  // stale title the response is about to pair with a possibly different `course_id`.
  const courseTitleBefore = await courseTitleOf(group.course_id);

  const patch = definedOnly(data as Record<string, unknown>);
  const changed = changedOnly(patch, group as unknown as Record<string, unknown>);
  if (Object.keys(changed).length > 0) {
    const [updated] = await db
      .update(teacher_groups)
      .set({ ...changed, updated_at: new Date().toISOString() })
      .where(eq(teacher_groups.id, group.id))
      .returning();
    group = updated!;
  }

  const lessons = await lessonsOf(group.id);
  const enrolments = await enrollmentsOf(group.id);
  const body: GroupOut = {
    id: group.id,
    name: group.name,
    description: group.description,
    sat_exam_date: group.sat_exam_date,
    schedule_days: (group.schedule_days as string[] | null) ?? null,
    lessons_per_week: group.lessons_per_week,
    unlocked_lesson_count: group.unlocked_lesson_count,
    is_active: group.is_active,
    archived_at: iso(group.archived_at),
    course_id: group.course_id,
    course_title: courseTitleBefore,
    teacher_name: me.full_name,
    student_count: enrolments.filter((e) => e.is_active).length,
    lessons: lessons.map(lessonOut),
    created_at: iso(group.created_at)!,
  };
  return c.json(body);
});

/** DELETE /teacher/groups/{group_id} — a soft delete; the lessons and enrolments all survive. */
teacherRoutes.delete("/teacher/groups/:group_id", staffUser, async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  const group = await getGroupOr403(groupId, me.id);

  // Already inactive: SQLAlchemy would emit no UPDATE, so neither does this.
  if (group.is_active) {
    await db
      .update(teacher_groups)
      .set({ is_active: false, updated_at: new Date().toISOString() })
      .where(eq(teacher_groups.id, group.id));
  }
  return c.body(null, 204, NO_CONTENT);
});

/**
 * POST /teacher/groups/{group_id}/archive — what teachers actually asked for when they asked
 * for a delete button. The group leaves every list; its lessons, roster, enrolments, test
 * grants and course links are all untouched, and `restore` below puts it back exactly.
 *
 * `is_active` is deliberately left alone. It already means "paused", a group a student still
 * belongs to, and it is what DELETE has always set — so reusing it would have hidden every
 * historically deleted group from students on a mobile build we cannot patch.
 *
 * Visibility only: an archived group's students keep their course and mock-exam access. Taking
 * that away can strand somebody mid-term and is a separate decision.
 *
 * The `isAdmin` third argument is the difference between this and DELETE, which 403s an admin
 * on another teacher's group — the admin console needs to archive anybody's.
 */
teacherRoutes.post("/teacher/groups/:group_id/archive", staffUser, async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  let group = await getGroupOr403(groupId, me.id, me.role === "ADMIN");

  // Idempotent, and the *first* archive timestamp is the one that survives a second click.
  if (group.archived_at === null) {
    const now = new Date().toISOString();
    const [updated] = await db
      .update(teacher_groups)
      .set({ archived_at: now, updated_at: now })
      .where(eq(teacher_groups.id, group.id))
      .returning();
    group = updated!;
  }
  return c.json(await groupOut(group, me));
});

/** POST /teacher/groups/{group_id}/restore — the exact inverse, equally idempotent. */
teacherRoutes.post("/teacher/groups/:group_id/restore", staffUser, async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  let group = await getGroupOr403(groupId, me.id, me.role === "ADMIN");

  if (group.archived_at !== null) {
    const [updated] = await db
      .update(teacher_groups)
      .set({ archived_at: null, updated_at: new Date().toISOString() })
      .where(eq(teacher_groups.id, group.id))
      .returning();
    group = updated!;
  }
  return c.json(await groupOut(group, me));
});

// ---------------------------------------------------------------------------------------------
// Teacher: the course-lesson picker
// ---------------------------------------------------------------------------------------------

/**
 * GET /teacher/groups/{group_id}/course-lessons — every published lesson of the group's legacy
 * single course, flattened and numbered from 1. A group with no `course_id` answers `[]`.
 * Numbered along the topic order connected to the group, when there is one: that is the order
 * its pupils walk, so lesson 5 here is lesson 5 for them.
 */
teacherRoutes.get("/teacher/groups/:group_id/course-lessons", staffUser, async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  const group = await getGroupOr403(groupId, me.id);
  if (group.course_id === null) return c.json([] as CourseLessonOut[]);

  const topics = applyTopicOrder(
    await db
      .select()
      .from(course_topics)
      .where(eq(course_topics.course_id, group.course_id))
      .orderBy(...TOPIC_ORDER),
    await groupTopicOrder(group.id, group.course_id),
  );
  if (topics.length === 0) return c.json([] as CourseLessonOut[]);

  const lessons = await db
    .select()
    .from(topic_lessons)
    .where(
      inArray(
        topic_lessons.topic_id,
        topics.map((t) => t.id),
      ),
    )
    .orderBy(...LESSON_ORDER);

  const body: CourseLessonOut[] = [];
  for (const topic of topics) {
    for (const lesson of lessons.filter((l) => l.topic_id === topic.id)) {
      if (!lesson.is_published) continue;
      body.push({
        position: body.length + 1,
        topic_id: topic.id,
        topic_title: topic.title,
        lesson_id: lesson.id,
        lesson_title: lesson.title,
      });
    }
  }
  return c.json(body);
});

// ---------------------------------------------------------------------------------------------
// Teacher: lessons
// ---------------------------------------------------------------------------------------------

/**
 * POST /teacher/groups/{group_id}/lessons — one lesson, at the order the caller names.
 *
 * `(group_id, lesson_order)` is unique and nothing checks it first, so re-using an order is a
 * plain-text 500 rather than a 400. That is the Python answer.
 */
teacherRoutes.post("/teacher/groups/:group_id/lessons", staffUser, async (c) => {
  const me = getUser(c);
  const [[groupId], data] = await pathIntsAndJson(c, ["group_id"], GroupLessonCreate);
  const group = await getGroupOr403(groupId, me.id);

  const [lesson] = await db
    .insert(group_lessons)
    .values({
      group_id: group.id,
      name: data.name,
      lesson_order: data.lesson_order,
      scheduled_date: data.scheduled_date,
      notes: data.notes,
    })
    .returning();
  return c.json(lessonOut(lesson!), 201);
});

/**
 * PATCH /teacher/groups/{group_id}/lessons/{lesson_id} — edit a lesson, and on unlocking it,
 * enrol the group's active students into the group's legacy course.
 *
 * The enrolment sweep keys off what the *request* asked for, not off what changed, so
 * re-sending `is_unlocked: true` on an already-unlocked lesson runs it again — harmlessly, since
 * each student is checked before being inserted. It is an explicit flush in Python, so the
 * lesson UPDATE and the N inserts stand or fall together.
 */
teacherRoutes.patch("/teacher/groups/:group_id/lessons/:lesson_id", staffUser, async (c) => {
  const me = getUser(c);
  const [[groupId, lessonId], data] = await pathIntsAndJson(
    c,
    ["group_id", "lesson_id"],
    GroupLessonUpdate,
  );
  const group = await getGroupOr403(groupId, me.id);

  const lessons = await lessonsOf(group.id);
  const lesson = lessons.find((l) => l.id === lessonId);
  if (!lesson) throw notFound("Lesson not found in this group");

  const patch = definedOnly(data as Record<string, unknown>);
  const changed = changedOnly(patch, lesson as unknown as Record<string, unknown>);
  const unlocking = patch.is_unlocked === true && group.course_id !== null;

  const updated = await db.transaction(async (tx) => {
    let row = lesson;
    if (Object.keys(changed).length > 0) {
      const [r] = await tx
        .update(group_lessons)
        .set({ ...changed, updated_at: new Date().toISOString() })
        .where(eq(group_lessons.id, lesson.id))
        .returning();
      row = r!;
    }
    if (unlocking) {
      const courseId = group.course_id!;
      for (const e of await tx
        .select()
        .from(group_enrollments)
        .where(eq(group_enrollments.group_id, group.id))) {
        if (!e.is_active) continue;
        const [existing] = await tx
          .select()
          .from(course_enrollments)
          .where(
            and(
              eq(course_enrollments.user_id, e.student_id),
              eq(course_enrollments.course_id, courseId),
            ),
          )
          .limit(1);
        if (!existing) {
          await tx.insert(course_enrollments).values({ user_id: e.student_id, course_id: courseId });
        }
      }
    }
    return row;
  });
  return c.json(lessonOut(updated));
});

/** DELETE /teacher/groups/{group_id}/lessons/{lesson_id} — a real delete, not a flag. */
teacherRoutes.delete("/teacher/groups/:group_id/lessons/:lesson_id", staffUser, async (c) => {
  const me = getUser(c);
  const [groupId, lessonId] = pathInts(c, "group_id", "lesson_id");
  const group = await getGroupOr403(groupId, me.id);

  const lessons = await lessonsOf(group.id);
  const lesson = lessons.find((l) => l.id === lessonId);
  if (!lesson) throw notFound("Lesson not found in this group");

  await db.delete(group_lessons).where(eq(group_lessons.id, lesson.id));
  return c.body(null, 204, NO_CONTENT);
});

// ---------------------------------------------------------------------------------------------
// Teacher: students
// ---------------------------------------------------------------------------------------------

/**
 * GET /teacher/groups/{group_id}/students — the active roster.
 *
 * One of the three routes that computes `is_admin`, so here an admin *may* read another
 * teacher's roster even though the GET on the group itself refuses.
 */
teacherRoutes.get("/teacher/groups/:group_id/students", staffUser, async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  const group = await getGroupOr403(groupId, me.id, me.role === "ADMIN");

  const enrolments = await enrollmentsOf(group.id);
  const studentIds = [...new Set(enrolments.map((e) => e.student_id))];
  const studentRows = studentIds.length
    ? await db.select().from(users).where(inArray(users.id, studentIds))
    : [];
  const byId = new Map(studentRows.map((s) => [s.id, s]));

  const body: StudentOut[] = [];
  for (const e of enrolments) {
    if (!e.is_active) continue;
    const s = byId.get(e.student_id)!;
    body.push({
      id: s.id,
      full_name: s.full_name,
      email: s.email,
      is_active: e.is_active,
      // The *enrolment* row's clock here; `GET /admin/students` uses the user's instead.
      enrolled_at: iso(e.created_at)!,
    });
  }
  return c.json(body);
});

/**
 * POST /teacher/groups/{group_id}/students — admin-only, despite the `/teacher` prefix.
 *
 * A previously removed student is reactivated rather than re-inserted. Either way the student
 * is then enrolled into every course linked to the group, and — only when the group still uses
 * the legacy single course *and* has unlocked at least one lesson of it, and that course is not
 * already one of the links — into that one too.
 *
 * The response is not read back: `is_active` is the literal `True` and `enrolled_at` is the
 * wall clock, not the row's `created_at`.
 */
teacherRoutes.post("/teacher/groups/:group_id/students", adminUser, async (c) => {
  const me = getUser(c);
  const [[groupId], data] = await pathIntsAndJson(c, ["group_id"], AddStudentRequest);
  const group = await getGroupOr403(groupId, me.id, true);
  const enrolments = await enrollmentsOf(group.id);

  const [student] = await db.select().from(users).where(eq(users.id, data.user_id)).limit(1);
  if (!student) throw notFound("No student found with that ID");
  if (student.role !== "STUDENT") throw badRequest("User is not a student");

  const existing = enrolments.find((e) => e.student_id === student.id);
  if (existing?.is_active) {
    throw badRequest(`${student.full_name || student.email} is already in this group`);
  }

  await db.transaction(async (tx) => {
    if (existing) {
      await tx
        .update(group_enrollments)
        .set({ is_active: true, updated_at: new Date().toISOString() })
        .where(eq(group_enrollments.id, existing.id));
    } else {
      await tx.insert(group_enrollments).values({ group_id: group.id, student_id: student.id });
    }

    const linked = await tx
      .select({ course_id: group_course_links.course_id })
      .from(group_course_links)
      .where(eq(group_course_links.group_id, group.id));
    const linkedIds = linked.map((r) => r.course_id);

    const enrolInto = async (courseId: number) => {
      const [already] = await tx
        .select()
        .from(course_enrollments)
        .where(
          and(
            eq(course_enrollments.user_id, student.id),
            eq(course_enrollments.course_id, courseId),
          ),
        )
        .limit(1);
      if (!already) {
        await tx.insert(course_enrollments).values({ user_id: student.id, course_id: courseId });
      }
    };

    for (const cid of linkedIds) await enrolInto(cid);
    if (
      group.course_id !== null &&
      group.unlocked_lesson_count > 0 &&
      !linkedIds.includes(group.course_id)
    ) {
      await enrolInto(group.course_id);
    }
  });

  const body: StudentOut = {
    id: student.id,
    full_name: student.full_name,
    email: student.email,
    is_active: true,
    enrolled_at: iso(new Date())!,
  };
  return c.json(body, 201);
});

/**
 * DELETE /teacher/groups/{group_id}/students/{student_id} — admin-only, and a real delete: the
 * enrolment row goes, so re-adding the student later starts a fresh `created_at`. The course
 * enrolments the group gave go with it (`dropGroupEnrollments`), or the pupil kept the course.
 */
teacherRoutes.delete("/teacher/groups/:group_id/students/:student_id", adminUser, async (c) => {
  const me = getUser(c);
  const [groupId, studentId] = pathInts(c, "group_id", "student_id");
  const group = await getGroupOr403(groupId, me.id, true);

  const enrolments = await enrollmentsOf(group.id);
  const enrolment = enrolments.find((e) => e.student_id === studentId && e.is_active);
  if (!enrolment) throw notFound("Student not in this group");

  await db.transaction(async (tx) => {
    await tx.delete(group_enrollments).where(eq(group_enrollments.id, enrolment.id));
    const linked = await tx
      .select({ course_id: group_course_links.course_id })
      .from(group_course_links)
      .where(eq(group_course_links.group_id, group.id));
    const courseIds = linked.map((r) => r.course_id);
    if (group.course_id !== null) courseIds.push(group.course_id);
    await dropGroupEnrollments(tx, studentId, courseIds);
  });
  return c.body(null, 204, NO_CONTENT);
});

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Takes back the course enrolments a group gave a pupil who has just left it. Joining writes a
 * course_enrollments row per linked course, and that row opens the whole course by itself, so a
 * pupil removed from the group kept everything. Only rows a group made go (an admin's enroll sets
 * `enrolled_by_admin_id`), and only for courses no other active group of the pupil still gives
 * them — through a link or the legacy single course.
 */
async function dropGroupEnrollments(tx: Tx, studentId: number, courseIds: number[]): Promise<void> {
  const ids = [...new Set(courseIds)];
  if (!ids.length) return;
  const stillLinked = await tx
    .selectDistinct({ course_id: group_course_links.course_id })
    .from(group_course_links)
    .innerJoin(group_enrollments, eq(group_enrollments.group_id, group_course_links.group_id))
    .where(
      and(
        eq(group_enrollments.student_id, studentId),
        eq(group_enrollments.is_active, true),
        inArray(group_course_links.course_id, ids),
      ),
    );
  const stillLegacy = await tx
    .selectDistinct({ course_id: teacher_groups.course_id })
    .from(teacher_groups)
    .innerJoin(group_enrollments, eq(group_enrollments.group_id, teacher_groups.id))
    .where(
      and(
        eq(group_enrollments.student_id, studentId),
        eq(group_enrollments.is_active, true),
        inArray(teacher_groups.course_id, ids),
      ),
    );
  const kept = new Set([...stillLinked, ...stillLegacy].map((r) => r.course_id));
  const gone = ids.filter((id) => !kept.has(id));
  if (!gone.length) return;
  await tx
    .delete(course_enrollments)
    .where(
      and(
        eq(course_enrollments.user_id, studentId),
        inArray(course_enrollments.course_id, gone),
        isNull(course_enrollments.enrolled_by_admin_id),
      ),
    );
}

// ---------------------------------------------------------------------------------------------
// Student
// ---------------------------------------------------------------------------------------------

/**
 * GET /groups/my — every group the current student is actively enrolled in.
 *
 * `selectinload` on three relationships becomes two round trips: the enrolments with their
 * group, teacher and course joined in, then the unlocked lessons of the groups that came
 * back. The teacher and the group are both NOT NULL foreign keys, so an inner join drops
 * nothing; the course is nullable and is joined on the left.
 *
 * Python behaviours reproduced deliberately rather than "fixed":
 *   - The enrolment query has no ORDER BY, so the order of the groups is whatever Postgres
 *     hands back — in practice the order the rows were written. The port pins that to
 *     `group_enrollments.id`, which is the same order for a small table and, unlike a seq
 *     scan, stays that way once rows are updated.
 *   - `is_active` is checked on the enrolment only. A student stays in a group that has been
 *     deactivated, because `TeacherGroup.is_active` is never looked at here.
 *   - Lessons come from a relationship ordered by `lesson_order` alone, then are filtered in
 *     Python to the unlocked ones. `(group_id, lesson_order)` is unique, so nothing is left
 *     to tie-break and filtering in SQL gives the same list.
 *   - `unlocked_lesson_count` is the column on the group, not the length of `lessons`. The two
 *     disagree whenever a lesson was unlocked by hand.
 */
teacherRoutes.get("/groups/my", activeUser, async (c) => {
  const me = getUser(c);

  const rows = await db
    .select({
      group: teacher_groups,
      teacher_name: users.full_name,
      course_title: courses.title,
    })
    .from(group_enrollments)
    .innerJoin(teacher_groups, eq(teacher_groups.id, group_enrollments.group_id))
    .innerJoin(users, eq(users.id, teacher_groups.teacher_id))
    .leftJoin(courses, eq(courses.id, teacher_groups.course_id))
    .where(
      and(
        eq(group_enrollments.student_id, me.id),
        eq(group_enrollments.is_active, true),
        // The one filter with no escape hatch. A student has no business seeing a group their
        // teacher has put away, and the enrolment row stays so restore returns them intact.
        isNull(teacher_groups.archived_at),
      ),
    )
    .orderBy(asc(group_enrollments.id));

  const groupIds = [...new Set(rows.map((r) => r.group.id))];
  const lessons = groupIds.length
    ? await db
        .select()
        .from(group_lessons)
        .where(
          and(inArray(group_lessons.group_id, groupIds), eq(group_lessons.is_unlocked, true)),
        )
        .orderBy(asc(group_lessons.lesson_order))
    : [];

  const byGroup = new Map<number, GroupLessonOut[]>();
  for (const l of lessons) {
    const list = byGroup.get(l.group_id) ?? [];
    list.push(lessonOut(l));
    byGroup.set(l.group_id, list);
  }

  const body: MyGroupOut[] = rows.map(({ group: g, teacher_name, course_title }) => ({
    id: g.id,
    name: g.name,
    description: g.description,
    sat_exam_date: g.sat_exam_date,
    schedule_days: (g.schedule_days as string[] | null) ?? null,
    lessons_per_week: g.lessons_per_week,
    unlocked_lesson_count: g.unlocked_lesson_count,
    course_id: g.course_id,
    course_title: g.course_id === null ? null : course_title,
    teacher_name,
    lessons: byGroup.get(g.id) ?? [],
  }));
  return c.json(body);
});

// ---------------------------------------------------------------------------------------------
// Admin: groups and students
// ---------------------------------------------------------------------------------------------

/**
 * GET /admin/groups — every group in the system, its owner spelled out.
 *
 * No ORDER BY: Python does not ask for one, so neither does this. Joining the teacher in would
 * be tidier and would change the plan, and with it the order the rows arrive in.
 */
teacherRoutes.get("/admin/groups", adminUser, validate("query", GroupListQuery), async (c) => {
  const { include_archived } = c.req.valid("query");
  const groups = include_archived
    ? await db.select().from(teacher_groups)
    : await db.select().from(teacher_groups).where(isNull(teacher_groups.archived_at));
  if (groups.length === 0) return c.json([] as AdminGroupOut[]);

  const ids = groups.map((g) => g.id);
  const enrolments = await db
    .select()
    .from(group_enrollments)
    .where(inArray(group_enrollments.group_id, ids));
  const teacherRows = await db
    .select({ id: users.id, full_name: users.full_name, email: users.email })
    .from(users)
    .where(
      inArray(users.id, [...new Set(groups.map((g) => g.teacher_id))]),
    );
  const teacherById = new Map(teacherRows.map((t) => [t.id, t]));
  const courseIds = [
    ...new Set(groups.map((g) => g.course_id).filter((v): v is number => v !== null)),
  ];
  const courseRows = courseIds.length
    ? await db
        .select({ id: courses.id, title: courses.title })
        .from(courses)
        .where(inArray(courses.id, courseIds))
    : [];
  const titleById = new Map(courseRows.map((r) => [r.id, r.title]));

  const body: AdminGroupOut[] = groups.map((g) => {
    const teacher = teacherById.get(g.teacher_id);
    return {
      id: g.id,
      name: g.name,
      description: g.description,
      teacher_id: g.teacher_id,
      teacher_name: teacher ? teacher.full_name : null,
      teacher_email: teacher ? teacher.email : null,
      course_id: g.course_id,
      course_title: g.course_id === null ? null : (titleById.get(g.course_id) ?? null),
      student_count: enrolments.filter((e) => e.group_id === g.id && e.is_active).length,
      sat_exam_date: g.sat_exam_date,
      schedule_days: (g.schedule_days as string[] | null) ?? null,
      is_active: g.is_active,
      archived_at: iso(g.archived_at),
    };
  });
  return c.json(body);
});

/**
 * GET /admin/students — every student, for the "add to group" picker.
 *
 * `enrolled_at` is the *user's* `created_at` here: the same field name as on the group roster,
 * a different clock. Postgres sorts NULL names last, which is what `ORDER BY full_name` does.
 */
teacherRoutes.get("/admin/students", adminUser, async (c) => {
  const students = await db
    .select()
    .from(users)
    .where(eq(users.role, "STUDENT"))
    .orderBy(asc(users.full_name));

  const body: StudentOut[] = students.map((s) => ({
    id: s.id,
    full_name: s.full_name,
    email: s.email,
    is_active: s.is_active,
    enrolled_at: iso(s.created_at)!,
  }));
  return c.json(body);
});

// ---------------------------------------------------------------------------------------------
// Admin: test access
// ---------------------------------------------------------------------------------------------

/** GET /admin/groups/{group_id}/tests — the tests a group can reach. An unknown group is `[]`. */
teacherRoutes.get("/admin/groups/:group_id/tests", adminUser, async (c) => {
  const groupId = pathInt(c, "group_id");
  const rows = await db
    .select({
      id: tests.id,
      title: tests.title,
      is_mock: tests.is_mock,
      mock_code: tests.mock_code,
    })
    .from(tests)
    .innerJoin(group_test_access, eq(group_test_access.test_id, tests.id))
    .where(eq(group_test_access.group_id, groupId))
    .orderBy(asc(tests.title));
  return c.json(rows as MockTestOut[]);
});

/**
 * POST /admin/groups/{group_id}/tests — grant a group access to a test.
 *
 * Both answers are 201, including the idempotent one: the route is declared `status_code=201`
 * and returning a plain dict does not change that.
 */
teacherRoutes.post("/admin/groups/:group_id/tests", adminUser, async (c) => {
  const [[groupId], data] = await pathIntsAndJson(c, ["group_id"], AssignTestRequest);

  const [group] = await db
    .select({ id: teacher_groups.id })
    .from(teacher_groups)
    .where(eq(teacher_groups.id, groupId))
    .limit(1);
  if (!group) throw notFound("Group not found");
  const [test] = await db.select({ id: tests.id }).from(tests).where(eq(tests.id, data.test_id)).limit(1);
  if (!test) throw notFound("Test not found");

  const [existing] = await db
    .select({ id: group_test_access.id })
    .from(group_test_access)
    .where(
      and(eq(group_test_access.group_id, groupId), eq(group_test_access.test_id, data.test_id)),
    )
    .limit(1);
  if (existing) return c.json({ detail: "Already assigned" }, 201);

  await db.insert(group_test_access).values({ group_id: groupId, test_id: data.test_id });
  return c.json({ detail: "Assigned" }, 201);
});

/** DELETE /admin/groups/{group_id}/tests/{test_id} — 200 with a body, not the usual 204. */
teacherRoutes.delete("/admin/groups/:group_id/tests/:test_id", adminUser, async (c) => {
  const [groupId, testId] = pathInts(c, "group_id", "test_id");
  const [access] = await db
    .select({ id: group_test_access.id })
    .from(group_test_access)
    .where(and(eq(group_test_access.group_id, groupId), eq(group_test_access.test_id, testId)))
    .limit(1);
  if (!access) throw notFound("Assignment not found");

  await db.delete(group_test_access).where(eq(group_test_access.id, access.id));
  return c.json({ detail: "Removed" });
});

/** POST /admin/users/{user_id}/tests — the same grant, aimed at one user instead of a group. */
teacherRoutes.post("/admin/users/:user_id/tests", adminUser, async (c) => {
  const [[userId], data] = await pathIntsAndJson(c, ["user_id"], AssignTestRequest);

  const [user] = await db.select({ id: users.id }).from(users).where(eq(users.id, userId)).limit(1);
  if (!user) throw notFound("User not found");
  const [test] = await db.select({ id: tests.id }).from(tests).where(eq(tests.id, data.test_id)).limit(1);
  if (!test) throw notFound("Test not found");

  const [existing] = await db
    .select({ id: user_test_access.id })
    .from(user_test_access)
    .where(and(eq(user_test_access.user_id, userId), eq(user_test_access.test_id, data.test_id)))
    .limit(1);
  if (existing) return c.json({ detail: "Already assigned" }, 201);

  await db.insert(user_test_access).values({ user_id: userId, test_id: data.test_id });
  return c.json({ detail: "Assigned" }, 201);
});

/** DELETE /admin/users/{user_id}/tests/{test_id} — 200 with a body again. */
teacherRoutes.delete("/admin/users/:user_id/tests/:test_id", adminUser, async (c) => {
  const [userId, testId] = pathInts(c, "user_id", "test_id");
  const [access] = await db
    .select({ id: user_test_access.id })
    .from(user_test_access)
    .where(and(eq(user_test_access.user_id, userId), eq(user_test_access.test_id, testId)))
    .limit(1);
  if (!access) throw notFound("Assignment not found");

  await db.delete(user_test_access).where(eq(user_test_access.id, access.id));
  return c.json({ detail: "Removed" });
});

/**
 * GET /admin/users/{user_id}/tests — the grants, as bare `{test_id}` objects.
 *
 * No response model, no ORDER BY, and no 404: an unknown user simply has no grants.
 */
teacherRoutes.get("/admin/users/:user_id/tests", adminUser, async (c) => {
  const userId = pathInt(c, "user_id");
  const rows = await db
    .select({ test_id: user_test_access.test_id })
    .from(user_test_access)
    .where(eq(user_test_access.user_id, userId));
  return c.json(rows);
});

// ---------------------------------------------------------------------------------------------
// Group ↔ course links
// ---------------------------------------------------------------------------------------------

/**
 * Where a group's allowance ends in a regular course: the last lesson `count` opens, along the
 * order the group's pupils walk (the order connected to the group, else the course's own), and
 * how many published lessons there are. A pupil with an order of their own may walk differently.
 */
async function unlockReach(
  groupId: number,
  courseId: number,
  count: number,
): Promise<Pick<GroupCourseLinkOut, "total_lessons" | "unlocked_through">> {
  const topics = applyTopicOrder(
    await db
      .select()
      .from(course_topics)
      .where(eq(course_topics.course_id, courseId))
      .orderBy(...TOPIC_ORDER),
    await groupTopicOrder(groupId, courseId),
  );
  if (!topics.length) return { total_lessons: 0, unlocked_through: null };
  const lessons = await db
    .select({ topic_id: topic_lessons.topic_id, title: topic_lessons.title })
    .from(topic_lessons)
    .where(
      and(
        inArray(
          topic_lessons.topic_id,
          topics.map((t) => t.id),
        ),
        eq(topic_lessons.is_published, true),
      ),
    )
    .orderBy(...LESSON_ORDER);
  const flat = topics.flatMap((t) =>
    lessons
      .filter((l) => l.topic_id === t.id)
      .map((l) => ({ topic_title: t.title, lesson_title: l.title })),
  );
  const last = count > 0 ? flat[Math.min(count, flat.length) - 1] : undefined;
  return { total_lessons: flat.length, unlocked_through: last ?? null };
}

/** GET /teacher/groups/{group_id}/courses — the courses attached to a group, oldest link first. */
teacherRoutes.get("/teacher/groups/:group_id/courses", staffUser, async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  const group = await getGroupOr403(groupId, me.id, me.role === "ADMIN");

  const links = await db
    .select({
      id: group_course_links.id,
      course_id: group_course_links.course_id,
      course_title: courses.title,
      is_mock_course: courses.is_mock_course,
      window_skips_gate: courses.window_skips_gate,
      unlocked_lesson_count: group_course_links.unlocked_lesson_count,
    })
    .from(group_course_links)
    .innerJoin(courses, eq(courses.id, group_course_links.course_id))
    .where(eq(group_course_links.group_id, group.id))
    .orderBy(asc(group_course_links.id));
  const body: GroupCourseLinkOut[] = [];
  for (const link of links) {
    body.push(
      link.is_mock_course
        ? link
        : { ...link, ...(await unlockReach(group.id, link.course_id, link.unlocked_lesson_count)) },
    );
  }
  return c.json(body);
});

/**
 * POST /teacher/groups/{group_id}/courses — admin-only. Attaching a course also enrols every
 * active member of the group into it.
 *
 * `unlocked_lesson_count` is stored exactly as sent, negatives included; only the PATCH below
 * clamps. Link insert and enrolments share one transaction, because Python flushes explicitly
 * around both.
 */
teacherRoutes.post("/teacher/groups/:group_id/courses", adminUser, async (c) => {
  const me = getUser(c);
  const [[groupId], data] = await pathIntsAndJson(c, ["group_id"], GroupCourseLinkCreate);
  const group = await getGroupOr403(groupId, me.id, true);
  const enrolments = await enrollmentsOf(group.id);

  const [course] = await db
    .select({
      id: courses.id,
      title: courses.title,
      is_mock_course: courses.is_mock_course,
      window_skips_gate: courses.window_skips_gate,
    })
    .from(courses)
    .where(eq(courses.id, data.course_id))
    .limit(1);
  if (!course) throw notFound("Course not found");

  const [existing] = await db
    .select({ id: group_course_links.id })
    .from(group_course_links)
    .where(
      and(
        eq(group_course_links.group_id, group.id),
        eq(group_course_links.course_id, data.course_id),
      ),
    )
    .limit(1);
  if (existing) throw badRequest("Course already linked to this group");

  const link = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(group_course_links)
      .values({
        group_id: group.id,
        course_id: data.course_id,
        unlocked_lesson_count: data.unlocked_lesson_count,
      })
      .returning();

    for (const e of enrolments) {
      if (!e.is_active) continue;
      const [already] = await tx
        .select()
        .from(course_enrollments)
        .where(
          and(
            eq(course_enrollments.user_id, e.student_id),
            eq(course_enrollments.course_id, data.course_id),
          ),
        )
        .limit(1);
      if (!already) {
        await tx
          .insert(course_enrollments)
          .values({ user_id: e.student_id, course_id: data.course_id });
      }
    }
    return row!;
  });

  const body: GroupCourseLinkOut = {
    id: link.id,
    course_id: link.course_id,
    course_title: course.title,
    is_mock_course: course.is_mock_course,
    window_skips_gate: course.window_skips_gate,
    unlocked_lesson_count: link.unlocked_lesson_count,
  };
  return c.json(body, 201);
});

/**
 * PATCH /teacher/groups/{group_id}/courses/{course_id} — move a link's unlock counter.
 *
 * The group is looked up only for its 404 and 403; the result is thrown away. A negative count
 * is clamped to zero here, unlike on create.
 */
teacherRoutes.patch("/teacher/groups/:group_id/courses/:course_id", staffUser, async (c) => {
  const me = getUser(c);
  const [[groupId, courseId], data] = await pathIntsAndJson(
    c,
    ["group_id", "course_id"],
    GroupCourseLinkUpdate,
  );
  await getGroupOr403(groupId, me.id, me.role === "ADMIN");

  const [link] = await db
    .select({
      id: group_course_links.id,
      course_id: group_course_links.course_id,
      course_title: courses.title,
      is_mock_course: courses.is_mock_course,
      window_skips_gate: courses.window_skips_gate,
      unlocked_lesson_count: group_course_links.unlocked_lesson_count,
    })
    .from(group_course_links)
    .innerJoin(courses, eq(courses.id, group_course_links.course_id))
    .where(
      and(
        eq(group_course_links.group_id, groupId),
        eq(group_course_links.course_id, courseId),
      ),
    )
    .limit(1);
  if (!link) throw notFound("Course not linked to this group");

  const next = Math.max(0, data.unlocked_lesson_count);
  if (next !== link.unlocked_lesson_count) {
    await db
      .update(group_course_links)
      .set({ unlocked_lesson_count: next, updated_at: new Date().toISOString() })
      .where(eq(group_course_links.id, link.id));
  }
  // A pupil opened further than the group is ahead of it. Once the group catches up, that pupil
  // follows the group again, so lowering the group later takes them down with it.
  if (!link.is_mock_course) await dropOwnCountsUpTo(groupId, courseId, next);

  const body: GroupCourseLinkOut = {
    ...link,
    unlocked_lesson_count: next,
    ...(link.is_mock_course ? {} : await unlockReach(groupId, courseId, next)),
  };
  return c.json(body);
});

/**
 * DELETE /teacher/groups/{group_id}/courses/{course_id} — admin-only. The link goes; the
 * course enrolments it created stay, so the students keep their access.
 */
teacherRoutes.delete("/teacher/groups/:group_id/courses/:course_id", adminUser, async (c) => {
  const me = getUser(c);
  const [groupId, courseId] = pathInts(c, "group_id", "course_id");
  await getGroupOr403(groupId, me.id, true);

  const [link] = await db
    .select({ id: group_course_links.id })
    .from(group_course_links)
    .where(
      and(
        eq(group_course_links.group_id, groupId),
        eq(group_course_links.course_id, courseId),
      ),
    )
    .limit(1);
  if (!link) throw notFound("Course not linked to this group");

  await db.delete(group_course_links).where(eq(group_course_links.id, link.id));
  // Linking the course again starts every pupil from the group's count, with nothing opened alone.
  await dropOwnCountsUpTo(groupId, courseId);
  await dropTopicOpens(groupId, courseId);
  return c.body(null, 204, NO_CONTENT);
});

// ---------------------------------------------------------------------------------------------
// "Open up to" for one pupil
// ---------------------------------------------------------------------------------------------

/**
 * Clears the pupils' own "Open up to" counts in a group course that are no wider than `upTo`,
 * or all of them when `upTo` is left out.
 */
async function dropOwnCountsUpTo(groupId: number, courseId: number, upTo?: number): Promise<void> {
  try {
    await db
      .delete(group_student_unlocks)
      .where(
        and(
          eq(group_student_unlocks.group_id, groupId),
          eq(group_student_unlocks.course_id, courseId),
          upTo === undefined ? undefined : lte(group_student_unlocks.unlocked_lesson_count, upTo),
        ),
      );
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
    // No table yet (the migration retries next deploy): nothing to clear.
  }
}

/** Clears every topic opened one by one in a group course, for one pupil or the whole group. */
async function dropTopicOpens(groupId: number, courseId: number): Promise<void> {
  try {
    await db
      .delete(group_student_topic_opens)
      .where(
        and(
          eq(group_student_topic_opens.group_id, groupId),
          eq(group_student_topic_opens.course_id, courseId),
        ),
      );
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
  }
  try {
    await db
      .delete(group_topic_opens)
      .where(and(eq(group_topic_opens.group_id, groupId), eq(group_topic_opens.course_id, courseId)));
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
  }
}

/**
 * Every pupil's window in one regular course of a group (see ../courses/teacherWindow): the
 * group's "Open up to", or wider where a teacher opened more for that pupil alone; where it ends
 * along the pupil's own walk; and the homeworks under 70% it opened past, which the teacher list
 * highlights. `onlyStudent` narrows it to one pupil, for the answer to a change.
 */
async function groupCourseStudents(
  groupId: number,
  courseId: number,
  groupCount: number,
  onlyStudent?: number,
): Promise<GroupCourseStudentsOut> {
  const enrolled = await db
    .select({ id: users.id, full_name: users.full_name })
    .from(group_enrollments)
    .innerJoin(users, eq(users.id, group_enrollments.student_id))
    .where(
      and(
        eq(group_enrollments.group_id, groupId),
        eq(group_enrollments.is_active, true),
        ...(onlyStudent === undefined ? [] : [eq(group_enrollments.student_id, onlyStudent)]),
      ),
    )
    .orderBy(asc(users.full_name), asc(users.id));
  const userIds = enrolled.map((s) => s.id);

  const topics = await db
    .select({ id: course_topics.id, title: course_topics.title, order_index: course_topics.order_index })
    .from(course_topics)
    .where(eq(course_topics.course_id, courseId))
    .orderBy(...TOPIC_ORDER);
  const topicIds = topics.map((t) => t.id);

  const lessonsByTopic = new Map<number, string[]>();
  const published = new Map<number, number>();
  const pool = new Map<number, number>();
  if (topicIds.length) {
    const lessons = await db
      .select({ topic_id: topic_lessons.topic_id, title: topic_lessons.title })
      .from(topic_lessons)
      .where(and(inArray(topic_lessons.topic_id, topicIds), eq(topic_lessons.is_published, true)))
      .orderBy(...LESSON_ORDER);
    for (const l of lessons) {
      const list = lessonsByTopic.get(l.topic_id) ?? [];
      list.push(l.title);
      lessonsByTopic.set(l.topic_id, list);
      published.set(l.topic_id, (published.get(l.topic_id) ?? 0) + 1);
    }
    const poolRows = await db
      .select({ topic_id: homework_pool.topic_id, n: sql<number>`count(*)::int` })
      .from(homework_pool)
      .where(inArray(homework_pool.topic_id, topicIds))
      .groupBy(homework_pool.topic_id);
    for (const r of poolRows) pool.set(r.topic_id, r.n);
  }
  const totalLessons = [...published.values()].reduce((a, b) => a + b, 0);

  // Best completed homework per (pupil, topic) — the same figure the 70% gate reads.
  const best = new Map<number, Map<number, number>>();
  if (topicIds.length && userIds.length) {
    const attempts = await db
      .select({
        user_id: homework_attempts.user_id,
        topic_id: homework_attempts.topic_id,
        score_correct: homework_attempts.score_correct,
        score_total: homework_attempts.score_total,
      })
      .from(homework_attempts)
      .where(
        and(
          inArray(homework_attempts.user_id, userIds),
          inArray(homework_attempts.topic_id, topicIds),
          isNotNull(homework_attempts.completed_at),
        ),
      );
    for (const a of attempts) {
      if (!a.score_total || a.score_total <= 0) continue;
      const pct = ((a.score_correct ?? 0) / a.score_total) * 100;
      const mine = best.get(a.user_id) ?? new Map<number, number>();
      if (pct > (mine.get(a.topic_id) ?? -1)) mine.set(a.topic_id, pct);
      best.set(a.user_id, mine);
    }
  }

  const orders = (await topicOrdersForGroup(groupId, [courseId], userIds)).get(courseId);
  const own = (await groupOwnCounts(groupId)).get(courseId);
  const opens = (await groupTopicOpens(groupId)).get(courseId);
  const groupOpened = await groupOpenedTopicIds(groupId, courseId);

  // Where the course keeps the 70% gate the window opens no topic past it: nothing was let past
  // under 70%, and every topic can still be opened one by one.
  const skips = await windowSkipsGate(courseId);
  const students: GroupStudentUnlockOut[] = enrolled.map((s) => {
    const walk = applyTopicOrder(topics, orders?.get(s.id) ?? null);
    const mine = own?.get(s.id);
    const ownUnlocked = mine !== undefined && mine > groupCount ? mine : null;
    const effective = Math.max(groupCount, ownUnlocked ?? 0);
    const flat = walk.flatMap((t) =>
      (lessonsByTopic.get(t.id) ?? []).map((title) => ({ topic_title: t.title, lesson_title: title })),
    );
    const last = effective > 0 ? flat[Math.min(effective, flat.length) - 1] : undefined;
    // The topics the window already opens in full: nothing to open one by one there.
    const inWindow: number[] = [];
    let walked = 0;
    for (const t of walk) {
      const n = published.get(t.id) ?? 0;
      if (walked < effective && walked + n <= effective) inWindow.push(t.id);
      walked += n;
    }
    const mineOpened = opens?.get(s.id);
    return {
      student_id: s.id,
      full_name: s.full_name,
      own_unlocked: ownUnlocked,
      effective_unlocked: effective,
      unlocked_through: last ?? null,
      below_pass: belowPass(walk, published, pool, best.get(s.id) ?? new Map(), skips ? effective : 0),
      opened_topics: mineOpened
        ? walk.filter((t) => mineOpened.has(t.id)).map((t) => ({ topic_id: t.id, topic_title: t.title }))
        : [],
      window_topic_ids: skips ? inWindow : [],
    };
  });

  // The group's own walk and count: which topics its window opens in full for everybody.
  const groupWalk = applyTopicOrder(topics, await groupTopicOrder(groupId, courseId));
  const groupInWindow: number[] = [];
  let groupWalked = 0;
  for (const t of groupWalk) {
    const n = published.get(t.id) ?? 0;
    if (groupWalked < groupCount && groupWalked + n <= groupCount) groupInWindow.push(t.id);
    groupWalked += n;
  }

  return {
    course_id: courseId,
    group_unlocked: groupCount,
    total_lessons: totalLessons,
    topics: topics.map((t) => ({
      topic_id: t.id,
      topic_title: t.title,
      lesson_count: published.get(t.id) ?? 0,
    })),
    group_opened_topics: groupWalk
      .filter((t) => groupOpened.has(t.id))
      .map((t) => ({ topic_id: t.id, topic_title: t.title })),
    group_window_topic_ids: skips ? groupInWindow : [],
    students,
  };
}

/** The link a per-pupil route works on: 404 when the course is not linked, 400 for a mock course. */
async function regularLinkOr4xx(groupId: number, courseId: number) {
  const [link] = await db
    .select({
      unlocked_lesson_count: group_course_links.unlocked_lesson_count,
      is_mock_course: courses.is_mock_course,
    })
    .from(group_course_links)
    .innerJoin(courses, eq(courses.id, group_course_links.course_id))
    .where(and(eq(group_course_links.group_id, groupId), eq(group_course_links.course_id, courseId)))
    .limit(1);
  if (!link) throw notFound("Course not linked to this group");
  if (link.is_mock_course) throw badRequest("Mock tests open for the whole group only");
  return link;
}

/** 404 unless the pupil is an active member of the group. */
async function memberOr404(groupId: number, studentId: number): Promise<void> {
  const [member] = await db
    .select({ id: group_enrollments.id })
    .from(group_enrollments)
    .where(
      and(
        eq(group_enrollments.group_id, groupId),
        eq(group_enrollments.student_id, studentId),
        eq(group_enrollments.is_active, true),
      ),
    )
    .limit(1);
  if (!member) throw notFound("Student not in this group");
}

/** GET /teacher/groups/{group_id}/courses/{course_id}/students — each pupil's window. */
teacherRoutes.get("/teacher/groups/:group_id/courses/:course_id/students", staffUser, async (c) => {
  const me = getUser(c);
  const [groupId, courseId] = pathInts(c, "group_id", "course_id");
  await getGroupOr403(groupId, me.id, me.role === "ADMIN");
  const link = await regularLinkOr4xx(groupId, courseId);
  return c.json(await groupCourseStudents(groupId, courseId, Math.max(0, link.unlocked_lesson_count)));
});

/**
 * PUT /teacher/groups/{group_id}/courses/{course_id}/students/{student_id} — "Open up to N
 * lessons" for one pupil. Anything up to the group's own count clears it: the pupil follows the
 * group again. Answers that pupil's row.
 */
teacherRoutes.put(
  "/teacher/groups/:group_id/courses/:course_id/students/:student_id",
  staffUser,
  async (c) => {
    const me = getUser(c);
    const [[groupId, courseId, studentId], data] = await pathIntsAndJson(
      c,
      ["group_id", "course_id", "student_id"],
      GroupStudentUnlockUpdate,
    );
    await getGroupOr403(groupId, me.id, me.role === "ADMIN");
    const link = await regularLinkOr4xx(groupId, courseId);
    await memberOr404(groupId, studentId);

    const groupCount = Math.max(0, link.unlocked_lesson_count);
    const next = Math.max(0, data.unlocked_lesson_count);
    const where = and(
      eq(group_student_unlocks.group_id, groupId),
      eq(group_student_unlocks.student_id, studentId),
      eq(group_student_unlocks.course_id, courseId),
    );
    if (next <= groupCount) {
      await db.delete(group_student_unlocks).where(where);
    } else {
      await db
        .insert(group_student_unlocks)
        .values({ group_id: groupId, student_id: studentId, course_id: courseId, unlocked_lesson_count: next })
        .onConflictDoUpdate({
          target: [
            group_student_unlocks.group_id,
            group_student_unlocks.student_id,
            group_student_unlocks.course_id,
          ],
          set: { unlocked_lesson_count: next, updated_at: new Date().toISOString() },
        });
    }

    const out = await groupCourseStudents(groupId, courseId, groupCount, studentId);
    return c.json(out.students[0]!);
  },
);

/**
 * PUT / DELETE /teacher/groups/{group_id}/courses/{course_id}/students/{student_id}/topics/{topic_id}
 * opens one topic for one pupil, or closes it again, without touching their window: its lessons
 * are not capped and it skips the 70% gate (../courses/teacherWindow). Both are idempotent and
 * answer that pupil's row.
 */
async function setTopicOpen(c: Context<AuthEnv>, open: boolean): Promise<Response> {
  const me = getUser(c);
  const [groupId, courseId, studentId, topicId] = pathInts(c, "group_id", "course_id", "student_id", "topic_id");
  await getGroupOr403(groupId, me.id, me.role === "ADMIN");
  const link = await regularLinkOr4xx(groupId, courseId);
  await memberOr404(groupId, studentId);
  await courseTopicOr404(courseId, topicId);

  try {
    if (open) {
      await db
        .insert(group_student_topic_opens)
        .values({ group_id: groupId, student_id: studentId, course_id: courseId, topic_id: topicId })
        .onConflictDoNothing({
          target: [
            group_student_topic_opens.group_id,
            group_student_topic_opens.student_id,
            group_student_topic_opens.topic_id,
          ],
        });
    } else {
      await db
        .delete(group_student_topic_opens)
        .where(
          and(
            eq(group_student_topic_opens.group_id, groupId),
            eq(group_student_topic_opens.student_id, studentId),
            eq(group_student_topic_opens.topic_id, topicId),
          ),
        );
    }
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
    // The migration could not take its lock and retries on the next deploy.
    throw new ApiError(503, "Opening one lesson is not ready yet. Try again after the next deploy.");
  }

  const out = await groupCourseStudents(groupId, courseId, Math.max(0, link.unlocked_lesson_count), studentId);
  return c.json(out.students[0]!);
}

teacherRoutes.put(
  "/teacher/groups/:group_id/courses/:course_id/students/:student_id/topics/:topic_id",
  staffUser,
  (c) => setTopicOpen(c, true),
);
teacherRoutes.delete(
  "/teacher/groups/:group_id/courses/:course_id/students/:student_id/topics/:topic_id",
  staffUser,
  (c) => setTopicOpen(c, false),
);

/** 404 unless the topic is one of the course's. */
async function courseTopicOr404(courseId: number, topicId: number): Promise<void> {
  const [topic] = await db
    .select({ id: course_topics.id })
    .from(course_topics)
    .where(and(eq(course_topics.id, topicId), eq(course_topics.course_id, courseId)))
    .limit(1);
  if (!topic) throw notFound("Topic not found");
}

/**
 * PUT / DELETE /teacher/groups/{group_id}/courses/{course_id}/topics/{topic_id} opens one topic
 * for every pupil of the group, pupils who join later included, or closes it again; the window
 * stays where it is. A pupil's own open of the same topic is theirs and stays. Idempotent;
 * answers the whole list, as GET .../students does.
 */
async function setGroupTopicOpen(c: Context<AuthEnv>, open: boolean): Promise<Response> {
  const me = getUser(c);
  const [groupId, courseId, topicId] = pathInts(c, "group_id", "course_id", "topic_id");
  await getGroupOr403(groupId, me.id, me.role === "ADMIN");
  const link = await regularLinkOr4xx(groupId, courseId);
  await courseTopicOr404(courseId, topicId);

  try {
    if (open) {
      await db
        .insert(group_topic_opens)
        .values({ group_id: groupId, course_id: courseId, topic_id: topicId })
        .onConflictDoNothing({ target: [group_topic_opens.group_id, group_topic_opens.topic_id] });
    } else {
      await db
        .delete(group_topic_opens)
        .where(and(eq(group_topic_opens.group_id, groupId), eq(group_topic_opens.topic_id, topicId)));
    }
  } catch (err) {
    if (!unlocksTableMissing(err)) throw err;
    throw new ApiError(503, "Opening one lesson is not ready yet. Try again after the next deploy.");
  }

  return c.json(await groupCourseStudents(groupId, courseId, Math.max(0, link.unlocked_lesson_count)));
}

teacherRoutes.put("/teacher/groups/:group_id/courses/:course_id/topics/:topic_id", staffUser, (c) =>
  setGroupTopicOpen(c, true),
);
teacherRoutes.delete("/teacher/groups/:group_id/courses/:course_id/topics/:topic_id", staffUser, (c) =>
  setGroupTopicOpen(c, false),
);

// ---------------------------------------------------------------------------------------------
// Homework statistics
// ---------------------------------------------------------------------------------------------

/**
 * The courses a group studies: every linked course in link order, then the legacy single
 * `teacher_groups.course_id` when it is not already among them.
 */
async function groupCourseRows(group: Group): Promise<{ course_id: number; course_title: string }[]> {
  const rows = await db
    .select({ course_id: group_course_links.course_id, course_title: courses.title })
    .from(group_course_links)
    .innerJoin(courses, eq(courses.id, group_course_links.course_id))
    .where(eq(group_course_links.group_id, group.id))
    .orderBy(asc(group_course_links.id));
  if (group.course_id != null && !rows.some((r) => r.course_id === group.course_id)) {
    const [legacy] = await db
      .select({ course_id: courses.id, course_title: courses.title })
      .from(courses)
      .where(eq(courses.id, group.course_id))
      .limit(1);
    if (legacy) rows.push(legacy);
  }
  return rows;
}

/**
 * GET /teacher/groups/{group_id}/homework — the topics of the group's courses that have a
 * homework pool, each with how many of the group's members have done it and passed it.
 */
teacherRoutes.get("/teacher/groups/:group_id/homework", staffUser, async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  const group = await getGroupOr403(groupId, me.id, me.role === "ADMIN");
  const [courseRows, members] = await Promise.all([groupCourseRows(group), groupStudentIds(group.id)]);
  const topics = (await homeworkTopicSummaries(courseRows, members)).filter((t) => t.pool_size > 0);
  const body: GroupHomeworkTopicsResponse = { group_id: group.id, members: members.length, topics };
  return c.json(body);
});

/**
 * GET /teacher/groups/{group_id}/homework/{topic_id}/stats — the per-question breakdown of one
 * topic's homework across the group's active members. A topic outside the group's courses is
 * 404, so a teacher cannot read another group's course through their own.
 */
teacherRoutes.get("/teacher/groups/:group_id/homework/:topic_id/stats", staffUser, async (c) => {
  const me = getUser(c);
  const [groupId, topicId] = pathInts(c, "group_id", "topic_id");
  const group = await getGroupOr403(groupId, me.id, me.role === "ADMIN");
  const [head, courseRows] = await Promise.all([topicHeader(topicId), groupCourseRows(group)]);
  if (!courseRows.some((r) => r.course_id === head.course_id)) throw notFound("Topic not found");
  const members = await groupStudentIds(group.id);
  return c.json(await homeworkQuestionStats(topicId, { userIds: members, groupId: group.id }));
});

// ---------------------------------------------------------------------------------------------
// Group analytics
// ---------------------------------------------------------------------------------------------

/**
 * `_compute_group_analytics` — per-student progress across every course linked to a group.
 *
 * The shape of the answer is worth reading before the code:
 *
 *   - **`total_lessons` is not the course's length.** It is how many lessons the group has
 *     unlocked, capped by how many exist, and zero when the counter is zero. `lessons_completed`
 *     counts only within that window, but `last_activity` looks at *every* lesson of the course,
 *     so a student can look idle in the window and still have a recent timestamp.
 *
 *   - **Homework stands in for lesson completions.** Submitting the homework of a topic marks
 *     every published lesson of that topic complete, whether or not the lessons were opened.
 *
 *   - **The homework clock is per student, not per course.** `hw_times` is keyed by user alone,
 *     so homework submitted for one course raises `last_activity` on all of them.
 *
 *   - **A mock course shows at least three tests.** The floor applies even when the group
 *     unlocked fewer, and even when fewer than three published mock tests exist. A test sat
 *     twice counts once.
 *
 *   - **Scores are listed one by one.** `homeworks` has each topic's first and best %, and
 *     `mock_scores` each mock's first sitting; `homework_avg` stays for older clients.
 *     `time_spent` and `predicted_score` look at everything the student did, not only this
 *     group's courses (see ./analyticsExtras).
 *
 * Neither caller checks that the group exists — `GET /admin/groups/{id}/analytics` on an unknown
 * id answers `[]` rather than 404.
 */
async function computeGroupAnalytics(groupId: number): Promise<StudentAnalyticsOut[]> {
  const links = await db
    .select({
      id: group_course_links.id,
      course_id: group_course_links.course_id,
      unlocked_lesson_count: group_course_links.unlocked_lesson_count,
      course_title: courses.title,
      is_mock_course: courses.is_mock_course,
      window_skips_gate: courses.window_skips_gate,
    })
    .from(group_course_links)
    .innerJoin(courses, eq(courses.id, group_course_links.course_id))
    .where(eq(group_course_links.group_id, groupId))
    .orderBy(asc(group_course_links.id));

  // No ORDER BY, matching the relationship: this order is the tie-break of the final sort.
  const enrolments = await db
    .select()
    .from(group_enrollments)
    .where(
      and(eq(group_enrollments.group_id, groupId), eq(group_enrollments.is_active, true)),
    );
  if (enrolments.length === 0) return [];

  const userIds = enrolments.map((e) => e.student_id);
  const studentRows = await db.select().from(users).where(inArray(users.id, userIds));
  const studentById = new Map(studentRows.map((s) => [s.id, s]));

  const sittingsByUser = new Map<number, MockSitting[]>();
  for (const s of await mockSittings(userIds)) {
    const list = sittingsByUser.get(s.user_id) ?? [];
    list.push(s);
    sittingsByUser.set(s.user_id, list);
  }
  const timeByUser = await timeSpent(userIds);
  const extrasOf = (uid: number) => {
    const prediction = predictScore(sittingsByUser.get(uid) ?? []);
    return {
      time_spent: timeByUser.get(uid) ?? noTime(),
      predicted_score: prediction.score,
      predicted_from: prediction.from,
    };
  };

  // No courses linked yet: the students still come back, so the UI can list them.
  if (links.length === 0) {
    return enrolments.map((e) => {
      const s = studentById.get(e.student_id)!;
      return {
        user_id: s.id,
        full_name: s.full_name,
        email: s.email,
        phone: s.phone,
        enrolled_at: iso(e.created_at)!,
        courses: [],
        ...extrasOf(s.id),
      };
    });
  }

  const regularLinks = links.filter((l) => !l.is_mock_course);
  const mockLinks = links.filter((l) => l.is_mock_course);

  // Topics and their lessons, one round trip per regular course, in link order.
  const topicsByCourse = new Map<number, { topic: Topic; lessons: TopicLesson[] }[]>();
  for (const link of regularLinks) {
    const topics = await db
      .select()
      .from(course_topics)
      .where(eq(course_topics.course_id, link.course_id))
      .orderBy(...TOPIC_ORDER);
    const lessons = topics.length
      ? await db
          .select()
          .from(topic_lessons)
          .where(
            inArray(
              topic_lessons.topic_id,
              topics.map((t) => t.id),
            ),
          )
          .orderBy(...LESSON_ORDER)
      : [];
    topicsByCourse.set(
      link.course_id,
      topics.map((t) => ({ topic: t, lessons: lessons.filter((l) => l.topic_id === t.id) })),
    );
  }

  const flatByCourse = new Map<number, number[]>();
  for (const [courseId, topics] of topicsByCourse) {
    const flat: number[] = [];
    for (const t of topics) {
      for (const l of t.lessons) if (l.is_published) flat.push(l.id);
    }
    flatByCourse.set(courseId, flat);
  }
  const allLessonIds = [...flatByCourse.values()].flat();

  // Each pupil walks a course in their own order (theirs, else the one connected to this group),
  // and the allowance opens the first N lessons of *that* walk — so the count and the current
  // topic shown here follow it too, matching what the pupil sees.
  const ordersByCourse = await topicOrdersForGroup(
    groupId,
    regularLinks.map((l) => l.course_id),
    userIds,
  );
  const walkOf = (courseId: number, uid: number) => {
    const topics = topicsByCourse.get(courseId) ?? [];
    const order = ordersByCourse.get(courseId)?.get(uid) ?? null;
    if (!order) return { topics, flat: flatByCourse.get(courseId) ?? [] };
    const ordered = applyTopicOrder(
      topics.map((t) => ({ id: t.topic.id, t })),
      order,
    ).map((x) => x.t);
    const flat = ordered.flatMap((t) => t.lessons.filter((l) => l.is_published).map((l) => l.id));
    return { topics: ordered, flat };
  };

  const completed = new Set<string>();
  const completedAt = new Map<string, string>();
  if (allLessonIds.length > 0) {
    // Python swallows every exception here, so a failure means "no completions", not a 500.
    try {
      const rows = await db
        .select()
        .from(lesson_completions)
        .where(
          and(
            inArray(lesson_completions.user_id, userIds),
            inArray(lesson_completions.lesson_id, allLessonIds),
          ),
        );
      for (const row of rows) {
        const k = pairKey(row.user_id, row.lesson_id);
        completed.add(k);
        completedAt.set(k, row.completed_at);
      }
    } catch {
      /* ignored, exactly as in Python */
    }
  }

  const topicIds: number[] = [];
  for (const topics of topicsByCourse.values()) for (const t of topics) topicIds.push(t.topic.id);

  const hwScores = new Map<string, number[]>();
  const hwTimes = new Map<number, string>();
  const poolByTopic = new Map<number, number>();
  const publishedByTopic = new Map<number, number>();
  for (const topics of topicsByCourse.values()) {
    for (const t of topics) {
      publishedByTopic.set(t.topic.id, t.lessons.filter((l) => l.is_published).length);
    }
  }
  // A pupil's own "Open up to" (wider than the group's) counts as their window here too.
  const ownCounts = regularLinks.length ? await groupOwnCounts(groupId) : new Map<number, Map<number, number>>();
  /** Per pairKey(student, topic), every submitted attempt, oldest first after the sort below. */
  const hwAttempts = new Map<string, { pct: number | null; at: string; id: number }[]>();
  if (topicIds.length > 0) {
    const attempts = await db
      .select()
      .from(homework_attempts)
      .where(
        and(
          inArray(homework_attempts.user_id, userIds),
          inArray(homework_attempts.topic_id, topicIds),
          isNotNull(homework_attempts.completed_at),
        ),
      );

    for (const a of attempts) {
      if (a.score_total && a.score_total > 0) {
        const k = pairKey(a.user_id, a.topic_id);
        const list = hwScores.get(k) ?? [];
        list.push(((a.score_correct ?? 0) / a.score_total) * 100);
        hwScores.set(k, list);
      }
      if (a.completed_at) {
        const cur = hwTimes.get(a.user_id);
        if (cur === undefined || stampKey(a.completed_at) > stampKey(cur)) {
          hwTimes.set(a.user_id, a.completed_at);
        }
        const k = pairKey(a.user_id, a.topic_id);
        const list = hwAttempts.get(k) ?? [];
        list.push({
          pct: a.score_total && a.score_total > 0 ? ((a.score_correct ?? 0) / a.score_total) * 100 : null,
          at: a.completed_at,
          id: a.id,
        });
        hwAttempts.set(k, list);
      }
    }
    for (const list of hwAttempts.values()) {
      list.sort((x, y) => (stampKey(x.at) < stampKey(y.at) ? -1 : stampKey(x.at) > stampKey(y.at) ? 1 : x.id - y.id));
    }

    const poolRows = await db
      .select({ topic_id: homework_pool.topic_id, n: sql<number>`count(*)::int` })
      .from(homework_pool)
      .where(inArray(homework_pool.topic_id, topicIds))
      .groupBy(homework_pool.topic_id);
    for (const r of poolRows) poolByTopic.set(r.topic_id, r.n);

    // Homework submitted for a topic marks every published lesson of that topic complete.
    const lessonIdsByTopic = new Map<number, number[]>();
    for (const topics of topicsByCourse.values()) {
      for (const t of topics) {
        lessonIdsByTopic.set(
          t.topic.id,
          t.lessons.filter((l) => l.is_published).map((l) => l.id),
        );
      }
    }
    for (const a of attempts) {
      if (!a.completed_at) continue;
      for (const lessonId of lessonIdsByTopic.get(a.topic_id) ?? []) {
        const k = pairKey(a.user_id, lessonId);
        completed.add(k);
        const cur = completedAt.get(k);
        if (cur === undefined || stampKey(a.completed_at) > stampKey(cur)) {
          completedAt.set(k, a.completed_at);
        }
      }
    }
  }

  // Counted per mock folder: a group linked to "2026 Mock Tests" is measured against that
  // folder's tests only. Keys are pairKey(student, folder); see ../tests/mockFolders.
  const mockSittingsIn = new Map<string, MockSitting[]>();
  const mockTimes = new Map<string, string>();
  const totalMockTests = new Map<number, number>();
  if (mockLinks.length > 0) {
    const folders = await loadMockFolders();
    const published = await db
      .select({ mock_course_id: tests.mock_course_id })
      .from(tests)
      .where(and(eq(tests.is_published, true), eq(tests.in_mock_course, true)));
    for (const t of published) {
      const folder = folderOf(folders, t.mock_course_id);
      if (folder !== null) totalMockTests.set(folder, (totalMockTests.get(folder) ?? 0) + 1);
    }

    for (const list of sittingsByUser.values()) {
      for (const row of list) {
        const folder = folderOf(folders, row.mock_course_id);
        if (folder === null) continue;
        const k = pairKey(row.user_id, folder);
        const inFolder = mockSittingsIn.get(k) ?? [];
        inFolder.push(row);
        mockSittingsIn.set(k, inFolder);
        const cur = mockTimes.get(k);
        if (cur === undefined || stampKey(row.completed_at) > stampKey(cur)) {
          mockTimes.set(k, row.completed_at);
        }
      }
    }
  }

  const now = Date.now();
  /** `_status` — `timedelta.days` floors, so a timestamp in the future reads as "active". */
  const statusOf = (last: string | null): string => {
    if (last === null) return "inactive";
    const days = Math.floor((now - Date.parse(iso(last)!)) / 86_400_000);
    return days < 3 ? "active" : days <= 7 ? "slow" : "inactive";
  };

  const out: StudentAnalyticsOut[] = [];
  for (const enrolment of enrolments) {
    const user = studentById.get(enrolment.student_id)!;
    const uid = user.id;
    const courseList: CourseLinkProgressOut[] = [];

    for (const link of regularLinks) {
      const walk = walkOf(link.course_id, uid);
      const flat = walk.flat;
      const unlocked = Math.max(
        link.unlocked_lesson_count,
        ownCounts.get(link.course_id)?.get(uid) ?? 0,
      );
      const accessibleCount = unlocked > 0 ? Math.min(unlocked, flat.length) : 0;
      let done = 0;
      for (const lessonId of flat.slice(0, accessibleCount)) {
        if (completed.has(pairKey(uid, lessonId))) done++;
      }

      const times: string[] = [];
      for (const lessonId of flat) {
        const at = completedAt.get(pairKey(uid, lessonId));
        if (at !== undefined) times.push(at);
      }
      const hwLast = hwTimes.get(uid);
      if (hwLast) times.push(hwLast);
      const lastActivity = latest(times);

      let currentTopic: string | null = null;
      for (const t of walk.topics) {
        const published = t.lessons.filter((l) => l.is_published);
        if (!published.every((l) => completed.has(pairKey(uid, l.id)))) {
          currentTopic = t.topic.title;
          break;
        }
      }

      const scores: number[] = [];
      for (const t of topicsByCourse.get(link.course_id) ?? []) {
        scores.push(...(hwScores.get(pairKey(uid, t.topic.id)) ?? []));
      }

      const homeworks: HomeworkScoreOut[] = [];
      for (const t of walk.topics) {
        const tries = hwAttempts.get(pairKey(uid, t.topic.id));
        if (!tries?.length) continue;
        const pcts = tries.map((x) => x.pct).filter((x): x is number => x !== null);
        const first = tries[0]!;
        homeworks.push({
          topic_id: t.topic.id,
          topic_title: t.topic.title,
          first_pct: first.pct === null ? null : pyRound1(first.pct),
          best_pct: pcts.length ? pyRound1(Math.max(...pcts)) : null,
          attempts: tries.length,
          last_at: iso(tries[tries.length - 1]!.at),
        });
      }

      // The homeworks under 70% the teacher's window let this pupil past — highlighted. None where
      // the course keeps the gate: the window let nobody past it there.
      const bestMine = new Map<number, number>();
      for (const t of walk.topics) {
        const s = hwScores.get(pairKey(uid, t.topic.id));
        if (s?.length) bestMine.set(t.topic.id, Math.max(...s));
      }
      const belowPassList = belowPass(
        walk.topics.map((t) => ({ id: t.topic.id, title: t.topic.title })),
        publishedByTopic,
        poolByTopic,
        bestMine,
        link.window_skips_gate ? unlocked : 0,
      );

      courseList.push({
        course_id: link.course_id,
        course_title: link.course_title,
        is_mock_course: false,
        unlocked_lesson_count: unlocked,
        total_lessons: accessibleCount,
        lessons_completed: done,
        current_topic: currentTopic,
        last_activity: iso(lastActivity),
        homework_avg: scores.length
          ? pyRound1(scores.reduce((a, b) => a + b, 0) / scores.length)
          : null,
        status: statusOf(lastActivity),
        homeworks,
        below_pass: belowPassList,
      });
    }

    for (const link of mockLinks) {
      const unlocked = link.unlocked_lesson_count;
      const inFolder = totalMockTests.get(link.course_id) ?? 0;
      const accessible = Math.max(unlocked > 0 ? Math.min(unlocked, inFolder) : 3, 3);
      const k = pairKey(uid, link.course_id);
      const lastActivity = mockTimes.get(k) ?? null;
      const scores = mockScores(mockSittingsIn.get(k) ?? []);
      courseList.push({
        course_id: link.course_id,
        course_title: link.course_title,
        is_mock_course: true,
        unlocked_lesson_count: unlocked,
        total_lessons: accessible,
        // Distinct tests: sitting one mock twice is still one mock done.
        lessons_completed: Math.min(scores.length, accessible),
        current_topic: null,
        last_activity: iso(lastActivity),
        homework_avg: null,
        status: statusOf(lastActivity),
        mock_scores: scores,
      });
    }

    out.push({
      user_id: uid,
      full_name: user.full_name,
      email: user.email,
      phone: user.phone,
      enrolled_at: iso(enrolment.created_at)!,
      courses: courseList,
      ...extrasOf(uid),
    });
  }

  // Worst first. A student's rank is their first "inactive" course, else their first "slow",
  // else "active" — so one neglected course pulls the whole row to the top. The sort is stable
  // in both languages, so equal ranks keep the enrolment order above.
  const RANK: Record<string, number> = { inactive: 0, slow: 1, active: 2 };
  const rankOf = (s: StudentAnalyticsOut): number => {
    const worst =
      s.courses.find((x) => x.status === "inactive")?.status ??
      s.courses.find((x) => x.status === "slow")?.status ??
      "active";
    return RANK[worst] ?? 2;
  };
  out.sort((a, b) => rankOf(a) - rankOf(b));
  return out;
}

/** GET /admin/groups/{group_id}/analytics — no existence check, so an unknown group is `[]`. */
teacherRoutes.get("/admin/groups/:group_id/analytics", adminUser, async (c) => {
  const groupId = pathInt(c, "group_id");
  return c.json(await computeGroupAnalytics(groupId));
});

/** GET /teacher/groups/{group_id}/analytics — the same figures, behind the ownership check. */
teacherRoutes.get("/teacher/groups/:group_id/analytics", staffUser, async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  await getGroupOr403(groupId, me.id, me.role === "ADMIN");
  return c.json(await computeGroupAnalytics(groupId));
});

/**
 * GET /teacher/groups/{group_id}/weekly — the group's rating: homeworks done and vocabulary
 * quizzes passed in a Tashkent week (the default), month or date range, ranked. See WeeklyQuery.
 */
teacherRoutes.get("/teacher/groups/:group_id/weekly", staffUser, validate("query", WeeklyQuery), async (c) => {
  const me = getUser(c);
  const groupId = pathInt(c, "group_id");
  await getGroupOr403(groupId, me.id, me.role === "ADMIN");
  return c.json(await weeklyRating(await groupScope(groupId), c.req.valid("query")));
});

/**
 * GET /admin/mock-tests — the assignment picker.
 *
 * The WHERE clause asks only for published tests; the mock filter is applied in Python
 * afterwards and is looser than the column, taking anything with "mock" anywhere in its title.
 */
teacherRoutes.get("/admin/mock-tests", adminUser, async (c) => {
  const rows = await db
    .select({
      id: tests.id,
      title: tests.title,
      is_mock: tests.is_mock,
      mock_code: tests.mock_code,
    })
    .from(tests)
    .where(eq(tests.is_published, true))
    .orderBy(asc(tests.title));

  const body: MockTestOut[] = rows.filter((t) => t.is_mock || t.title.toLowerCase().includes("mock"));
  return c.json(body);
});
