/**
 * The three student-facing routes behind the "My classes" page: `GET /groups/my` out of
 * teacher.py, and `POST /counselor/join` + `GET /counselor/my-class` out of counselor.py.
 *
 * Neither file has a pytest suite, so this one is written against the Python source: the order
 * the four join failures are checked in, the Uzbek wording of each, the bare `null` that
 * `my-class` answers with, and the fact that a group's lessons arrive filtered to the unlocked
 * ones while `unlocked_lesson_count` keeps reporting the column instead of the list length.
 *
 * Fixture rows carry a `[bun-test]` marker in their name so cleanup can find them again.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
  createUser,
  get,
  post,
  testAdmin,
  testStudent,
  testTeacher,
  tokenFor,
  type DbUser,
} from "./helpers";

const MARK = "[bun-test]";

let student: DbUser;
let studentToken: string;
let teacher: DbUser;
let teacherToken: string;

const asStudent = () => ({ headers: authHeaders(studentToken) });
const asTeacher = () => ({ headers: authHeaders(teacherToken) });

async function cleanupClasses() {
  // Lessons and enrolments cascade from the group; members cascade from the class.
  await db.delete(schema.teacher_groups).where(like(schema.teacher_groups.name, `%${MARK}`));
  await db.delete(schema.counselor_classes).where(like(schema.counselor_classes.name, `%${MARK}`));
  await db.delete(schema.courses).where(like(schema.courses.title, `%${MARK}`));
}

beforeEach(async () => {
  await cleanup();
  await cleanupClasses();
  student = await testStudent();
  studentToken = await tokenFor(student);
  teacher = await testTeacher();
  teacherToken = await tokenFor(teacher);
});

afterAll(async () => {
  await cleanup();
  await cleanupClasses();
});

const stamp = () => new Date().toISOString();

async function createGroup(o: {
  teacherId: number;
  name?: string;
  description?: string | null;
  sat_exam_date?: string | null;
  schedule_days?: string[] | null;
  lessons_per_week?: number;
  unlocked_lesson_count?: number;
  courseId?: number | null;
}) {
  const now = stamp();
  const [group] = await db
    .insert(schema.teacher_groups)
    .values({
      teacher_id: o.teacherId,
      course_id: o.courseId ?? null,
      name: o.name ?? `Group A ${MARK}`,
      description: o.description === undefined ? "Morning group" : o.description,
      sat_exam_date: o.sat_exam_date === undefined ? "2026-12-05" : o.sat_exam_date,
      schedule_days: o.schedule_days === undefined ? ["monday", "wednesday"] : o.schedule_days,
      lessons_per_week: o.lessons_per_week ?? 2,
      unlocked_lesson_count: o.unlocked_lesson_count ?? 0,
      is_active: true,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return group!;
}

async function createLesson(groupId: number, order: number, unlocked: boolean, name?: string) {
  const now = stamp();
  const [lesson] = await db
    .insert(schema.group_lessons)
    .values({
      group_id: groupId,
      name: name ?? `Lesson ${order}`,
      lesson_order: order,
      scheduled_date: "2026-10-01",
      is_conducted: false,
      is_unlocked: unlocked,
      notes: null,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return lesson!;
}

async function enroll(groupId: number, studentId: number, isActive = true) {
  const now = stamp();
  await db.insert(schema.group_enrollments).values({
    group_id: groupId,
    student_id: studentId,
    is_active: isActive,
    created_at: now,
    updated_at: now,
  });
}

async function createCourse(title = `Linked Course ${MARK}`) {
  const now = stamp();
  const [course] = await db
    .insert(schema.courses)
    .values({
      title,
      description: null,
      cover_color: "#00356B",
      cover_image_url: null,
      order_index: 0,
      is_published: true,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return course!;
}

async function createClass(o: {
  counselorId: number;
  code: string;
  name?: string;
  active?: boolean;
}) {
  const now = stamp();
  const [cls] = await db
    .insert(schema.counselor_classes)
    .values({
      counselor_id: o.counselorId,
      name: o.name ?? `Evening Class ${MARK}`,
      description: "A class",
      join_code: o.code,
      is_active: o.active ?? true,
      created_at: now,
      updated_at: now,
    })
    .returning();
  return cls!;
}

/** `createUser` hands out a FREE subscription; joining a class needs a paid one. */
async function upgrade(userId: number, expires: string | null = null) {
  await db
    .update(schema.subscriptions)
    .set({ plan: "PREMIUM", expires_at: expires })
    .where(eq(schema.subscriptions.user_id, userId));
}

const headCounselor = () =>
  createUser({
    email: "counselor@test.com",
    full_name: "Head Counselor",
    role: "HEAD_COUNSELOR",
    subscription: false,
  });

// =============================================================================================
describe("GET /groups/my", () => {
  test("401 without a token", async () => {
    const res = await get("/groups/my");
    expect(res.status).toBe(401);
    expect(await res.json()).toEqual({ detail: "Not authenticated" });
  });

  test("a student in no group gets an empty list", async () => {
    const res = await get("/groups/my", asStudent());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  test("returns the group with its teacher, course and unlocked lessons", async () => {
    const course = await createCourse();
    const group = await createGroup({
      teacherId: teacher.id,
      courseId: course.id,
      unlocked_lesson_count: 2,
    });
    const first = await createLesson(group.id, 1, true, "Week 1");
    await createLesson(group.id, 2, false, "Week 2");
    const third = await createLesson(group.id, 3, true, "Week 3");
    await enroll(group.id, student.id);

    const res = await get("/groups/my", asStudent());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toHaveLength(1);
    expect(body[0]).toMatchObject({
      id: group.id,
      name: group.name,
      description: "Morning group",
      sat_exam_date: "2026-12-05",
      schedule_days: ["monday", "wednesday"],
      lessons_per_week: 2,
      unlocked_lesson_count: 2,
      course_id: course.id,
      course_title: course.title,
      teacher_name: "Test Teacher",
    });
    // The locked middle lesson is filtered out; the two unlocked ones keep their order.
    expect(body[0].lessons.map((l: { id: number }) => l.id)).toEqual([first.id, third.id]);
    expect(body[0].lessons[0]).toMatchObject({
      id: first.id,
      name: "Week 1",
      lesson_order: 1,
      scheduled_date: "2026-10-01",
      is_conducted: false,
      is_unlocked: true,
      notes: null,
    });
    // LessonOut is a Pydantic model, so its datetime is serialised with a trailing Z.
    expect(body[0].lessons[0].created_at).toMatch(/Z$/);
  });

  test("the keys arrive in Pydantic's declaration order", async () => {
    const group = await createGroup({ teacherId: teacher.id });
    const lesson = await createLesson(group.id, 1, true);
    await enroll(group.id, student.id);
    const body = await (await get("/groups/my", asStudent())).json();
    expect(Object.keys(body[0])).toEqual([
      "id",
      "name",
      "description",
      "sat_exam_date",
      "schedule_days",
      "lessons_per_week",
      "unlocked_lesson_count",
      "course_id",
      "course_title",
      "teacher_name",
      "lessons",
    ]);
    expect(Object.keys(body[0].lessons[0])).toEqual([
      "id",
      "name",
      "lesson_order",
      "scheduled_date",
      "is_conducted",
      "is_unlocked",
      "notes",
      "created_at",
    ]);
    expect(body[0].lessons[0].id).toBe(lesson.id);
  });

  test("an inactive enrolment is not listed", async () => {
    const group = await createGroup({ teacherId: teacher.id });
    await enroll(group.id, student.id, false);
    expect(await (await get("/groups/my", asStudent())).json()).toEqual([]);
  });

  test("a group with no course reads back two nulls", async () => {
    const group = await createGroup({ teacherId: teacher.id, courseId: null });
    await enroll(group.id, student.id);
    const body = await (await get("/groups/my", asStudent())).json();
    expect(body[0].course_id).toBeNull();
    expect(body[0].course_title).toBeNull();
  });

  test("nulls survive the round trip", async () => {
    const group = await createGroup({
      teacherId: teacher.id,
      description: null,
      sat_exam_date: null,
      schedule_days: null,
    });
    await enroll(group.id, student.id);
    const body = await (await get("/groups/my", asStudent())).json();
    expect(body[0].description).toBeNull();
    expect(body[0].sat_exam_date).toBeNull();
    expect(body[0].schedule_days).toBeNull();
    expect(body[0].lessons).toEqual([]);
  });

  test("`unlocked_lesson_count` is the column, not the length of `lessons`", async () => {
    const group = await createGroup({ teacherId: teacher.id, unlocked_lesson_count: 7 });
    await createLesson(group.id, 1, true);
    await enroll(group.id, student.id);
    const body = await (await get("/groups/my", asStudent())).json();
    expect(body[0].unlocked_lesson_count).toBe(7);
    expect(body[0].lessons).toHaveLength(1);
  });

  test("lessons come back ordered by lesson_order, not by id", async () => {
    const group = await createGroup({ teacherId: teacher.id });
    const third = await createLesson(group.id, 3, true);
    const firstL = await createLesson(group.id, 1, true);
    const second = await createLesson(group.id, 2, true);
    await enroll(group.id, student.id);
    const body = await (await get("/groups/my", asStudent())).json();
    expect(body[0].lessons.map((l: { id: number }) => l.id)).toEqual([
      firstL.id,
      second.id,
      third.id,
    ]);
    expect(third.id).toBeLessThan(firstL.id);
  });

  test("two enrolments give two entries, in enrolment order", async () => {
    const a = await createGroup({ teacherId: teacher.id, name: `Group A ${MARK}` });
    const b = await createGroup({ teacherId: teacher.id, name: `Group B ${MARK}` });
    await enroll(b.id, student.id);
    await enroll(a.id, student.id);
    const body = await (await get("/groups/my", asStudent())).json();
    expect(body.map((g: { id: number }) => g.id)).toEqual([b.id, a.id]);
  });

  test("the role is never checked — a teacher simply has no enrolments", async () => {
    const res = await get("/groups/my", asTeacher());
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual([]);
  });

  test("a teacher enrolled as a student does see the group", async () => {
    const group = await createGroup({ teacherId: teacher.id });
    await enroll(group.id, teacher.id);
    const body = await (await get("/groups/my", asTeacher())).json();
    expect(body).toHaveLength(1);
    expect(body[0].id).toBe(group.id);
  });
});

// =============================================================================================
describe("POST /counselor/join", () => {
  test("401 without a token", async () => {
    const res = await post("/counselor/join", { json: { join_code: "ABC" } });
    expect(res.status).toBe(401);
  });

  test("422 when join_code is missing", async () => {
    const res = await post("/counselor/join", { json: {}, ...asStudent() });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0]).toMatchObject({
      type: "missing",
      loc: ["body", "join_code"],
    });
  });

  test("403 for anyone who is not a student, before the code is even looked at", async () => {
    const res = await post("/counselor/join", { json: { join_code: "NOSUCH99" }, ...asTeacher() });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Faqat talabalar sinf qo'shila oladi" });
  });

  test("403 for an admin too", async () => {
    const adminToken = await tokenFor(await testAdmin());
    const res = await post("/counselor/join", {
      json: { join_code: "NOSUCH99" },
      headers: authHeaders(adminToken),
    });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Faqat talabalar sinf qo'shila oladi" });
  });

  test("404 for an unknown code", async () => {
    const res = await post("/counselor/join", { json: { join_code: "NOSUCH99" }, ...asStudent() });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Sinf topilmadi yoki noto'g'ri kod" });
  });

  test("404 for a deactivated class", async () => {
    const head = await headCounselor();
    await createClass({ counselorId: head.id, code: "SLEEPY01", active: false });
    await upgrade(student.id);
    const res = await post("/counselor/join", { json: { join_code: "SLEEPY01" }, ...asStudent() });
    expect(res.status).toBe(404);
  });

  test("403 without an active subscription, after the class was found", async () => {
    const head = await headCounselor();
    await createClass({ counselorId: head.id, code: "PAYWALL1" });
    const res = await post("/counselor/join", { json: { join_code: "PAYWALL1" }, ...asStudent() });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Sinf qo'shilish uchun faol obuna talab qilinadi" });
  });

  test("403 when the subscription has expired", async () => {
    const head = await headCounselor();
    await createClass({ counselorId: head.id, code: "EXPIRED1" });
    await upgrade(student.id, "2020-01-01T00:00:00Z");
    const res = await post("/counselor/join", { json: { join_code: "EXPIRED1" }, ...asStudent() });
    expect(res.status).toBe(403);
  });

  test("a subscription with no expiry never expires", async () => {
    const head = await headCounselor();
    await createClass({ counselorId: head.id, code: "FOREVER1" });
    await upgrade(student.id, null);
    const res = await post("/counselor/join", { json: { join_code: "FOREVER1" }, ...asStudent() });
    expect(res.status).toBe(201);
  });

  test("201 on success, with the class name", async () => {
    const head = await headCounselor();
    const cls = await createClass({ counselorId: head.id, code: "JOINME01" });
    await upgrade(student.id);
    const res = await post("/counselor/join", { json: { join_code: "JOINME01" }, ...asStudent() });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      message: "Sinfga muvaffaqiyatli qo'shildingiz",
      class_name: cls.name,
    });
    const members = await db
      .select()
      .from(schema.counselor_class_members)
      .where(eq(schema.counselor_class_members.class_id, cls.id));
    expect(members).toHaveLength(1);
    expect(members[0]!.student_id).toBe(student.id);
  });

  test("the code is trimmed and upper-cased", async () => {
    const head = await headCounselor();
    await createClass({ counselorId: head.id, code: "MIXED123" });
    await upgrade(student.id);
    const res = await post("/counselor/join", {
      json: { join_code: "  mixed123  " },
      ...asStudent(),
    });
    expect(res.status).toBe(201);
  });

  test("400 on joining the same class twice", async () => {
    const head = await headCounselor();
    await createClass({ counselorId: head.id, code: "TWICE001" });
    await upgrade(student.id);
    const ok = await post("/counselor/join", { json: { join_code: "TWICE001" }, ...asStudent() });
    expect(ok.status).toBe(201);
    const res = await post("/counselor/join", { json: { join_code: "TWICE001" }, ...asStudent() });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ detail: "Siz allaqachon bu sinfda ro'yxatdan o'tgansiz" });
  });

  test("the role is checked before the code, so a teacher with a real code still gets 403", async () => {
    const head = await headCounselor();
    await createClass({ counselorId: head.id, code: "REALCODE" });
    const res = await post("/counselor/join", { json: { join_code: "REALCODE" }, ...asTeacher() });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Faqat talabalar sinf qo'shila oladi" });
  });
});

// =============================================================================================
describe("GET /counselor/my-class", () => {
  test("401 without a token", async () => {
    expect((await get("/counselor/my-class")).status).toBe(401);
  });

  test("a bare null, with a 200, when the student is in no class", async () => {
    const res = await get("/counselor/my-class", asStudent());
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });

  test("the class, its counselor and the join date", async () => {
    const head = await headCounselor();
    const cls = await createClass({ counselorId: head.id, code: "MYCLASS1" });
    await upgrade(student.id);
    await post("/counselor/join", { json: { join_code: "MYCLASS1" }, ...asStudent() });

    const res = await get("/counselor/my-class", asStudent());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body)).toEqual([
      "class_id",
      "class_name",
      "description",
      "join_code",
      "counselor_name",
      "counselor_email",
      "joined_at",
    ]);
    expect(body).toMatchObject({
      class_id: cls.id,
      class_name: cls.name,
      description: "A class",
      join_code: "MYCLASS1",
      counselor_name: "Head Counselor",
      counselor_email: "counselor@test.com",
    });
    // A bare dict goes through jsonable_encoder, which writes Python's isoformat: +00:00, not Z.
    expect(body.joined_at).toMatch(/\+00:00$/);
  });

  test("null again once the class is deactivated", async () => {
    const head = await headCounselor();
    const cls = await createClass({ counselorId: head.id, code: "CLOSING1" });
    await upgrade(student.id);
    await post("/counselor/join", { json: { join_code: "CLOSING1" }, ...asStudent() });
    await db
      .update(schema.counselor_classes)
      .set({ is_active: false })
      .where(eq(schema.counselor_classes.id, cls.id));
    expect(await (await get("/counselor/my-class", asStudent())).json()).toBeNull();
  });

  test("another student in the same class does not see this one's membership", async () => {
    const head = await headCounselor();
    await createClass({ counselorId: head.id, code: "SHARED01" });
    await upgrade(student.id);
    await post("/counselor/join", { json: { join_code: "SHARED01" }, ...asStudent() });
    const other = await createUser({ email: "other@test.com", full_name: "Other" });
    const res = await get("/counselor/my-class", { headers: authHeaders(await tokenFor(other)) });
    expect(await res.json()).toBeNull();
  });

  test("the role is never checked here either", async () => {
    const res = await get("/counselor/my-class", asTeacher());
    expect(res.status).toBe(200);
    expect(await res.json()).toBeNull();
  });
});
