/**
 * teacher.py: groups, lessons, rosters, test access, course links and group analytics.
 *
 * There is no `backend/tests/test_teacher.py`, so this suite is written against the Python
 * source rather than ported from one. What it pins down is the behaviour a reader would not
 * predict from the route names:
 *
 *   - **the guards do not follow the path prefix.** Four `/teacher/*` routes are `AdminUser`,
 *     so a teacher is refused on their own group; and seven routes never pass `is_admin`, so
 *     an admin reading another teacher's group through `/teacher/groups/{id}` gets "Not your
 *     group" even though `/admin/groups` lists it;
 *   - a no-op PATCH emits no UPDATE at all, so `updated_at` does not move;
 *   - PATCHing `course_id` answers with the **previous** course's title, because the
 *     relationship was loaded before the column was assigned;
 *   - `teacher_name` on the read/write routes is the **caller's** name, not the owner's;
 *   - `enrolled_at` is three different clocks behind one field name: the enrolment row on the
 *     roster, the user row on `/admin/students`, the wall clock on the add-student reply;
 *   - the two test-access grants answer **201** even when nothing was written, and their
 *     deletes answer **200** with a body instead of 204;
 *   - `POST …/courses` stores a negative unlock count verbatim; only `PATCH` clamps it;
 *   - analytics has no group existence check, submitting homework marks a whole topic's
 *     lessons complete, the homework clock is shared across a student's courses, and a mock
 *     course always shows at least three tests.
 *
 * Fixture rows carry a `[bun-test]` marker so cleanup can find them again.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { and, eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { openedTopics } from "../src/modules/courses/teacherWindow";
import {
  authHeaders,
  call,
  cleanup,
  cleanupSat,
  createTest,
  createUser,
  del,
  get,
  patch,
  post,
  testAdmin,
  testStudent,
  tokenFor,
  type DbUser,
} from "./helpers";

const MARK = "[bun-test]";

let teacher: DbUser;
let teacherToken: string;
let rival: DbUser; // a second teacher: their groups must read as "not your group"
let rivalToken: string;
let admin: DbUser;
let adminToken: string;
let student: DbUser;
let studentToken: string;
let student2: DbUser;

const asTeacher = () => ({ headers: authHeaders(teacherToken) });
const asRival = () => ({ headers: authHeaders(rivalToken) });
const asAdmin = () => ({ headers: authHeaders(adminToken) });
const asStudent = () => ({ headers: authHeaders(studentToken) });

async function cleanupFixtures() {
  // Groups, lessons, enrolments and access rows all cascade from the users.
  await db.delete(schema.courses).where(like(schema.courses.title, `%${MARK}`));
  await db.delete(schema.user_test_access); // no FK to users in this schema, so no cascade
  await cleanupSat();
  await cleanup();
}

beforeEach(async () => {
  await cleanupFixtures();
  teacher = await createUser({
    email: "teacher@test.com",
    full_name: "Test Teacher",
    role: "TEACHER",
    subscription: false,
  });
  teacherToken = await tokenFor(teacher);
  rival = await createUser({
    email: "rival-teacher@test.com",
    full_name: "Rival Teacher",
    role: "TEACHER",
    subscription: false,
  });
  rivalToken = await tokenFor(rival);
  admin = await testAdmin();
  adminToken = await tokenFor(admin);
  student = await testStudent();
  studentToken = await tokenFor(student);
  student2 = await createUser({ email: "student2@test.com", full_name: "Another Student" });
});

afterAll(cleanupFixtures);

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();

/** The server's local date, which is what `date.today()` and the `date` columns speak. */
function localDate(d: Date): string {
  const m = `${d.getMonth() + 1}`.padStart(2, "0");
  const day = `${d.getDate()}`.padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}
const dateIn = (days: number) => localDate(new Date(Date.now() + days * 86_400_000));

async function createGroup(o: Partial<typeof schema.teacher_groups.$inferInsert> = {}) {
  const [row] = await db
    .insert(schema.teacher_groups)
    .values({ teacher_id: teacher.id, name: `Group ${MARK}`, ...o })
    .returning();
  return row!;
}

async function createLesson(
  groupId: number,
  o: Partial<typeof schema.group_lessons.$inferInsert> = {},
) {
  const [row] = await db
    .insert(schema.group_lessons)
    .values({ group_id: groupId, name: "Lesson", lesson_order: 1, ...o })
    .returning();
  return row!;
}

async function enrol(groupId: number, studentId: number, isActive = true) {
  const [row] = await db
    .insert(schema.group_enrollments)
    .values({ group_id: groupId, student_id: studentId, is_active: isActive })
    .returning();
  return row!;
}

async function createCourse(o: Partial<typeof schema.courses.$inferInsert> = {}) {
  const [row] = await db
    .insert(schema.courses)
    .values({ title: `Course ${MARK}`, order_index: 0, ...o })
    .returning();
  return row!;
}

async function createTopic(courseId: number, title: string, orderIndex: number) {
  const [row] = await db
    .insert(schema.course_topics)
    .values({ course_id: courseId, title, order_index: orderIndex })
    .returning();
  return row!;
}

async function createTopicLesson(
  topicId: number,
  title: string,
  orderIndex: number,
  isPublished = true,
) {
  const [row] = await db
    .insert(schema.topic_lessons)
    .values({ topic_id: topicId, title, order_index: orderIndex, is_published: isPublished })
    .returning();
  return row!;
}

async function linkCourse(groupId: number, courseId: number, unlocked = 0) {
  const [row] = await db
    .insert(schema.group_course_links)
    .values({ group_id: groupId, course_id: courseId, unlocked_lesson_count: unlocked })
    .returning();
  return row!;
}

const courseEnrolments = (userId: number) =>
  db.select().from(schema.course_enrollments).where(eq(schema.course_enrollments.user_id, userId));

// ---------------------------------------------------------------------------------------------
// Guards
// ---------------------------------------------------------------------------------------------

describe("guards", () => {
  test("a student cannot reach the teacher portal", async () => {
    const res = await get("/teacher/groups", asStudent());
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Insufficient permissions");
  });

  test("an anonymous caller is refused", async () => {
    expect((await get("/teacher/groups")).status).toBe(401);
    expect((await get("/admin/groups")).status).toBe(401);
    expect((await get("/groups/my")).status).toBe(401);
  });

  test("a teacher cannot reach the admin routes", async () => {
    expect((await get("/admin/groups", asTeacher())).status).toBe(403);
    expect((await get("/admin/students", asTeacher())).status).toBe(403);
    expect((await get("/admin/mock-tests", asTeacher())).status).toBe(403);
  });

  test("another teacher's group is 'Not your group', and an unknown id is 404", async () => {
    const group = await createGroup();
    const res = await get(`/teacher/groups/${group.id}`, asRival());
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Not your group");
    expect((await get("/teacher/groups/999999", asRival())).status).toBe(404);
  });

  test("an admin is refused on another teacher's group but may read its roster", async () => {
    const group = await createGroup();
    // GET /teacher/groups/{id} passes no is_admin flag...
    expect((await get(`/teacher/groups/${group.id}`, asAdmin())).status).toBe(403);
    expect((await patch(`/teacher/groups/${group.id}`, { ...asAdmin(), json: {} })).status).toBe(403);
    expect((await del(`/teacher/groups/${group.id}`, asAdmin())).status).toBe(403);
    // ...while the roster, the course list and the analytics compute it.
    expect((await get(`/teacher/groups/${group.id}/students`, asAdmin())).status).toBe(200);
    expect((await get(`/teacher/groups/${group.id}/courses`, asAdmin())).status).toBe(200);
    expect((await get(`/teacher/groups/${group.id}/analytics`, asAdmin())).status).toBe(200);
  });

  test("the four AdminUser routes under /teacher refuse the group's own teacher", async () => {
    const group = await createGroup();
    const course = await createCourse();
    expect(
      (await post(`/teacher/groups/${group.id}/students`, { ...asTeacher(), json: { user_id: student.id } }))
        .status,
    ).toBe(403);
    expect((await del(`/teacher/groups/${group.id}/students/${student.id}`, asTeacher())).status).toBe(403);
    expect(
      (await post(`/teacher/groups/${group.id}/courses`, { ...asTeacher(), json: { course_id: course.id } }))
        .status,
    ).toBe(403);
    expect((await del(`/teacher/groups/${group.id}/courses/${course.id}`, asTeacher())).status).toBe(403);
  });
});

// ---------------------------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------------------------

describe("POST /teacher/groups", () => {
  test("creates an empty group with the course title resolved", async () => {
    const course = await createCourse({ title: `Algebra ${MARK}` });
    const res = await post("/teacher/groups", {
      ...asTeacher(),
      json: { name: "Morning group", course_id: course.id },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.name).toBe("Morning group");
    expect(body.course_title).toBe(`Algebra ${MARK}`);
    expect(body.teacher_name).toBe("Test Teacher");
    expect(body.student_count).toBe(0);
    expect(body.lessons).toEqual([]);
    expect(body.lessons_per_week).toBe(2);
    expect(body.is_active).toBe(true);
    expect(body.unlocked_lesson_count).toBe(0);
  });

  test("generates one lesson per matching weekday between today and the exam date", async () => {
    const res = await post("/teacher/groups", {
      ...asTeacher(),
      json: {
        name: `Scheduled ${MARK}`,
        sat_exam_date: dateIn(14),
        schedule_days: ["monday", "thursday"],
      },
    });
    expect(res.status).toBe(201);
    const lessons = (await res.json()).lessons;
    expect(lessons.length).toBeGreaterThan(0);
    lessons.forEach((l: any, i: number) => {
      expect(l.name).toBe(`Lesson ${i + 1}`);
      expect(l.lesson_order).toBe(i + 1);
      expect(l.is_unlocked).toBe(false);
      expect(l.is_conducted).toBe(false);
      // Monday is 1 and Thursday 4 in JS's Sunday-first numbering.
      const [y, m, d] = l.scheduled_date.split("-").map(Number);
      expect([1, 4]).toContain(new Date(y, m - 1, d, 12).getDay());
      expect(l.scheduled_date >= dateIn(0)).toBe(true);
      expect(l.scheduled_date <= dateIn(14)).toBe(true);
    });
  });

  test("an empty schedule, a missing exam date, a past date and a bogus day all generate nothing", async () => {
    const cases = [
      { schedule_days: [], sat_exam_date: dateIn(14) },
      { schedule_days: ["monday"], sat_exam_date: null },
      { schedule_days: ["monday"], sat_exam_date: dateIn(-30) },
      { schedule_days: ["blursday"], sat_exam_date: dateIn(14) },
    ];
    for (const [i, extra] of cases.entries()) {
      const res = await post("/teacher/groups", {
        ...asTeacher(),
        json: { name: `Empty ${i} ${MARK}`, ...extra },
      });
      expect(res.status).toBe(201);
      expect((await res.json()).lessons).toEqual([]);
    }
  });

  test("a missing name is a 422 naming the body field", async () => {
    const res = await post("/teacher/groups", { ...asTeacher(), json: {} });
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail;
    expect(detail[0].loc).toEqual(["body", "name"]);
    expect(detail[0].type).toBe("missing");
  });
});

// ---------------------------------------------------------------------------------------------
// List / read / update / delete
// ---------------------------------------------------------------------------------------------

describe("GET /teacher/groups", () => {
  test("lists only the caller's groups, newest first", async () => {
    await createGroup({ name: `Older ${MARK}`, created_at: daysAgo(5) });
    await createGroup({ name: `Newer ${MARK}`, created_at: daysAgo(1) });
    await createGroup({ teacher_id: rival.id, name: `Theirs ${MARK}` });

    const res = await get("/teacher/groups", asTeacher());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.map((g: any) => g.name)).toEqual([`Newer ${MARK}`, `Older ${MARK}`]);
  });

  test("counts active enrolments and reports the earliest lesson not before today", async () => {
    const group = await createGroup();
    await enrol(group.id, student.id);
    await enrol(group.id, student2.id, false);
    await createLesson(group.id, { lesson_order: 1, scheduled_date: dateIn(-3) });
    await createLesson(group.id, { lesson_order: 2, scheduled_date: dateIn(9) });
    await createLesson(group.id, { lesson_order: 3, scheduled_date: dateIn(4) });
    await createLesson(group.id, { lesson_order: 4, scheduled_date: null });

    const [body] = await (await get("/teacher/groups", asTeacher())).json();
    expect(body.student_count).toBe(1);
    expect(body.next_lesson_date).toBe(dateIn(4));
  });

  test("a group with no lessons has no next date", async () => {
    await createGroup();
    const [body] = await (await get("/teacher/groups", asTeacher())).json();
    expect(body.next_lesson_date).toBeNull();
  });
});

describe("GET /teacher/groups/{id}", () => {
  test("returns the lessons ordered and the active student count", async () => {
    const course = await createCourse({ title: `Geometry ${MARK}` });
    const group = await createGroup({ course_id: course.id });
    await createLesson(group.id, { name: "Third", lesson_order: 3 });
    await createLesson(group.id, { name: "First", lesson_order: 1 });
    await enrol(group.id, student.id);
    await enrol(group.id, student2.id, false);

    const body = await (await get(`/teacher/groups/${group.id}`, asTeacher())).json();
    expect(body.lessons.map((l: any) => l.name)).toEqual(["First", "Third"]);
    expect(body.student_count).toBe(1);
    expect(body.course_title).toBe(`Geometry ${MARK}`);
    expect(body.teacher_name).toBe("Test Teacher");
  });

  test("a non-integer id is a 422 on the path", async () => {
    const res = await get("/teacher/groups/abc", asTeacher());
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail;
    expect(detail[0].loc).toEqual(["path", "group_id"]);
    expect(detail[0].type).toBe("int_parsing");
  });
});

describe("PATCH /teacher/groups/{id}", () => {
  test("a no-op patch writes nothing, so updated_at does not move", async () => {
    const group = await createGroup({ name: `Stable ${MARK}`, lessons_per_week: 3 });
    const before = (await db.select().from(schema.teacher_groups).where(eq(schema.teacher_groups.id, group.id)))[0]!;

    const res = await patch(`/teacher/groups/${group.id}`, {
      ...asTeacher(),
      json: { name: `Stable ${MARK}`, lessons_per_week: 3 },
    });
    expect(res.status).toBe(200);
    const after = (await db.select().from(schema.teacher_groups).where(eq(schema.teacher_groups.id, group.id)))[0]!;
    expect(after.updated_at).toBe(before.updated_at);
  });

  test("an unchanged JSON list also counts as unchanged", async () => {
    const group = await createGroup({ schedule_days: ["monday", "friday"] });
    const before = (await db.select().from(schema.teacher_groups).where(eq(schema.teacher_groups.id, group.id)))[0]!;
    await patch(`/teacher/groups/${group.id}`, {
      ...asTeacher(),
      json: { schedule_days: ["monday", "friday"] },
    });
    const after = (await db.select().from(schema.teacher_groups).where(eq(schema.teacher_groups.id, group.id)))[0]!;
    expect(after.updated_at).toBe(before.updated_at);
  });

  test("a real change is written and updated_at moves", async () => {
    const group = await createGroup({ name: `Before ${MARK}`, created_at: daysAgo(2), updated_at: daysAgo(2) });
    const body = await (
      await patch(`/teacher/groups/${group.id}`, {
        ...asTeacher(),
        json: { name: `After ${MARK}`, unlocked_lesson_count: 5, is_active: false },
      })
    ).json();
    expect(body.name).toBe(`After ${MARK}`);
    expect(body.unlocked_lesson_count).toBe(5);
    expect(body.is_active).toBe(false);
    const after = (await db.select().from(schema.teacher_groups).where(eq(schema.teacher_groups.id, group.id)))[0]!;
    expect(after.updated_at > group.updated_at).toBe(true);
  });

  test("patching course_id answers with the previous course's title", async () => {
    const from = await createCourse({ title: `Old course ${MARK}` });
    const to = await createCourse({ title: `New course ${MARK}` });
    const group = await createGroup({ course_id: from.id });

    const patched = await (
      await patch(`/teacher/groups/${group.id}`, { ...asTeacher(), json: { course_id: to.id } })
    ).json();
    expect(patched.course_id).toBe(to.id);
    expect(patched.course_title).toBe(`Old course ${MARK}`); // stale, deliberately

    const read = await (await get(`/teacher/groups/${group.id}`, asTeacher())).json();
    expect(read.course_title).toBe(`New course ${MARK}`);
  });

  test("a bad path id and a bad body are reported together, path first", async () => {
    const res = await patch("/teacher/groups/abc", { ...asTeacher(), json: { lessons_per_week: "many" } });
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail;
    expect(detail[0].loc).toEqual(["path", "group_id"]);
    expect(detail[1].loc).toEqual(["body", "lessons_per_week"]);
  });

  test("malformed JSON is a lone json_invalid", async () => {
    const res = await patch("/teacher/groups/abc", { ...asTeacher(), raw: "{not json" });
    expect(res.status).toBe(422);
    const detail = (await res.json()).detail;
    expect(detail).toHaveLength(1);
    expect(detail[0].type).toBe("json_invalid");
  });
});

describe("DELETE /teacher/groups/{id}", () => {
  test("is a soft delete: the group stays readable with is_active false", async () => {
    const group = await createGroup();
    const res = await del(`/teacher/groups/${group.id}`, asTeacher());
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");

    const body = await (await get(`/teacher/groups/${group.id}`, asTeacher())).json();
    expect(body.is_active).toBe(false);
    // The list route does not filter on is_active either.
    const list = await (await get("/teacher/groups", asTeacher())).json();
    expect(list.map((g: any) => g.id)).toContain(group.id);
  });
});

describe("POST /teacher/groups/{id}/archive and /restore", () => {
  test("an archived group leaves all three lists and comes back on restore", async () => {
    const group = await createGroup({ name: `Archive me ${MARK}` });
    await enrol(group.id, student.id);

    const res = await post(`/teacher/groups/${group.id}/archive`, { ...asTeacher(), json: {} });
    expect(res.status).toBe(200);
    expect((await res.json()).archived_at).toBeString();

    const ids = async (path: string, opts: object) =>
      (await (await get(path, opts)).json()).map((g: any) => g.id);
    expect(await ids("/teacher/groups", asTeacher())).not.toContain(group.id);
    expect(await ids("/admin/groups", asAdmin())).not.toContain(group.id);
    expect(await ids("/groups/my", asStudent())).not.toContain(group.id);

    expect((await post(`/teacher/groups/${group.id}/restore`, { ...asTeacher(), json: {} })).status).toBe(200);
    expect(await ids("/teacher/groups", asTeacher())).toContain(group.id);
    expect(await ids("/admin/groups", asAdmin())).toContain(group.id);
    expect(await ids("/groups/my", asStudent())).toContain(group.id);
  });

  test("include_archived brings it back for staff, and there is no such escape hatch for students", async () => {
    const group = await createGroup({ name: `Hidden ${MARK}` });
    await enrol(group.id, student.id);
    await post(`/teacher/groups/${group.id}/archive`, { ...asTeacher(), json: {} });

    const teacherList = await (await get("/teacher/groups?include_archived=true", asTeacher())).json();
    expect(teacherList.map((g: any) => g.id)).toContain(group.id);
    const adminList = await (await get("/admin/groups?include_archived=true", asAdmin())).json();
    expect(adminList.map((g: any) => g.id)).toContain(group.id);

    // The student route takes no parameter at all: the query string is simply ignored.
    const mine = await (await get("/groups/my?include_archived=true", asStudent())).json();
    expect(mine.map((g: any) => g.id)).not.toContain(group.id);
  });

  test("a by-id read still works on an archived group, which is what makes restore reachable", async () => {
    const group = await createGroup();
    await post(`/teacher/groups/${group.id}/archive`, { ...asTeacher(), json: {} });
    const body = await (await get(`/teacher/groups/${group.id}`, asTeacher())).json();
    expect(body.id).toBe(group.id);
    expect(body.archived_at).toBeString();
  });

  test("archiving is idempotent and the first timestamp is the one that survives", async () => {
    const group = await createGroup();
    const first = await (await post(`/teacher/groups/${group.id}/archive`, { ...asTeacher(), json: {} })).json();
    const second = await (await post(`/teacher/groups/${group.id}/archive`, { ...asTeacher(), json: {} })).json();
    expect(second.archived_at).toBe(first.archived_at);

    // Restore is equally idempotent.
    await post(`/teacher/groups/${group.id}/restore`, { ...asTeacher(), json: {} });
    const again = await (await post(`/teacher/groups/${group.id}/restore`, { ...asTeacher(), json: {} })).json();
    expect(again.archived_at).toBeNull();
  });

  test("archiving does not touch is_active, and a deactivated group can still be archived", async () => {
    const group = await createGroup({ is_active: false });
    const body = await (await post(`/teacher/groups/${group.id}/archive`, { ...asTeacher(), json: {} })).json();
    expect(body.is_active).toBe(false);
    expect(body.archived_at).toBeString();

    // And the inverse: archiving a live group leaves it live.
    const live = await createGroup();
    const out = await (await post(`/teacher/groups/${live.id}/archive`, { ...asTeacher(), json: {} })).json();
    expect(out.is_active).toBe(true);
  });

  test("an admin may archive another teacher's group, unlike DELETE — a rival teacher may not", async () => {
    const group = await createGroup();
    expect((await post(`/teacher/groups/${group.id}/archive`, { ...asRival(), json: {} })).status).toBe(403);
    expect((await post(`/teacher/groups/${group.id}/archive`, { ...asAdmin(), json: {} })).status).toBe(200);
    expect((await post(`/teacher/groups/${group.id}/restore`, { ...asAdmin(), json: {} })).status).toBe(200);
    expect((await post("/teacher/groups/999999/archive", { ...asAdmin(), json: {} })).status).toBe(404);
  });

  test("nothing is deleted: lessons and the roster survive a round trip", async () => {
    const group = await createGroup();
    await createLesson(group.id, { name: "Lesson one", lesson_order: 1 });
    await createLesson(group.id, { name: "Lesson two", lesson_order: 2 });
    await enrol(group.id, student.id);
    await enrol(group.id, student2.id);

    await post(`/teacher/groups/${group.id}/archive`, { ...asTeacher(), json: {} });
    const restored = await (await post(`/teacher/groups/${group.id}/restore`, { ...asTeacher(), json: {} })).json();
    expect(restored.lessons.map((l: any) => l.name)).toEqual(["Lesson one", "Lesson two"]);
    expect(restored.student_count).toBe(2);

    const rows = await db
      .select()
      .from(schema.group_enrollments)
      .where(eq(schema.group_enrollments.group_id, group.id));
    expect(rows).toHaveLength(2);
  });

  test("include_archived=abc is a 422, not a silent false", async () => {
    const res = await get("/teacher/groups?include_archived=abc", asTeacher());
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].type).toBe("bool_parsing");
  });
});

// ---------------------------------------------------------------------------------------------
// Course lessons picker
// ---------------------------------------------------------------------------------------------

describe("GET /teacher/groups/{id}/course-lessons", () => {
  test("is empty when the group has no course", async () => {
    const group = await createGroup();
    expect(await (await get(`/teacher/groups/${group.id}/course-lessons`, asTeacher())).json()).toEqual([]);
  });

  test("flattens published lessons in topic then lesson order, numbering from 1", async () => {
    const course = await createCourse();
    const second = await createTopic(course.id, "Second topic", 2);
    const first = await createTopic(course.id, "First topic", 1);
    await createTopicLesson(first.id, "A2", 2);
    await createTopicLesson(first.id, "A1", 1);
    await createTopicLesson(first.id, "Hidden", 3, false);
    await createTopicLesson(second.id, "B1", 1);
    const group = await createGroup({ course_id: course.id });

    const body = await (await get(`/teacher/groups/${group.id}/course-lessons`, asTeacher())).json();
    expect(body.map((l: any) => [l.position, l.topic_title, l.lesson_title])).toEqual([
      [1, "First topic", "A1"],
      [2, "First topic", "A2"],
      [3, "Second topic", "B1"],
    ]);
  });
});

// ---------------------------------------------------------------------------------------------
// Lessons
// ---------------------------------------------------------------------------------------------

describe("group lessons", () => {
  test("POST creates one lesson at the order given", async () => {
    const group = await createGroup();
    const res = await post(`/teacher/groups/${group.id}/lessons`, {
      ...asTeacher(),
      json: { name: "Intro", lesson_order: 7, scheduled_date: dateIn(2), notes: "bring a pencil" },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.lesson_order).toBe(7);
    expect(body.scheduled_date).toBe(dateIn(2));
    expect(body.notes).toBe("bring a pencil");
    expect(body.is_unlocked).toBe(false);
  });

  test("a repeated lesson_order is a 500, not a 400", async () => {
    const group = await createGroup();
    await createLesson(group.id, { lesson_order: 1 });
    const res = await post(`/teacher/groups/${group.id}/lessons`, {
      ...asTeacher(),
      json: { name: "Clash", lesson_order: 1 },
    });
    expect(res.status).toBe(500);
  });

  test("PATCH edits the lesson and refuses one from another group", async () => {
    const group = await createGroup();
    const other = await createGroup({ name: `Other ${MARK}` });
    const lesson = await createLesson(group.id, { name: "Before" });
    const foreign = await createLesson(other.id, { name: "Foreign" });

    const body = await (
      await patch(`/teacher/groups/${group.id}/lessons/${lesson.id}`, {
        ...asTeacher(),
        json: { name: "After", is_conducted: true },
      })
    ).json();
    expect(body.name).toBe("After");
    expect(body.is_conducted).toBe(true);

    const res = await patch(`/teacher/groups/${group.id}/lessons/${foreign.id}`, {
      ...asTeacher(),
      json: { name: "Nope" },
    });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Lesson not found in this group");
  });

  test("unlocking enrols the group's active students into the group's course", async () => {
    const course = await createCourse();
    const group = await createGroup({ course_id: course.id });
    const lesson = await createLesson(group.id);
    await enrol(group.id, student.id);
    await enrol(group.id, student2.id, false);

    const res = await patch(`/teacher/groups/${group.id}/lessons/${lesson.id}`, {
      ...asTeacher(),
      json: { is_unlocked: true },
    });
    expect(res.status).toBe(200);
    expect((await courseEnrolments(student.id)).map((e) => e.course_id)).toEqual([course.id]);
    expect(await courseEnrolments(student2.id)).toEqual([]);
  });

  test("re-sending is_unlocked on an already unlocked lesson enrols without duplicating", async () => {
    const course = await createCourse();
    const group = await createGroup({ course_id: course.id });
    const lesson = await createLesson(group.id, { is_unlocked: true });
    await enrol(group.id, student.id);

    for (let i = 0; i < 2; i++) {
      const res = await patch(`/teacher/groups/${group.id}/lessons/${lesson.id}`, {
        ...asTeacher(),
        json: { is_unlocked: true },
      });
      expect(res.status).toBe(200);
    }
    expect(await courseEnrolments(student.id)).toHaveLength(1);
  });

  test("unlocking a lesson of a group with no course enrols nobody", async () => {
    const group = await createGroup();
    const lesson = await createLesson(group.id);
    await enrol(group.id, student.id);
    await patch(`/teacher/groups/${group.id}/lessons/${lesson.id}`, {
      ...asTeacher(),
      json: { is_unlocked: true },
    });
    expect(await courseEnrolments(student.id)).toEqual([]);
  });

  test("DELETE removes the row and 404s for a foreign lesson", async () => {
    const group = await createGroup();
    const lesson = await createLesson(group.id);
    const res = await del(`/teacher/groups/${group.id}/lessons/${lesson.id}`, asTeacher());
    expect(res.status).toBe(204);
    expect(
      await db.select().from(schema.group_lessons).where(eq(schema.group_lessons.id, lesson.id)),
    ).toEqual([]);
    expect((await del(`/teacher/groups/${group.id}/lessons/${lesson.id}`, asTeacher())).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------
// Students
// ---------------------------------------------------------------------------------------------

describe("group roster", () => {
  test("lists active enrolments only, timed by the enrolment row", async () => {
    const group = await createGroup();
    const row = await enrol(group.id, student.id);
    await enrol(group.id, student2.id, false);

    const body = await (await get(`/teacher/groups/${group.id}/students`, asTeacher())).json();
    expect(body).toHaveLength(1);
    expect(body[0].id).toBe(student.id);
    expect(body[0].full_name).toBe("Test Student");
    expect(body[0].is_active).toBe(true);
    expect(Date.parse(body[0].enrolled_at)).toBe(Date.parse(row.created_at));
  });

  test("an admin adds a student and gets the wall clock back, not the row's", async () => {
    const group = await createGroup();
    const res = await post(`/teacher/groups/${group.id}/students`, {
      ...asAdmin(),
      json: { user_id: student.id },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.id).toBe(student.id);
    expect(body.is_active).toBe(true);
    expect(body.enrolled_at.endsWith("Z")).toBe(true);
  });

  test("adding refuses an unknown id, a non-student and a member already there", async () => {
    const group = await createGroup();
    let res = await post(`/teacher/groups/${group.id}/students`, { ...asAdmin(), json: { user_id: 999999 } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("No student found with that ID");

    res = await post(`/teacher/groups/${group.id}/students`, { ...asAdmin(), json: { user_id: teacher.id } });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("User is not a student");

    await enrol(group.id, student.id);
    res = await post(`/teacher/groups/${group.id}/students`, { ...asAdmin(), json: { user_id: student.id } });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Test Student is already in this group");
  });

  test("the already-in-group message falls back to the email when there is no name", async () => {
    const nameless = await createUser({ email: "nameless@test.com", full_name: null });
    const group = await createGroup();
    await enrol(group.id, nameless.id);
    const res = await post(`/teacher/groups/${group.id}/students`, {
      ...asAdmin(),
      json: { user_id: nameless.id },
    });
    expect((await res.json()).detail).toBe("nameless@test.com is already in this group");
  });

  test("a removed student is reactivated rather than re-inserted", async () => {
    const group = await createGroup();
    const row = await enrol(group.id, student.id, false);
    const res = await post(`/teacher/groups/${group.id}/students`, {
      ...asAdmin(),
      json: { user_id: student.id },
    });
    expect(res.status).toBe(201);
    const rows = await db
      .select()
      .from(schema.group_enrollments)
      .where(eq(schema.group_enrollments.group_id, group.id));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id).toBe(row.id);
    expect(rows[0]!.is_active).toBe(true);
  });

  test("adding enrols into every linked course", async () => {
    const a = await createCourse({ title: `Linked A ${MARK}` });
    const b = await createCourse({ title: `Linked B ${MARK}` });
    const group = await createGroup();
    await linkCourse(group.id, a.id);
    await linkCourse(group.id, b.id);

    await post(`/teacher/groups/${group.id}/students`, { ...asAdmin(), json: { user_id: student.id } });
    const enrolled = (await courseEnrolments(student.id)).map((e) => e.course_id).sort();
    expect(enrolled).toEqual([a.id, b.id].sort());
  });

  test("the legacy single course joins in only once a lesson has been unlocked", async () => {
    const course = await createCourse();
    const locked = await createGroup({ course_id: course.id, unlocked_lesson_count: 0 });
    await post(`/teacher/groups/${locked.id}/students`, { ...asAdmin(), json: { user_id: student.id } });
    expect(await courseEnrolments(student.id)).toEqual([]);

    const open = await createGroup({ name: `Open ${MARK}`, course_id: course.id, unlocked_lesson_count: 2 });
    await post(`/teacher/groups/${open.id}/students`, { ...asAdmin(), json: { user_id: student2.id } });
    expect((await courseEnrolments(student2.id)).map((e) => e.course_id)).toEqual([course.id]);
  });

  test("removing deletes the row and 404s when the student is already out", async () => {
    const group = await createGroup();
    await enrol(group.id, student.id);
    const res = await del(`/teacher/groups/${group.id}/students/${student.id}`, asAdmin());
    expect(res.status).toBe(204);
    expect(
      await db.select().from(schema.group_enrollments).where(eq(schema.group_enrollments.group_id, group.id)),
    ).toEqual([]);

    const again = await del(`/teacher/groups/${group.id}/students/${student.id}`, asAdmin());
    expect(again.status).toBe(404);
    expect((await again.json()).detail).toBe("Student not in this group");
  });

  test("removing takes back the courses the group gave, not an admin's or another group's", async () => {
    const a = await createCourse({ title: `Kick A ${MARK}` });
    const b = await createCourse({ title: `Kick B ${MARK}` });
    const c = await createCourse({ title: `Kick C ${MARK}` });
    const legacy = await createCourse({ title: `Kick L ${MARK}` });
    const group = await createGroup({ course_id: legacy.id, unlocked_lesson_count: 2 });
    await linkCourse(group.id, a.id);
    await linkCourse(group.id, b.id);
    await linkCourse(group.id, c.id);
    // Another group of the same pupil also gives B.
    const other = await createGroup({ name: `Other ${MARK}` });
    await linkCourse(other.id, b.id);
    await enrol(other.id, student.id);

    await post(`/teacher/groups/${group.id}/students`, { ...asAdmin(), json: { user_id: student.id } });
    // C was (also) an admin's enroll.
    await db
      .update(schema.course_enrollments)
      .set({ enrolled_by_admin_id: admin.id })
      .where(and(eq(schema.course_enrollments.user_id, student.id), eq(schema.course_enrollments.course_id, c.id)));
    const ids = async (userId: number) => (await courseEnrolments(userId)).map((e) => e.course_id).sort();
    expect(await ids(student.id)).toEqual([a.id, b.id, c.id, legacy.id].sort());

    expect((await del(`/teacher/groups/${group.id}/students/${student.id}`, asAdmin())).status).toBe(204);
    expect(await ids(student.id)).toEqual([b.id, c.id].sort());
    expect((await (await get(`/courses/${a.id}`, asStudent())).json()).is_enrolled).toBe(false);
  });

  test("an inactive enrolment cannot be removed", async () => {
    const group = await createGroup();
    await enrol(group.id, student.id, false);
    expect((await del(`/teacher/groups/${group.id}/students/${student.id}`, asAdmin())).status).toBe(404);
  });
});

// ---------------------------------------------------------------------------------------------
// The student's own view
// ---------------------------------------------------------------------------------------------

describe("GET /groups/my", () => {
  test("returns the unlocked lessons of each active enrolment", async () => {
    const course = await createCourse({ title: `My course ${MARK}` });
    const group = await createGroup({ course_id: course.id, unlocked_lesson_count: 9 });
    await enrol(group.id, student.id);
    await createLesson(group.id, { name: "Open two", lesson_order: 2, is_unlocked: true });
    await createLesson(group.id, { name: "Open one", lesson_order: 1, is_unlocked: true });
    await createLesson(group.id, { name: "Locked", lesson_order: 3 });

    const body = await (await get("/groups/my", asStudent())).json();
    expect(body).toHaveLength(1);
    expect(body[0].course_title).toBe(`My course ${MARK}`);
    expect(body[0].teacher_name).toBe("Test Teacher");
    // The column, not the length of the list.
    expect(body[0].unlocked_lesson_count).toBe(9);
    expect(body[0].lessons.map((l: any) => l.name)).toEqual(["Open one", "Open two"]);
  });

  test("an inactive enrolment is hidden, a deactivated group is not", async () => {
    const left = await createGroup({ name: `Left ${MARK}` });
    await enrol(left.id, student.id, false);
    const dead = await createGroup({ name: `Dead ${MARK}`, is_active: false });
    await enrol(dead.id, student.id);

    const body = await (await get("/groups/my", asStudent())).json();
    expect(body.map((g: any) => g.name)).toEqual([`Dead ${MARK}`]);
  });
});

// ---------------------------------------------------------------------------------------------
// Admin listings
// ---------------------------------------------------------------------------------------------

describe("admin listings", () => {
  test("/admin/groups spells out the owner of every group", async () => {
    const course = await createCourse({ title: `Shared ${MARK}` });
    const mine = await createGroup({ course_id: course.id });
    await enrol(mine.id, student.id);
    await enrol(mine.id, student2.id, false);
    await createGroup({ teacher_id: rival.id, name: `Rival group ${MARK}` });

    const body = await (await get("/admin/groups", asAdmin())).json();
    const row = body.find((g: any) => g.id === mine.id);
    expect(row.teacher_name).toBe("Test Teacher");
    expect(row.teacher_email).toBe("teacher@test.com");
    expect(row.course_title).toBe(`Shared ${MARK}`);
    expect(row.student_count).toBe(1);
    expect(body.some((g: any) => g.name === `Rival group ${MARK}`)).toBe(true);
  });

  test("/admin/students is ordered by name and dated by the user row", async () => {
    const body = await (await get("/admin/students", asAdmin())).json();
    const ours = body.filter((s: any) => s.email.endsWith("@test.com"));
    expect(ours.map((s: any) => s.full_name)).toEqual(["Another Student", "Test Student"]);
    expect(ours.every((s: any) => s.email !== "teacher@test.com")).toBe(true);
    const mine = ours.find((s: any) => s.id === student.id);
    expect(Date.parse(mine.enrolled_at)).toBe(Date.parse(student.created_at));
  });
});

// ---------------------------------------------------------------------------------------------
// Test access
// ---------------------------------------------------------------------------------------------

describe("group test access", () => {
  test("granting twice is 201 both times, and the second writes nothing", async () => {
    const group = await createGroup();
    const exam = await createTest({ title: `Mock A ${MARK}`, is_mock: true, mock_code: "MA" });

    let res = await post(`/admin/groups/${group.id}/tests`, { ...asAdmin(), json: { test_id: exam.id } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ detail: "Assigned" });

    res = await post(`/admin/groups/${group.id}/tests`, { ...asAdmin(), json: { test_id: exam.id } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ detail: "Already assigned" });

    expect(
      await db.select().from(schema.group_test_access).where(eq(schema.group_test_access.group_id, group.id)),
    ).toHaveLength(1);
  });

  test("an unknown group or test is refused", async () => {
    const group = await createGroup();
    const exam = await createTest({ title: `Mock B ${MARK}` });
    let res = await post("/admin/groups/999999/tests", { ...asAdmin(), json: { test_id: exam.id } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Group not found");

    res = await post(`/admin/groups/${group.id}/tests`, { ...asAdmin(), json: { test_id: 999999 } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");
  });

  test("the grants are listed by title, and revoking answers 200 with a body", async () => {
    const group = await createGroup();
    const second = await createTest({ title: `Mock Z ${MARK}`, is_mock: true });
    const first = await createTest({ title: `Mock A ${MARK}`, is_mock: true, mock_code: "MA" });
    await post(`/admin/groups/${group.id}/tests`, { ...asAdmin(), json: { test_id: second.id } });
    await post(`/admin/groups/${group.id}/tests`, { ...asAdmin(), json: { test_id: first.id } });

    const list = await (await get(`/admin/groups/${group.id}/tests`, asAdmin())).json();
    expect(list.map((t: any) => t.title)).toEqual([`Mock A ${MARK}`, `Mock Z ${MARK}`]);
    expect(list[0].mock_code).toBe("MA");
    expect(list[1].mock_code).toBeNull();

    const res = await del(`/admin/groups/${group.id}/tests/${first.id}`, asAdmin());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ detail: "Removed" });

    const again = await del(`/admin/groups/${group.id}/tests/${first.id}`, asAdmin());
    expect(again.status).toBe(404);
    expect((await again.json()).detail).toBe("Assignment not found");
  });

  test("an unknown group's grant list is empty rather than 404", async () => {
    expect(await (await get("/admin/groups/999999/tests", asAdmin())).json()).toEqual([]);
  });
});

describe("per-user test access", () => {
  test("grant, re-grant, list and revoke", async () => {
    const exam = await createTest({ title: `Mock C ${MARK}` });

    let res = await post(`/admin/users/${student.id}/tests`, { ...asAdmin(), json: { test_id: exam.id } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ detail: "Assigned" });

    res = await post(`/admin/users/${student.id}/tests`, { ...asAdmin(), json: { test_id: exam.id } });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ detail: "Already assigned" });

    expect(await (await get(`/admin/users/${student.id}/tests`, asAdmin())).json()).toEqual([
      { test_id: exam.id },
    ]);

    res = await del(`/admin/users/${student.id}/tests/${exam.id}`, asAdmin());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ detail: "Removed" });
    expect((await del(`/admin/users/${student.id}/tests/${exam.id}`, asAdmin())).status).toBe(404);
  });

  test("an unknown user or test is refused, but listing an unknown user is empty", async () => {
    const exam = await createTest({ title: `Mock D ${MARK}` });
    let res = await post("/admin/users/999999/tests", { ...asAdmin(), json: { test_id: exam.id } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("User not found");

    res = await post(`/admin/users/${student.id}/tests`, { ...asAdmin(), json: { test_id: 999999 } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");

    expect(await (await get("/admin/users/999999/tests", asAdmin())).json()).toEqual([]);
  });
});

describe("GET /admin/mock-tests", () => {
  test("published tests that are flagged mock or merely say so in the title", async () => {
    const flagged = await createTest({ title: `Zebra ${MARK}`, is_mock: true });
    const named = await createTest({ title: `Adaptive MOCK paper ${MARK}` });
    await createTest({ title: `Plain paper ${MARK}` });
    await createTest({ title: `Unpublished mock ${MARK}`, is_published: false, is_mock: true });

    const body = await (await get("/admin/mock-tests", asAdmin())).json();
    const ids = body.map((t: any) => t.id);
    expect(ids).toContain(flagged.id);
    expect(ids).toContain(named.id);
    expect(body.filter((t: any) => t.title.endsWith(MARK))).toHaveLength(2);
    // Ordered by title, so the one beginning with "A" comes first.
    const ours = body.filter((t: any) => t.title.endsWith(MARK));
    expect(ours[0].id).toBe(named.id);
  });
});

// ---------------------------------------------------------------------------------------------
// Course links
// ---------------------------------------------------------------------------------------------

describe("group course links", () => {
  test("linking enrols the group's active students and answers with the course", async () => {
    const course = await createCourse({ title: `Linked ${MARK}` });
    const group = await createGroup();
    await enrol(group.id, student.id);
    await enrol(group.id, student2.id, false);

    const res = await post(`/teacher/groups/${group.id}/courses`, {
      ...asAdmin(),
      json: { course_id: course.id, unlocked_lesson_count: 4 },
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.course_title).toBe(`Linked ${MARK}`);
    expect(body.is_mock_course).toBe(false);
    expect(body.unlocked_lesson_count).toBe(4);

    expect((await courseEnrolments(student.id)).map((e) => e.course_id)).toEqual([course.id]);
    expect(await courseEnrolments(student2.id)).toEqual([]);
  });

  test("a negative unlock count is stored verbatim on create and clamped on patch", async () => {
    const course = await createCourse();
    const group = await createGroup();
    const created = await (
      await post(`/teacher/groups/${group.id}/courses`, {
        ...asAdmin(),
        json: { course_id: course.id, unlocked_lesson_count: -3 },
      })
    ).json();
    expect(created.unlocked_lesson_count).toBe(-3);

    const patched = await (
      await patch(`/teacher/groups/${group.id}/courses/${course.id}`, {
        ...asTeacher(),
        json: { unlocked_lesson_count: -9 },
      })
    ).json();
    expect(patched.unlocked_lesson_count).toBe(0);
  });

  test("linking the same course twice is a 400, and an unknown course a 404", async () => {
    const course = await createCourse();
    const group = await createGroup();
    await linkCourse(group.id, course.id);

    let res = await post(`/teacher/groups/${group.id}/courses`, { ...asAdmin(), json: { course_id: course.id } });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Course already linked to this group");

    res = await post(`/teacher/groups/${group.id}/courses`, { ...asAdmin(), json: { course_id: 999999 } });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Course not found");
  });

  test("the list keeps link order and an unlinked course is a 404 on patch and delete", async () => {
    const first = await createCourse({ title: `Zeta ${MARK}` });
    const second = await createCourse({ title: `Alpha ${MARK}` });
    const group = await createGroup();
    await linkCourse(group.id, first.id);
    await linkCourse(group.id, second.id);

    const body = await (await get(`/teacher/groups/${group.id}/courses`, asTeacher())).json();
    expect(body.map((l: any) => l.course_id)).toEqual([first.id, second.id]);

    const stray = await createCourse({ title: `Stray ${MARK}` });
    let res = await patch(`/teacher/groups/${group.id}/courses/${stray.id}`, {
      ...asTeacher(),
      json: { unlocked_lesson_count: 1 },
    });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Course not linked to this group");

    res = await del(`/teacher/groups/${group.id}/courses/${stray.id}`, asAdmin());
    expect(res.status).toBe(404);
  });

  test("unlinking drops the link but leaves the course enrolments in place", async () => {
    const course = await createCourse();
    const group = await createGroup();
    await enrol(group.id, student.id);
    await post(`/teacher/groups/${group.id}/courses`, { ...asAdmin(), json: { course_id: course.id } });

    const res = await del(`/teacher/groups/${group.id}/courses/${course.id}`, asAdmin());
    expect(res.status).toBe(204);
    expect(await (await get(`/teacher/groups/${group.id}/courses`, asTeacher())).json()).toEqual([]);
    expect(await courseEnrolments(student.id)).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------
// Per-student "Open up to"
// ---------------------------------------------------------------------------------------------

describe("per-student unlocks", () => {
  /** One question in a topic's homework pool: enough for the topic to "have homework". */
  async function giveHomework(topicId: number) {
    const t = await createTest({ title: `Pool bank ${MARK}` });
    const [mod] = await db
      .insert(schema.test_modules)
      .values({ test_id: t.id, section: "MATH", module: "MODULE_1", difficulty: "STANDARD", time_limit_minutes: 35, order_index: 0 })
      .returning();
    const [q] = await db
      .insert(schema.questions)
      .values({
        module_id: mod!.id,
        question_number: 1,
        question_text: "2+2?",
        question_type: "MULTIPLE_CHOICE_MATH",
        options: [
          { id: "A", text: "4" },
          { id: "B", text: "5" },
        ],
        correct_answer: ["A"],
        difficulty: "MEDIUM",
        domain: "ADVANCED_MATH",
        times_answered: 0,
        times_correct: 0,
      })
      .returning();
    await db.insert(schema.homework_pool).values({ topic_id: topicId, question_id: q!.id, order_index: 0 });
  }

  /**
   * Topic A (A1, A2) with homework, topic B (B1) with homework, topic C (C1). `skipsGate` is the
   * course's "Open up to also skips the 70% rule" switch, on here unless a test says otherwise.
   */
  async function setup(groupCount = 1, skipsGate = true) {
    const course = await createCourse({ window_skips_gate: skipsGate });
    const a = await createTopic(course.id, "A", 1);
    const b = await createTopic(course.id, "B", 2);
    const c = await createTopic(course.id, "C", 3);
    await createTopicLesson(a.id, "A1", 1);
    await createTopicLesson(a.id, "A2", 2);
    await createTopicLesson(b.id, "B1", 1);
    await createTopicLesson(c.id, "C1", 1);
    await giveHomework(a.id);
    await giveHomework(b.id);
    const group = await createGroup();
    await enrol(group.id, student.id);
    await enrol(group.id, student2.id);
    await linkCourse(group.id, course.id, groupCount);
    return { course, a, b, c, group };
  }

  const path = (groupId: number, courseId: number) => `/teacher/groups/${groupId}/courses/${courseId}/students`;
  const put = (p: string, count: number, o = asTeacher()) =>
    call("PUT", p, { ...o, json: { unlocked_lesson_count: count } });
  const ownRows = (groupId: number) =>
    db.select().from(schema.group_student_unlocks).where(eq(schema.group_student_unlocks.group_id, groupId));

  test("where the course keeps the 70% gate the window only caps, until the admin's switch", async () => {
    // Window of 3 = A1, A2, B1. The pupil got 50% on A's homework.
    const { course, a, b, group } = await setup(3, false);
    await db.insert(schema.homework_attempts).values({
      user_id: student.id, topic_id: a.id, started_at: daysAgo(1), completed_at: daysAgo(1), score_correct: 5, score_total: 10,
    });
    const accessOfB = async () =>
      (await (await get(`/courses/${course.id}`, asStudent())).json()).topics.find((t: any) => t.id === b.id);

    const links = await (await get(`/teacher/groups/${group.id}/courses`, asTeacher())).json();
    expect(links[0]).toMatchObject({ window_skips_gate: false, unlocked_lesson_count: 3 });

    // B stays behind A's 70% although the window reaches it, so nothing was let past: no flags,
    // and every topic can still be opened one by one.
    expect(await accessOfB()).toMatchObject({ is_accessible: false, opened_below_pass: false });
    const list = await (await get(path(group.id, course.id), asTeacher())).json();
    expect(list.group_window_topic_ids).toEqual([]);
    expect(list.students.find((s: any) => s.student_id === student.id)).toMatchObject({
      effective_unlocked: 3,
      below_pass: [],
      window_topic_ids: [],
    });

    // The admin turns the switch on: the same window opens B, flagged.
    const res = await patch(`/courses/${course.id}`, { ...asAdmin(), json: { window_skips_gate: true } });
    expect(res.status).toBe(200);
    expect((await res.json()).window_skips_gate).toBe(true);
    expect(await accessOfB()).toMatchObject({ is_accessible: true, opened_below_pass: true });
    const after = await (await get(path(group.id, course.id), asTeacher())).json();
    expect(after.students.find((s: any) => s.student_id === student.id).below_pass).toEqual([
      { topic_id: a.id, topic_title: "A", best_pct: 50 },
    ]);
  });

  test("opening further for one pupil widens their window only, and flags a homework under 70%", async () => {
    const { course, a, group } = await setup(1);
    await db.insert(schema.homework_attempts).values({
      user_id: student.id, topic_id: a.id, started_at: daysAgo(1), completed_at: daysAgo(1), score_correct: 5, score_total: 10,
    });

    const before = await (await get(path(group.id, course.id), asTeacher())).json();
    expect(before.group_unlocked).toBe(1);
    expect(before.total_lessons).toBe(4);
    expect(before.students.map((s: any) => s.full_name)).toEqual(["Another Student", "Test Student"]);
    const mine = before.students.find((s: any) => s.student_id === student.id);
    expect(mine).toMatchObject({
      own_unlocked: null,
      effective_unlocked: 1,
      unlocked_through: { lesson_title: "A1", topic_title: "A" },
      below_pass: [],
    });

    const res = await put(`${path(group.id, course.id)}/${student.id}`, 3);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      student_id: student.id,
      own_unlocked: 3,
      effective_unlocked: 3,
      unlocked_through: { lesson_title: "B1", topic_title: "B" },
      below_pass: [{ topic_id: a.id, topic_title: "A", best_pct: 50 }],
    });

    // The other pupil still follows the group.
    const after = await (await get(path(group.id, course.id), asTeacher())).json();
    const theirs = after.students.find((s: any) => s.student_id === student2.id);
    expect(theirs).toMatchObject({ own_unlocked: null, effective_unlocked: 1, below_pass: [] });

    // An admin may do it too; a homework never sat reads as "not done".
    const viaAdmin = await (await put(`${path(group.id, course.id)}/${student2.id}`, 4, asAdmin())).json();
    expect(viaAdmin.below_pass.map((b: any) => [b.topic_title, b.best_pct])).toEqual([
      ["A", null],
      ["B", null],
    ]);

    // Back to the group's count or below: the row goes and the pupil follows the group again.
    const reset = await (await put(`${path(group.id, course.id)}/${student.id}`, 1)).json();
    expect(reset).toMatchObject({ own_unlocked: null, effective_unlocked: 1, below_pass: [] });
    expect((await ownRows(group.id)).map((r) => r.student_id)).toEqual([student2.id]);
  });

  test("another teacher's group is a 403; a mock course a 400; a pupil outside the group or an unlinked course a 404", async () => {
    const { course, group } = await setup(1);
    expect((await get(path(group.id, course.id), asRival())).status).toBe(403);
    expect((await put(`${path(group.id, course.id)}/${student.id}`, 3, asRival())).status).toBe(403);
    expect((await get(path(group.id, course.id), asStudent())).status).toBe(403);

    const outsider = await createUser({ email: "outsider@test.com", full_name: "Outsider" });
    let res = await put(`${path(group.id, course.id)}/${outsider.id}`, 3);
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Student not in this group");

    const stray = await createCourse({ title: `Stray ${MARK}` });
    res = await get(path(group.id, stray.id), asTeacher());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Course not linked to this group");

    expect((await put(`${path(group.id, course.id)}/${student.id}`, 9_999_999_999)).status).toBe(422);

    const mock = await createCourse({ title: `Mock ${MARK}`, is_mock_course: true });
    await linkCourse(group.id, mock.id, 1);
    res = await put(`${path(group.id, mock.id)}/${student.id}`, 3);
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Mock tests open for the whole group only");
  });

  test("raising the group's count past a pupil's own drops it; unlinking drops them all", async () => {
    const { course, group } = await setup(1);
    await put(`${path(group.id, course.id)}/${student.id}`, 2);
    await put(`${path(group.id, course.id)}/${student2.id}`, 4);

    await patch(`/teacher/groups/${group.id}/courses/${course.id}`, {
      ...asTeacher(),
      json: { unlocked_lesson_count: 2 },
    });
    expect((await ownRows(group.id)).map((r) => [r.student_id, r.unlocked_lesson_count])).toEqual([
      [student2.id, 4],
    ]);

    await del(`/teacher/groups/${group.id}/courses/${course.id}`, asAdmin());
    expect(await ownRows(group.id)).toEqual([]);
  });

  test("analytics count each pupil's own window and list the homeworks it skipped", async () => {
    const { course, a, group } = await setup(1);
    await db.insert(schema.homework_attempts).values({
      user_id: student.id, topic_id: a.id, started_at: daysAgo(1), completed_at: daysAgo(1), score_correct: 6, score_total: 10,
    });
    await put(`${path(group.id, course.id)}/${student.id}`, 3);

    const rows = await (await get(`/teacher/groups/${group.id}/analytics`, asTeacher())).json();
    const mine = rows.find((r: any) => r.user_id === student.id).courses[0];
    const theirs = rows.find((r: any) => r.user_id === student2.id).courses[0];
    expect(mine.unlocked_lesson_count).toBe(3);
    expect(mine.below_pass).toEqual([{ topic_id: a.id, topic_title: "A", best_pct: 60 }]);
    expect(theirs.unlocked_lesson_count).toBe(1);
    expect(theirs.below_pass).toEqual([]);
  });

  // ----- one lesson opened for one pupil -----

  const opens = (groupId: number) =>
    db.select().from(schema.group_student_topic_opens).where(eq(schema.group_student_topic_opens.group_id, groupId));

  test("opening one topic for one pupil opens its lessons and skips the 70% gate, window untouched", async () => {
    const { course, a, b, c, group } = await setup(1);
    const topicUrl = (studentId: number, topicId: number) => `${path(group.id, course.id)}/${studentId}/topics/${topicId}`;
    const lessonsOf = async (topicId: number) =>
      (await (await get(`/courses/${course.id}/topics/${topicId}`, asStudent())).json()).lessons.map(
        (l: any) => l.is_locked,
      );
    const accessOf = async (topicId: number) =>
      (await (await get(`/courses/${course.id}`, asStudent())).json()).topics.find((t: any) => t.id === topicId);

    // The window is A1 only: C is capped and shut behind B's homework.
    expect(await lessonsOf(c.id)).toEqual([true]);
    expect((await accessOf(c.id)).is_accessible).toBe(false);

    const list = await (await get(path(group.id, course.id), asTeacher())).json();
    expect(list.topics).toEqual([
      { topic_id: a.id, topic_title: "A", lesson_count: 2 },
      { topic_id: b.id, topic_title: "B", lesson_count: 1 },
      { topic_id: c.id, topic_title: "C", lesson_count: 1 },
    ]);
    expect(list.students[0]).toMatchObject({ opened_topics: [], window_topic_ids: [] });

    const res = await call("PUT", topicUrl(student.id, c.id), asTeacher());
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      student_id: student.id,
      own_unlocked: null,
      effective_unlocked: 1,
      opened_topics: [{ topic_id: c.id, topic_title: "C" }],
    });
    // Idempotent.
    expect((await call("PUT", topicUrl(student.id, c.id), asAdmin())).status).toBe(200);
    expect((await opens(group.id)).map((r) => [r.student_id, r.topic_id])).toEqual([[student.id, c.id]]);

    expect(await lessonsOf(c.id)).toEqual([false]);
    expect(await accessOf(c.id)).toMatchObject({ is_accessible: true, opened_below_pass: true });
    // Only C: B and A2 stay where the window left them.
    expect(await lessonsOf(b.id)).toEqual([true]);
    expect((await accessOf(b.id)).is_accessible).toBe(false);
    expect(await lessonsOf(a.id)).toEqual([false, true]);

    // A wider window lists what it opens in full.
    const wider = await (await put(`${path(group.id, course.id)}/${student.id}`, 3)).json();
    expect(wider.window_topic_ids).toEqual([a.id, b.id]);
    expect(wider.opened_topics).toEqual([{ topic_id: c.id, topic_title: "C" }]);
    await put(`${path(group.id, course.id)}/${student.id}`, 1);

    // Closing it shuts C again.
    const closed = await (await del(topicUrl(student.id, c.id), asTeacher())).json();
    expect(closed.opened_topics).toEqual([]);
    expect(await lessonsOf(c.id)).toEqual([true]);
    expect((await accessOf(c.id)).is_accessible).toBe(false);
    expect(await opens(group.id)).toEqual([]);
  });

  test("one-topic opens: guarded like the window, and unlinking the course drops them", async () => {
    const { course, c, group } = await setup(1);
    const topicUrl = (studentId: number, topicId: number) => `${path(group.id, course.id)}/${studentId}/topics/${topicId}`;

    expect((await call("PUT", topicUrl(student.id, c.id), asRival())).status).toBe(403);
    expect((await call("PUT", topicUrl(student.id, c.id), asStudent())).status).toBe(403);

    const outsider = await createUser({ email: "outsider@test.com", full_name: "Outsider" });
    let res = await call("PUT", topicUrl(outsider.id, c.id), asTeacher());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Student not in this group");

    const other = await createCourse({ title: `Other ${MARK}` });
    const foreign = await createTopic(other.id, "Elsewhere", 1);
    res = await call("PUT", topicUrl(student.id, foreign.id), asTeacher());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Topic not found");

    const mock = await createCourse({ title: `Mock ${MARK}`, is_mock_course: true });
    await linkCourse(group.id, mock.id, 1);
    const mockTopic = await createTopic(mock.id, "Mock 1", 1);
    res = await call("PUT", `${path(group.id, mock.id)}/${student.id}/topics/${mockTopic.id}`, asTeacher());
    expect(res.status).toBe(400);

    expect((await call("PUT", topicUrl(student.id, c.id), asTeacher())).status).toBe(200);
    expect((await call("PUT", topicUrl(student2.id, c.id), asTeacher())).status).toBe(200);
    // The other pupil's open is their own.
    const rows = await (await get(path(group.id, course.id), asTeacher())).json();
    expect(rows.students.map((s: any) => s.opened_topics.length)).toEqual([1, 1]);

    await del(`/teacher/groups/${group.id}/courses/${course.id}`, asAdmin());
    expect(await opens(group.id)).toEqual([]);
  });

  // ----- one lesson opened for the whole group -----

  const groupOpens = (groupId: number) =>
    db.select().from(schema.group_topic_opens).where(eq(schema.group_topic_opens.group_id, groupId));

  test("opening one topic for the whole group opens it for every pupil, later joiners too", async () => {
    const { course, a, b, c, group } = await setup(1);
    const groupUrl = (topicId: number) => `/teacher/groups/${group.id}/courses/${course.id}/topics/${topicId}`;
    const lessonsOf = async (topicId: number, o = asStudent()) =>
      (await (await get(`/courses/${course.id}/topics/${topicId}`, o)).json()).lessons.map((l: any) => l.is_locked);
    const accessOf = async (topicId: number, o = asStudent()) =>
      (await (await get(`/courses/${course.id}`, o)).json()).topics.find((t: any) => t.id === topicId);
    const asStudent2 = { headers: authHeaders(await tokenFor(student2)) };

    const before = await (await get(path(group.id, course.id), asTeacher())).json();
    expect(before).toMatchObject({ group_opened_topics: [], group_window_topic_ids: [] });
    expect(await lessonsOf(c.id)).toEqual([true]);

    const res = await call("PUT", groupUrl(c.id), asTeacher());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.group_opened_topics).toEqual([{ topic_id: c.id, topic_title: "C" }]);
    expect(body.group_unlocked).toBe(1);
    expect(body.students).toHaveLength(2);
    // It is the group's, not each pupil's own.
    expect(body.students.map((s: any) => s.opened_topics)).toEqual([[], []]);
    // Idempotent, and an admin may do it too.
    expect((await call("PUT", groupUrl(c.id), asAdmin())).status).toBe(200);
    expect((await groupOpens(group.id)).map((r) => r.topic_id)).toEqual([c.id]);

    for (const o of [asStudent(), asStudent2]) {
      expect(await lessonsOf(c.id, o)).toEqual([false]);
      expect(await accessOf(c.id, o)).toMatchObject({ is_accessible: true, opened_below_pass: true });
      // Only C: B and A2 stay where the window left them.
      expect(await lessonsOf(b.id, o)).toEqual([true]);
      expect(await lessonsOf(a.id, o)).toEqual([false, true]);
    }

    // A pupil who joins afterwards gets it as well; one who leaves no longer has it (they fall
    // back to the course's own rules, which are not this test's business).
    const late = await createUser({ email: "late-joiner@test.com", full_name: "Late Joiner" });
    await enrol(group.id, late.id);
    const asLate = { headers: authHeaders(await tokenFor(late)) };
    expect(await lessonsOf(c.id, asLate)).toEqual([false]);
    expect([...(await openedTopics(late.id, course.id))]).toEqual([c.id]);
    await db
      .update(schema.group_enrollments)
      .set({ is_active: false })
      .where(eq(schema.group_enrollments.student_id, late.id));
    expect([...(await openedTopics(late.id, course.id))]).toEqual([]);

    // The group's own window lists what it opens in full.
    await patch(`/teacher/groups/${group.id}/courses/${course.id}`, { ...asTeacher(), json: { unlocked_lesson_count: 3 } });
    const wider = await (await get(path(group.id, course.id), asTeacher())).json();
    expect(wider.group_window_topic_ids).toEqual([a.id, b.id]);
    await patch(`/teacher/groups/${group.id}/courses/${course.id}`, { ...asTeacher(), json: { unlocked_lesson_count: 1 } });

    // Closing it shuts C again for everybody.
    const closed = await (await del(groupUrl(c.id), asTeacher())).json();
    expect(closed.group_opened_topics).toEqual([]);
    expect(await groupOpens(group.id)).toEqual([]);
    for (const o of [asStudent(), asStudent2]) {
      expect(await lessonsOf(c.id, o)).toEqual([true]);
      expect((await accessOf(c.id, o)).is_accessible).toBe(false);
    }
  });

  test("group-wide opens: guarded, a pupil's own open outlives the group's, unlinking drops them", async () => {
    const { course, c, group } = await setup(1);
    const groupUrl = (topicId: number) => `/teacher/groups/${group.id}/courses/${course.id}/topics/${topicId}`;

    expect((await call("PUT", groupUrl(c.id), asRival())).status).toBe(403);
    expect((await call("PUT", groupUrl(c.id), asStudent())).status).toBe(403);
    expect((await call("DELETE", groupUrl(c.id), asRival())).status).toBe(403);

    const other = await createCourse({ title: `Other ${MARK}` });
    const foreign = await createTopic(other.id, "Elsewhere", 1);
    let res = await call("PUT", groupUrl(foreign.id), asTeacher());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Topic not found");

    res = await call("PUT", `/teacher/groups/${group.id}/courses/${other.id}/topics/${foreign.id}`, asTeacher());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Course not linked to this group");

    const mock = await createCourse({ title: `Mock ${MARK}`, is_mock_course: true });
    await linkCourse(group.id, mock.id, 1);
    const mockTopic = await createTopic(mock.id, "Mock 1", 1);
    res = await call("PUT", `/teacher/groups/${group.id}/courses/${mock.id}/topics/${mockTopic.id}`, asTeacher());
    expect(res.status).toBe(400);

    // Opened for one pupil and for the group: closing the group's leaves the pupil's.
    await call("PUT", `${path(group.id, course.id)}/${student.id}/topics/${c.id}`, asTeacher());
    await call("PUT", groupUrl(c.id), asTeacher());
    await del(groupUrl(c.id), asTeacher());
    const lessons = (await (await get(`/courses/${course.id}/topics/${c.id}`, asStudent())).json()).lessons;
    expect(lessons.map((l: any) => l.is_locked)).toEqual([false]);

    await call("PUT", groupUrl(c.id), asTeacher());
    expect(await groupOpens(group.id)).toHaveLength(1);
    await del(`/teacher/groups/${group.id}/courses/${course.id}`, asAdmin());
    expect(await groupOpens(group.id)).toEqual([]);
    expect(await opens(group.id)).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------
// Analytics
// ---------------------------------------------------------------------------------------------

describe("group analytics", () => {
  test("an unknown group is an empty list under /admin and a 404 under /teacher", async () => {
    expect(await (await get("/admin/groups/999999/analytics", asAdmin())).json()).toEqual([]);
    expect((await get("/teacher/groups/999999/analytics", asTeacher())).status).toBe(404);
  });

  test("a group with no active enrolments is empty", async () => {
    const group = await createGroup();
    await enrol(group.id, student.id, false);
    expect(await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json()).toEqual([]);
  });

  test("students show up with no courses when nothing is linked yet", async () => {
    const group = await createGroup();
    const row = await enrol(group.id, student.id);
    const body = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    expect(body).toHaveLength(1);
    expect(body[0].user_id).toBe(student.id);
    expect(body[0].email).toBe("student@test.com");
    expect(body[0].courses).toEqual([]);
    expect(Date.parse(body[0].enrolled_at)).toBe(Date.parse(row.created_at));
  });

  test("total_lessons is the unlocked window, and completions are counted inside it", async () => {
    const course = await createCourse();
    const topic = await createTopic(course.id, "Only topic", 1);
    const lessons = [];
    for (let i = 1; i <= 5; i++) lessons.push(await createTopicLesson(topic.id, `L${i}`, i));
    const group = await createGroup();
    await enrol(group.id, student.id);
    await linkCourse(group.id, course.id, 3);

    // One completion inside the window, one outside it.
    await db.insert(schema.lesson_completions).values([
      { user_id: student.id, lesson_id: lessons[0]!.id, completed_at: daysAgo(1) },
      { user_id: student.id, lesson_id: lessons[4]!.id, completed_at: daysAgo(1) },
    ]);

    const [row] = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    const c = row.courses[0];
    expect(c.unlocked_lesson_count).toBe(3);
    expect(c.total_lessons).toBe(3);
    expect(c.lessons_completed).toBe(1);
    expect(c.current_topic).toBe("Only topic");
    expect(c.status).toBe("active");
  });

  test("an unlock count of zero closes the window entirely", async () => {
    const course = await createCourse();
    const topic = await createTopic(course.id, "T", 1);
    await createTopicLesson(topic.id, "L1", 1);
    const group = await createGroup();
    await enrol(group.id, student.id);
    await linkCourse(group.id, course.id, 0);

    const [row] = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    expect(row.courses[0].total_lessons).toBe(0);
    expect(row.courses[0].lessons_completed).toBe(0);
    expect(row.courses[0].last_activity).toBeNull();
    expect(row.courses[0].status).toBe("inactive");
  });

  test("submitting homework marks the topic's lessons complete and averages the scores", async () => {
    const course = await createCourse();
    const first = await createTopic(course.id, "First", 1);
    const second = await createTopic(course.id, "Second", 2);
    await createTopicLesson(first.id, "A1", 1);
    await createTopicLesson(first.id, "A2", 2);
    await createTopicLesson(second.id, "B1", 1);
    const group = await createGroup();
    await enrol(group.id, student.id);
    await linkCourse(group.id, course.id, 3);

    await db.insert(schema.homework_attempts).values([
      { user_id: student.id, topic_id: first.id, started_at: daysAgo(2), completed_at: daysAgo(2), score_correct: 7, score_total: 10 },
      { user_id: student.id, topic_id: first.id, started_at: daysAgo(1), completed_at: daysAgo(1), score_correct: 9, score_total: 10 },
      // Scoreless attempts count for the clock but never for the average.
      { user_id: student.id, topic_id: second.id, started_at: daysAgo(1), completed_at: daysAgo(1), score_correct: 0, score_total: 0 },
    ]);

    const [row] = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    const c = row.courses[0];
    // Both lessons of "First" and the one of "Second" are now complete.
    expect(c.lessons_completed).toBe(3);
    expect(c.current_topic).toBeNull();
    expect(c.homework_avg).toBe(80);
    expect(c.status).toBe("active");
    // Each homework on its own: the first try, the best, and how many tries.
    expect(c.homeworks.map((h: any) => [h.topic_title, h.first_pct, h.best_pct, h.attempts])).toEqual([
      ["First", 70, 90, 2],
      ["Second", null, null, 1],
    ]);
  });

  test("the homework clock is shared across a student's courses", async () => {
    const withWork = await createCourse({ title: `Worked ${MARK}` });
    const idle = await createCourse({ title: `Idle ${MARK}` });
    const topic = await createTopic(withWork.id, "T", 1);
    const idleTopic = await createTopic(idle.id, "Idle topic", 1);
    await createTopicLesson(idleTopic.id, "X", 1);
    const group = await createGroup();
    await enrol(group.id, student.id);
    await linkCourse(group.id, withWork.id, 1);
    await linkCourse(group.id, idle.id, 1);

    await db.insert(schema.homework_attempts).values({
      user_id: student.id,
      topic_id: topic.id,
      started_at: daysAgo(1),
      completed_at: daysAgo(1),
      score_correct: 5,
      score_total: 10,
    });

    const [row] = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    const idleCourse = row.courses.find((c: any) => c.course_id === idle.id);
    expect(idleCourse.lessons_completed).toBe(0);
    // No work was done here, yet the course reads as active.
    expect(idleCourse.last_activity).not.toBeNull();
    expect(idleCourse.status).toBe("active");
  });

  test("a mock course shows at least three tests and counts a retaken test once", async () => {
    const mock = await createCourse({ title: `Mock course ${MARK}`, is_mock_course: true });
    const exam = await createTest({
      title: `Mock exam ${MARK}`,
      is_mock: true,
      in_mock_course: true,
      mock_course_id: mock.id,
    });
    const group = await createGroup();
    await enrol(group.id, student.id);
    await linkCourse(group.id, mock.id, 1);

    await db.insert(schema.test_attempts).values([
      { user_id: student.id, test_id: exam.id, status: "COMPLETED", started_at: daysAgo(4), completed_at: daysAgo(4), current_question_number: 1, total_score: 1250, reading_writing_scaled_score: 620, math_scaled_score: 630 },
      { user_id: student.id, test_id: exam.id, status: "COMPLETED", started_at: daysAgo(5), completed_at: daysAgo(5), current_question_number: 1, total_score: 1100, reading_writing_scaled_score: 550, math_scaled_score: 550 },
    ]);

    const [row] = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    const c = row.courses[0];
    expect(c.is_mock_course).toBe(true);
    expect(c.unlocked_lesson_count).toBe(1);
    // The floor of three beats the unlock count of one.
    expect(c.total_lessons).toBe(3);
    // Two sittings of the same test are one test done.
    expect(c.lessons_completed).toBe(1);
    expect(c.homework_avg).toBeNull();
    expect(c.status).toBe("slow"); // four days ago
    // The scores are the first sitting's (five days ago); the retake only shows as the best.
    expect(c.mock_scores).toHaveLength(1);
    expect(c.mock_scores[0]).toMatchObject({
      test_id: exam.id,
      scope: "full",
      total_score: 1100,
      rw_score: 550,
      math_score: 550,
      best_total: 1250,
      attempts: 2,
    });
  });

  test("time spent adds up homework, mocks and other tests, each attempt capped", async () => {
    const course = await createCourse();
    const topic = await createTopic(course.id, "T", 1);
    await createTopicLesson(topic.id, "L", 1);
    const group = await createGroup();
    await enrol(group.id, student.id);
    await linkCourse(group.id, course.id, 1);

    const base = Date.now() - 3 * 86_400_000;
    const at = (minutes: number) => new Date(base + minutes * 60_000).toISOString();

    await db.insert(schema.homework_attempts).values([
      { user_id: student.id, topic_id: topic.id, started_at: at(0), completed_at: at(30), score_correct: 1, score_total: 2 },
      // Left open for ten hours: counts as the two-hour cap.
      { user_id: student.id, topic_id: topic.id, started_at: at(60), completed_at: at(660), score_correct: 1, score_total: 2 },
      // Never submitted: no time.
      { user_id: student.id, topic_id: topic.id, started_at: at(700), score_correct: 0, score_total: 0 },
    ]);

    const mockExam = await createTest({ title: `Timed mock ${MARK}`, in_mock_course: true });
    const practice = await createTest({ title: `Practice ${MARK}` });
    const [m1, m2] = await db
      .insert(schema.test_modules)
      .values([
        { test_id: mockExam.id, section: "MATH", module: "MODULE_1", difficulty: "STANDARD", time_limit_minutes: 35, order_index: 0 },
        { test_id: mockExam.id, section: "MATH", module: "MODULE_2", difficulty: "STANDARD", time_limit_minutes: 35, order_index: 1 },
      ])
      .returning();
    const [mockAttempt] = await db
      .insert(schema.test_attempts)
      .values({ user_id: student.id, test_id: mockExam.id, status: "COMPLETED", started_at: at(0), completed_at: at(300), current_question_number: 1 })
      .returning();
    // The module timers win over the five hours between start and finish.
    await db.insert(schema.module_results).values([
      { attempt_id: mockAttempt!.id, module_id: m1!.id, correct_count: 0, total_count: 0, time_spent_seconds: 1800 },
      { attempt_id: mockAttempt!.id, module_id: m2!.id, correct_count: 0, total_count: 0, time_spent_seconds: 1800 },
    ]);
    await db.insert(schema.test_attempts).values([
      // No timers recorded: start to finish.
      { user_id: student.id, test_id: practice.id, status: "COMPLETED", started_at: at(0), completed_at: at(45), current_question_number: 1 },
      { user_id: student.id, test_id: practice.id, status: "IN_PROGRESS", started_at: at(100), current_question_number: 1 },
    ]);

    const [row] = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    expect(row.time_spent).toEqual({ homework_minutes: 150, mock_minutes: 60, test_minutes: 45, total_minutes: 255 });
  });

  test("the prediction averages the latest three full mocks, first sittings only", async () => {
    const group = await createGroup(); // no courses linked: the early-return path
    await enrol(group.id, student.id);
    await enrol(group.id, student2.id);

    const exams = [];
    for (let i = 1; i <= 5; i++) {
      exams.push(await createTest({ title: `Predict ${i} ${MARK}`, in_mock_course: true }));
    }
    const sit = (testId: number, days: number, total: number, scope?: string) => ({
      user_id: student.id,
      test_id: testId,
      status: "COMPLETED" as const,
      started_at: daysAgo(days),
      completed_at: daysAgo(days),
      current_question_number: 1,
      total_score: total,
      ...(scope ? { domain_breakdown: { _config: { scope } } } : {}),
    });
    await db.insert(schema.test_attempts).values([
      sit(exams[0]!.id, 10, 1000),
      sit(exams[1]!.id, 9, 1200),
      sit(exams[2]!.id, 8, 1300),
      sit(exams[3]!.id, 7, 1410),
      // A retake of the oldest, newer than all of them: not a first sitting.
      sit(exams[0]!.id, 1, 1600),
      // The newest of all, but only the RW half.
      sit(exams[4]!.id, 0, 700, "rw_only"),
    ]);
    // One mock alone predicts nothing.
    await db.insert(schema.test_attempts).values({
      ...sit(exams[0]!.id, 2, 1500),
      user_id: student2.id,
    });

    const body = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    const me = body.find((s: any) => s.user_id === student.id);
    const other = body.find((s: any) => s.user_id === student2.id);
    // (1200 + 1300 + 1410) / 3 = 1303.3 → 1300.
    expect(me.predicted_score).toBe(1300);
    expect(me.predicted_from).toBe(3);
    expect(me.courses).toEqual([]);
    expect(other.predicted_score).toBeNull();
    expect(other.predicted_from).toBe(0);
    expect(other.time_spent.total_minutes).toBe(0);
  });

  test("a mock course counts only the sittings of tests filed in it", async () => {
    const main = await createCourse({ title: `Mock main ${MARK}`, is_mock_course: true });
    const y2026 = await createCourse({ title: `Mock 2026 ${MARK}`, is_mock_course: true });
    const elsewhere = await createTest({
      title: `Main mock ${MARK}`,
      in_mock_course: true,
      mock_course_id: main.id,
    });
    const group = await createGroup();
    await enrol(group.id, student.id);
    await linkCourse(group.id, y2026.id, 1);
    await db.insert(schema.test_attempts).values({
      user_id: student.id, test_id: elsewhere.id, status: "COMPLETED",
      started_at: daysAgo(1), completed_at: daysAgo(1), current_question_number: 1,
    });

    const [row] = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    const c = row.courses[0];
    expect(c.course_id).toBe(y2026.id);
    expect(c.lessons_completed).toBe(0);
    expect(c.last_activity).toBeNull();
  });

  test("worst-status students sort to the top", async () => {
    const course = await createCourse();
    const topic = await createTopic(course.id, "T", 1);
    const lesson = await createTopicLesson(topic.id, "L", 1);
    const group = await createGroup();
    // The idle student is enrolled first, so only the sort can move them down.
    await enrol(group.id, student2.id);
    await enrol(group.id, student.id);
    await linkCourse(group.id, course.id, 1);
    await db.insert(schema.lesson_completions).values({
      user_id: student.id,
      lesson_id: lesson.id,
      completed_at: daysAgo(0),
    });

    const body = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    expect(body.map((s: any) => s.user_id)).toEqual([student2.id, student.id]);
    expect(body[0].courses[0].status).toBe("inactive");
    expect(body[1].courses[0].status).toBe("active");
  });

  test("the teacher route is the same figures behind the ownership check", async () => {
    const group = await createGroup();
    await enrol(group.id, student.id);
    const mine = await (await get(`/teacher/groups/${group.id}/analytics`, asTeacher())).json();
    const theirs = await (await get(`/admin/groups/${group.id}/analytics`, asAdmin())).json();
    expect(mine).toEqual(theirs);
    expect((await get(`/teacher/groups/${group.id}/analytics`, asRival())).status).toBe(403);
  });
});
