/**
 * Per-question homework statistics: the admin view of one topic
 * (`GET /courses/:course_id/topics/:topic_id/homework/stats`) and the teacher's group view
 * (`GET /teacher/groups/:group_id/homework` and `.../homework/:topic_id/stats`).
 *
 * Attempts and answers are written straight into the database rather than played through
 * `/homework/start` + `/submit`, because the start route samples twenty questions at random and
 * these figures need to be exact.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { authHeaders, cleanup, createUser, get, testAdmin, testTeacher, tokenFor, type DbUser } from "./helpers";

const MARK = "[bun-test]";

let admin: DbUser;
let teacher: DbUser;
let otherTeacher: DbUser;
let s1: DbUser;
let s2: DbUser;
let s3: DbUser;
let s4: DbUser;

const tokens = new Map<number, string>();
const as = (u: DbUser) => ({ headers: authHeaders(tokens.get(u.id)!) });

async function cleanupFixtures() {
  await db.delete(schema.courses).where(like(schema.courses.title, `%${MARK}`));
  await db.delete(schema.tests).where(like(schema.tests.title, `%${MARK}`));
  await db.delete(schema.teacher_groups).where(like(schema.teacher_groups.name, `%${MARK}`));
}

async function createCourse(title: string) {
  const [row] = await db
    .insert(schema.courses)
    .values({ title: `${title} ${MARK}`, order_index: 0, is_published: true })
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

const OPTIONS = [
  { id: "A", text: "1", image_url: null },
  { id: "B", text: "2", image_url: null },
  { id: "C", text: "3", image_url: null },
  { id: "D", text: "4", image_url: null },
];

let moduleId: number;
let questionNo = 0;

async function createQuestion(o: Partial<typeof schema.questions.$inferInsert> = {}) {
  questionNo += 1;
  const [row] = await db
    .insert(schema.questions)
    .values({
      module_id: moduleId,
      question_number: questionNo,
      question_text: `Question ${questionNo}`,
      question_type: "MULTIPLE_CHOICE_MATH",
      options: OPTIONS,
      correct_answer: ["A"],
      explanation: "Because.",
      difficulty: "MEDIUM",
      domain: "ADVANCED_MATH",
      times_answered: 0,
      times_correct: 0,
      ...o,
    })
    .returning();
  return row!;
}

async function addToPool(topicId: number, questionIds: number[]) {
  await db
    .insert(schema.homework_pool)
    .values(questionIds.map((question_id, i) => ({ topic_id: topicId, question_id, order_index: i })));
}

/** One attempt: each answer is [question id, answer or null, correct]. */
async function attempt(
  userId: number,
  topicId: number,
  answers: [number, string | null, boolean][],
  completed = true,
) {
  const correct = answers.filter((a) => a[2]).length;
  const [row] = await db
    .insert(schema.homework_attempts)
    .values({
      user_id: userId,
      topic_id: topicId,
      completed_at: completed ? new Date().toISOString() : null,
      score_correct: completed ? correct : null,
      score_total: completed ? answers.length : null,
      question_ids_used: answers.map((a) => a[0]),
    })
    .returning();
  await db.insert(schema.homework_answers).values(
    answers.map(([question_id, user_answer, is_correct]) => ({
      attempt_id: row!.id,
      question_id,
      user_answer,
      is_correct,
    })),
  );
  return row!;
}

async function createGroup(name: string, o: Partial<typeof schema.teacher_groups.$inferInsert> = {}) {
  const [row] = await db
    .insert(schema.teacher_groups)
    .values({ teacher_id: teacher.id, name: `${name} ${MARK}`, ...o })
    .returning();
  return row!;
}

const enrol = (groupId: number, studentId: number, isActive = true) =>
  db.insert(schema.group_enrollments).values({ group_id: groupId, student_id: studentId, is_active: isActive });

const link = (groupId: number, courseId: number) =>
  db.insert(schema.group_course_links).values({ group_id: groupId, course_id: courseId });

// Fixture ids
let c1: { id: number };
let c2: { id: number };
let t1: { id: number };
let t2: { id: number };
let t3: { id: number };
let tSpr: { id: number };
let q: { id: number }[] = [];
let sprBig: { id: number };
let group: { id: number };
let emptyGroup: { id: number };
let legacyGroup: { id: number };

beforeAll(async () => {
  await cleanup();
  await cleanupFixtures();
  admin = await testAdmin();
  teacher = await testTeacher();
  otherTeacher = await createUser({ email: "hw-other-teacher@test.com", role: "TEACHER", subscription: false });
  s1 = await createUser({ email: "hw-s1@test.com", full_name: "Ali" });
  s2 = await createUser({ email: "hw-s2@test.com", full_name: "Bek" });
  s3 = await createUser({ email: "hw-s3@test.com", full_name: "Cho" });
  s4 = await createUser({ email: "hw-s4@test.com", full_name: "Dil" });
  for (const u of [admin, teacher, otherTeacher, s1, s2, s3, s4]) tokens.set(u.id, await tokenFor(u));

  const [bank] = await db
    .insert(schema.tests)
    .values({ title: `HW stats bank ${MARK}`, test_type: "MINI_TEST", is_published: true, is_premium: false, order_index: 0 })
    .returning();
  const [mod] = await db
    .insert(schema.test_modules)
    .values({ test_id: bank!.id, section: "MATH", module: "MODULE_1", difficulty: "STANDARD", time_limit_minutes: 35, order_index: 0 })
    .returning();
  moduleId = mod!.id;

  c1 = await createCourse("HW stats course");
  c2 = await createCourse("HW stats other course");
  t1 = await createTopic(c1.id, "Linear equations", 0);
  t2 = await createTopic(c1.id, "No homework here", 1);
  tSpr = await createTopic(c1.id, "Grid-ins", 2);
  t3 = await createTopic(c2.id, "Elsewhere", 0);

  // q[0..3] multiple choice, q[4] a grid-in, q[5] never answered.
  for (let i = 0; i < 4; i++) q.push(await createQuestion());
  q.push(await createQuestion({ question_type: "STUDENT_PRODUCED_RESPONSE", options: null, correct_answer: ["12"] }));
  q.push(await createQuestion());
  await addToPool(t1.id, q.map((x) => x.id));

  sprBig = await createQuestion({ question_type: "STUDENT_PRODUCED_RESPONSE", options: null, correct_answer: ["1"] });
  await addToPool(tSpr.id, [sprBig.id]);
  const t3q = await createQuestion();
  await addToPool(t3.id, [t3q.id]);

  const [Q1, Q2, Q3, Q4, Q5] = q.map((x) => x.id) as [number, number, number, number, number];
  // s1: 3/5 = 60%
  await attempt(s1.id, t1.id, [[Q1, "B", false], [Q2, "A", true], [Q3, "A", true], [Q4, null, false], [Q5, "12", true]]);
  // s2: 1/4 = 25%
  await attempt(s2.id, t1.id, [[Q1, "C", false], [Q2, "A", true], [Q3, "B", false], [Q5, "1.5", false]]);
  // s3: 4/4 = 100%
  await attempt(s3.id, t1.id, [[Q1, "A", true], [Q2, "A", true], [Q3, "A", true], [Q5, "12", true]]);
  // Neither of these is class data: an admin's try, and a student's unfinished attempt.
  await attempt(admin.id, t1.id, [[Q1, "A", true], [Q4, "A", true]]);
  await attempt(s1.id, t1.id, [[Q4, "D", false]], false);

  // Ten grid-in answers from one student: "1" ×3, "2" ×2, then eight singles.
  const spr = ["1", "1", "1", "2", "2", "3", "4", "5", "6", "7", "8", "9", "10"];
  for (const a of spr) await attempt(s4.id, tSpr.id, [[sprBig.id, a, a === "1"]]);

  group = await createGroup("HW group");
  await link(group.id, c1.id);
  await enrol(group.id, s1.id);
  await enrol(group.id, s2.id);
  await enrol(group.id, s3.id, false); // left the group: not counted
  emptyGroup = await createGroup("HW empty group");
  await link(emptyGroup.id, c1.id);
  legacyGroup = await createGroup("HW legacy group", { course_id: c2.id });
  await enrol(legacyGroup.id, s1.id);
});

afterAll(async () => {
  await cleanupFixtures();
  await cleanup();
});

const adminStats = (courseId: number, topicId: number, query = "") =>
  get(`/courses/${courseId}/topics/${topicId}/homework/stats${query}`, as(admin));

describe("GET /courses/:course_id/topics/:topic_id/homework/stats", () => {
  test("needs a signed-in admin", async () => {
    expect((await get(`/courses/${c1.id}/topics/${t1.id}/homework/stats`)).status).toBe(401);
    expect((await get(`/courses/${c1.id}/topics/${t1.id}/homework/stats`, as(s1))).status).toBe(403);
    expect((await get(`/courses/${c1.id}/topics/${t1.id}/homework/stats`, as(teacher))).status).toBe(403);
  });

  test("a topic from another course is not found", async () => {
    const res = await adminStats(c2.id, t1.id);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Topic not found" });
  });

  test("a non-integer group id is a 422", async () => {
    expect((await adminStats(c1.id, t1.id, "?group_id=abc")).status).toBe(422);
  });

  test("the headline figures count completed student attempts only", async () => {
    const res = await adminStats(c1.id, t1.id);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      topic_id: t1.id,
      topic_title: "Linear equations",
      course_id: c1.id,
      group_id: null,
      pool_size: 6,
      attempts: 3,
      students: 3,
      avg_pct: 61.7, // (60 + 25 + 100) / 3
      pass_rate: 33.3, // only s3 reached 70%
    });
  });

  test("the most-missed question comes first, never-answered ones last in pool order", async () => {
    const body = await (await adminStats(c1.id, t1.id)).json();
    const order = body.questions.map((x: { question_id: number }) => x.question_id);
    // q4 0% (one blank), q1 33.3%, q3 and q5 tie at 66.7% (pool order breaks it), q2 100%, q6 none
    expect(order).toEqual([q[3]!.id, q[0]!.id, q[2]!.id, q[4]!.id, q[1]!.id, q[5]!.id]);
    const byId = new Map(body.questions.map((x: { question_id: number }) => [x.question_id, x]));
    expect(byId.get(q[0]!.id)).toMatchObject({ answered: 3, correct: 1, wrong: 2, blank: 0, correct_pct: 33.3, pool_position: 1 });
    expect(byId.get(q[3]!.id)).toMatchObject({ answered: 1, correct: 0, wrong: 0, blank: 1, correct_pct: 0 });
    expect(byId.get(q[5]!.id)).toMatchObject({ answered: 0, correct_pct: null, pool_position: 6 });
  });

  test("a multiple-choice distribution lists every option in order, zeros included", async () => {
    const body = await (await adminStats(c1.id, t1.id)).json();
    const q1 = body.questions.find((x: { question_id: number }) => x.question_id === q[0]!.id);
    expect(q1.question_type).toBe("multiple_choice_math");
    expect(q1.domain).toBe("advanced_math");
    expect(q1.correct_answer).toEqual(["A"]);
    expect(q1.distribution).toEqual([
      { answer: "A", count: 1, is_correct: true },
      { answer: "B", count: 1, is_correct: false },
      { answer: "C", count: 1, is_correct: false },
      { answer: "D", count: 0, is_correct: false },
    ]);
    expect(q1.other_count).toBe(0);
  });

  test("a grid-in distribution lists the answers given, most common first", async () => {
    const body = await (await adminStats(c1.id, t1.id)).json();
    const q5 = body.questions.find((x: { question_id: number }) => x.question_id === q[4]!.id);
    expect(q5.question_type).toBe("student_produced_response");
    expect(q5.distribution).toEqual([
      { answer: "12", count: 2, is_correct: true },
      { answer: "1.5", count: 1, is_correct: false },
    ]);
  });

  test("a grid-in keeps its top eight answers and sums the rest", async () => {
    const body = await (await adminStats(c1.id, tSpr.id)).json();
    expect(body.attempts).toBe(13);
    expect(body.students).toBe(1);
    const [only] = body.questions;
    expect(only.answered).toBe(13);
    expect(only.distribution.map((d: { answer: string }) => d.answer)).toEqual(["1", "2", "10", "3", "4", "5", "6", "7"]);
    expect(only.distribution[0]).toEqual({ answer: "1", count: 3, is_correct: true });
    expect(only.other_count).toBe(2);
  });

  test("group_id limits the figures to the group's active members", async () => {
    const body = await (await adminStats(c1.id, t1.id, `?group_id=${group.id}`)).json();
    expect(body).toMatchObject({ group_id: group.id, attempts: 2, students: 2, avg_pct: 42.5, pass_rate: 0 });
    const q1 = body.questions.find((x: { question_id: number }) => x.question_id === q[0]!.id);
    expect(q1).toMatchObject({ answered: 2, correct: 0, wrong: 2 });
  });

  test("a group's view names who missed each question; the school-wide view does not", async () => {
    const body = await (await adminStats(c1.id, t1.id, `?group_id=${group.id}`)).json();
    const byId = new Map(body.questions.map((x: { question_id: number }) => [x.question_id, x]));
    const missed = (i: number) =>
      (byId.get(q[i]!.id) as { wrong_by: { name: string; answer: string | null; count: number }[] }).wrong_by.map(
        (w) => [w.name, w.answer, w.count],
      );
    expect(missed(0)).toEqual([["Ali", "B", 1], ["Bek", "C", 1]]);
    expect(missed(1)).toEqual([]); // everyone right
    expect(missed(2)).toEqual([["Bek", "B", 1]]); // Cho left the group, and was right anyway
    expect(missed(3)).toEqual([["Ali", null, 1]]); // blank; the unfinished "D" is not counted
    expect(missed(4)).toEqual([["Bek", "1.5", 1]]); // a grid-in names the wrong spelling
    expect(missed(5)).toEqual([]); // never answered

    const school = await (await adminStats(c1.id, t1.id)).json();
    expect(school.questions.some((x: object) => "wrong_by" in x)).toBe(false);
  });

  test("a group with nobody in it yields zeros, not the whole school", async () => {
    const body = await (await adminStats(c1.id, t1.id, `?group_id=${emptyGroup.id}`)).json();
    expect(body).toMatchObject({ attempts: 0, students: 0, avg_pct: null, pass_rate: null, pool_size: 6 });
    expect(body.questions.every((x: { answered: number }) => x.answered === 0)).toBe(true);
    expect(body.questions.every((x: { wrong_by: unknown[] }) => x.wrong_by.length === 0)).toBe(true);
  });

  test("an unknown group is not found", async () => {
    const res = await adminStats(c1.id, t1.id, "?group_id=999999999");
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Group not found" });
  });
});

describe("GET /teacher/groups/:group_id/homework", () => {
  test("lists the group's topics that have a homework pool, with the group's figures", async () => {
    const res = await get(`/teacher/groups/${group.id}/homework`, as(teacher));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.group_id).toBe(group.id);
    expect(body.members).toBe(2);
    const ids = body.topics.map((t: { topic_id: number }) => t.topic_id);
    expect(ids).toEqual([t1.id, tSpr.id]); // t2 has no pool, t3 is another course
    expect(body.topics[0]).toMatchObject({
      course_id: c1.id,
      topic_title: "Linear equations",
      pool_size: 6,
      students_done: 2,
      students_passed: 0,
      avg_pct: 42.5,
    });
    expect(typeof body.topics[0].last_completed_at).toBe("string");
    expect(body.topics[1]).toMatchObject({ students_done: 0, avg_pct: null, last_completed_at: null });
  });

  test("another teacher's group is refused; an admin may look", async () => {
    const res = await get(`/teacher/groups/${group.id}/homework`, as(otherTeacher));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ detail: "Not your group" });
    expect((await get(`/teacher/groups/${group.id}/homework`, as(admin))).status).toBe(200);
    expect((await get(`/teacher/groups/${group.id}/homework`, as(s1))).status).toBe(403);
  });

  test("the group's legacy course counts as one of its courses", async () => {
    const body = await (await get(`/teacher/groups/${legacyGroup.id}/homework`, as(teacher))).json();
    expect(body.topics.map((t: { topic_id: number }) => t.topic_id)).toEqual([t3.id]);
  });
});

describe("GET /teacher/groups/:group_id/homework/:topic_id/stats", () => {
  test("the owner sees the group's per-question figures", async () => {
    const res = await get(`/teacher/groups/${group.id}/homework/${t1.id}/stats`, as(teacher));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ group_id: group.id, students: 2, attempts: 2 });
    expect(body.questions[0].question_id).toBe(q[0]!.id); // 0 of 2 right
    expect(body.questions[0].wrong_by.map((w: { user_id: number }) => w.user_id)).toEqual([s1.id, s2.id]);
  });

  test("a topic outside the group's courses is not found", async () => {
    const res = await get(`/teacher/groups/${group.id}/homework/${t3.id}/stats`, as(teacher));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Topic not found" });
  });

  test("a legacy-course topic is reachable", async () => {
    const res = await get(`/teacher/groups/${legacyGroup.id}/homework/${t3.id}/stats`, as(teacher));
    expect(res.status).toBe(200);
    expect((await res.json()).students).toBe(0);
  });

  test("another teacher is refused", async () => {
    expect((await get(`/teacher/groups/${group.id}/homework/${t1.id}/stats`, as(otherTeacher))).status).toBe(403);
  });
});
