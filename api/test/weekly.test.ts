/**
 * Weekly monitoring: the rating of homeworks done and vocabulary quizzes passed, for a teacher's
 * group (`GET /teacher/groups/:group_id/weekly`), a counselor's class
 * (`GET /counselor/classes/:class_id/weekly`), the admin (`GET /analytics/admin/weekly`) and the
 * pupil themselves (`GET /analytics/weekly`), plus the RW quiz result that feeds it
 * (`POST /vocabulary/sets/:set_id/quiz-result`).
 *
 * The fixtures sit in the week of Monday 6 January 2020, where nothing else in a development
 * database lives, so the school-wide view can be asserted exactly. Attempts are written straight
 * into the tables with explicit Tashkent timestamps, because the week boundary is the point.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { authHeaders, cleanup, createUser, get, post, testAdmin, testTeacher, tokenFor, type DbUser } from "./helpers";

const MARK = "[bun-test]";
const WEEK = "2020-01-06";

let admin: DbUser;
let teacher: DbUser;
let otherTeacher: DbUser;
let counselor: DbUser;
let otherCounselor: DbUser;
let a: DbUser; // Ali
let b: DbUser; // Bek
let c: DbUser; // Cho
let d: DbUser; // Dil — busy last week, idle this one
let e: DbUser; // Eli — left the group, still active school-wide

const tokens = new Map<number, string>();
const as = (u: DbUser) => ({ headers: authHeaders(tokens.get(u.id)!) });

async function cleanupFixtures() {
  await db.delete(schema.courses).where(like(schema.courses.title, `%${MARK}`));
  await db.delete(schema.teacher_groups).where(like(schema.teacher_groups.name, `%${MARK}`));
  await db.delete(schema.counselor_classes).where(like(schema.counselor_classes.name, `%${MARK}`));
  await db.delete(schema.vocabulary_books).where(like(schema.vocabulary_books.title, `%${MARK}`));
  await db.delete(schema.math_vocab_units).where(like(schema.math_vocab_units.title, `%${MARK}`));
}

let t1: { id: number };
let t2: { id: number };
let t3: { id: number };
let set1: { id: number };
let set2: { id: number };
let unit1: { id: number };
let unit2: { id: number };
let group: { id: number; name: string };
let otherGroup: { id: number };
let cls: { id: number };

/** A homework attempt scored out of ten, finished at `at` (null: never finished). */
const hw = (user: DbUser, topic: { id: number }, correct: number, at: string | null) =>
  db.insert(schema.homework_attempts).values({
    user_id: user.id,
    topic_id: topic.id,
    completed_at: at,
    score_correct: at ? correct : null,
    score_total: at ? 10 : null,
    question_ids_used: [],
  });

const mathVocab = (user: DbUser, unit: { id: number }, correct: number, total: number, at: string) =>
  db.insert(schema.math_vocab_attempts).values({
    user_id: user.id,
    unit_id: unit.id,
    score_correct: correct,
    score_total: total,
    completed_at: at,
  });

const rwVocab = (user: DbUser, set: { id: number }, correct: number, total: number, at: string) =>
  db.insert(schema.vocab_quiz_results).values({
    user_id: user.id,
    set_id: set.id,
    score_correct: correct,
    score_total: total,
    completed_at: at,
  });

const enrol = (groupId: number, studentId: number, isActive = true) =>
  db.insert(schema.group_enrollments).values({ group_id: groupId, student_id: studentId, is_active: isActive });

beforeAll(async () => {
  await cleanup();
  await cleanupFixtures();
  admin = await testAdmin();
  teacher = await testTeacher();
  otherTeacher = await createUser({ email: "wk-other-teacher@test.com", role: "TEACHER", subscription: false });
  counselor = await createUser({ email: "wk-counselor@test.com", role: "HEAD_COUNSELOR", subscription: false });
  otherCounselor = await createUser({ email: "wk-counselor2@test.com", role: "HEAD_COUNSELOR", subscription: false });
  a = await createUser({ email: "wk-a@test.com", full_name: "Ali" });
  b = await createUser({ email: "wk-b@test.com", full_name: "Bek" });
  c = await createUser({ email: "wk-c@test.com", full_name: "Cho" });
  d = await createUser({ email: "wk-d@test.com", full_name: "Dil" });
  e = await createUser({ email: "wk-e@test.com", full_name: "Eli" });
  for (const u of [admin, teacher, otherTeacher, counselor, otherCounselor, a, b, c, d, e]) {
    tokens.set(u.id, await tokenFor(u));
  }

  const [course] = await db
    .insert(schema.courses)
    .values({ title: `Weekly course ${MARK}`, order_index: 0, is_published: true })
    .returning();
  const topic = async (title: string, i: number) =>
    (await db.insert(schema.course_topics).values({ course_id: course!.id, title, order_index: i }).returning())[0]!;
  t1 = await topic("Linear equations", 0);
  t2 = await topic("Quadratics", 1);
  t3 = await topic("Circles", 2);

  const [book] = await db.insert(schema.vocabulary_books).values({ title: `Weekly book ${MARK}` }).returning();
  const vset = async (title: string) => {
    const [row] = await db.insert(schema.vocabulary_sets).values({ book_id: book!.id, title }).returning();
    await db
      .insert(schema.vocabulary_words)
      .values([1, 2, 3, 4, 5].map((i) => ({ set_id: row!.id, word: `word${i}`, definition: `meaning ${i}`, order_index: i })));
    return row!;
  };
  set1 = await vset("Set one");
  set2 = await vset("Set two");
  unit1 = (await db.insert(schema.math_vocab_units).values({ title: `Weekly unit 1 ${MARK}` }).returning())[0]!;
  unit2 = (await db.insert(schema.math_vocab_units).values({ title: `Weekly unit 2 ${MARK}` }).returning())[0]!;

  group = (await db
    .insert(schema.teacher_groups)
    .values({ teacher_id: teacher.id, name: `Weekly group ${MARK}` })
    .returning())[0]!;
  for (const s of [a, b, c, d]) await enrol(group.id, s.id);
  await enrol(group.id, e.id, false); // left the group
  otherGroup = (await db
    .insert(schema.teacher_groups)
    .values({ teacher_id: otherTeacher.id, name: `Weekly other group ${MARK}` })
    .returning())[0]!;
  const [archived] = await db
    .insert(schema.teacher_groups)
    .values({ teacher_id: teacher.id, name: `Weekly archived group ${MARK}`, archived_at: "2019-12-01T00:00:00Z" })
    .returning();
  await enrol(archived!.id, a.id);

  cls = (await db
    .insert(schema.counselor_classes)
    .values({ counselor_id: counselor.id, name: `Weekly class ${MARK}`, join_code: `WK${process.pid % 100000}T` })
    .returning())[0]!;
  await db.insert(schema.counselor_class_members).values([
    { class_id: cls.id, student_id: a.id },
    { class_id: cls.id, student_id: b.id },
  ]);

  // ---- this week: Monday 6 January 2020 to Sunday the 12th, Tashkent --------------------
  // Ali: t1 retaken 40% then 80% (one homework, best 80), t2 60% → 2 done, avg 70.
  //      Set one passed twice (counts once), unit one 7/10 = 70% → vocab 2. Score 30.
  await hw(a, t1, 4, "2020-01-07T09:00:00+05:00");
  await hw(a, t1, 8, "2020-01-07T10:00:00+05:00");
  await hw(a, t2, 6, "2020-01-08T10:00:00+05:00");
  await rwVocab(a, set1, 4, 5, "2020-01-08T11:00:00+05:00");
  await rwVocab(a, set1, 5, 5, "2020-01-09T11:00:00+05:00");
  await mathVocab(a, unit1, 7, 10, "2020-01-09T12:00:00+05:00");
  // Bek: 100% and 100% → avg 100. Set one 3/5 fails, set two passes; unit one 6/10 fails,
  //      unit two passes → vocab 2. Score 30, ahead of Ali on the average.
  await hw(b, t1, 10, "2020-01-07T10:00:00+05:00");
  await hw(b, t2, 10, "2020-01-08T10:00:00+05:00");
  await rwVocab(b, set1, 3, 5, "2020-01-08T11:00:00+05:00");
  await rwVocab(b, set2, 5, 5, "2020-01-08T12:00:00+05:00");
  await mathVocab(b, unit1, 6, 10, "2020-01-09T12:00:00+05:00");
  await mathVocab(b, unit2, 9, 10, "2020-01-09T13:00:00+05:00");
  // Cho: 90% at the very first instant of the week, 50% → avg 70. Two different sets → vocab 2.
  //      Score 30 and the same average as Ali: they share a rank.
  await hw(c, t1, 9, "2020-01-06T00:00:00+05:00");
  await hw(c, t2, 5, "2020-01-10T10:00:00+05:00");
  await rwVocab(c, set1, 4, 5, "2020-01-10T11:00:00+05:00");
  await rwVocab(c, set2, 4, 5, "2020-01-10T12:00:00+05:00");
  // Dil: an unfinished attempt and one that lands on the next Monday — neither counts.
  await hw(d, t1, 0, null);
  await hw(d, t1, 10, "2020-01-13T00:00:00+05:00");
  // Eli is outside the group but did a homework: only the school-wide view sees it.
  await hw(e, t3, 7, "2020-01-07T12:00:00+05:00");
  // The teacher trying their own homework is not a pupil.
  await hw(teacher, t1, 10, "2020-01-07T12:00:00+05:00");

  // ---- last week: 30 December 2019 to Sunday 5 January ------------------------------------
  // Dil 100% in the last minute of Sunday → 1st; Cho 80% → 2nd; Ali 50% → 3rd.
  await hw(d, t1, 10, "2020-01-05T23:59:00+05:00");
  await hw(c, t1, 8, "2020-01-01T10:00:00+05:00");
  await hw(a, t1, 5, "2019-12-31T10:00:00+05:00");
});

afterAll(async () => {
  await cleanupFixtures();
  await cleanup();
});

const pick = (body: any) =>
  body.entries.map((x: any) => ({ name: x.full_name, rank: x.rank, score: x.score }));

describe("GET /teacher/groups/:group_id/weekly", () => {
  const path = (id: number, q = `?week=${WEEK}`) => `/teacher/groups/${id}/weekly${q}`;

  test("ranks the group: score first, then the average, ties share a rank, idle pupils last", async () => {
    const res = await get(path(group.id), as(teacher));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(pick(body)).toEqual([
      { name: "Bek", rank: 1, score: 30 },
      { name: "Ali", rank: 2, score: 30 },
      { name: "Cho", rank: 2, score: 30 },
      { name: "Dil", rank: null, score: 0 },
    ]);
    expect(body.scope).toEqual({ kind: "group", id: group.id, name: group.name });
    expect(body.total).toBe(4);
    expect(body.page).toBe(1);
    expect(body.page_size).toBe(4);
  });

  test("counts a homework once per topic at its best, and a vocabulary set or unit once", async () => {
    const body = await (await get(path(group.id), as(teacher))).json();
    const by = (name: string) => body.entries.find((x: any) => x.full_name === name);
    expect(by("Ali")).toMatchObject({
      homeworks_done: 2,
      homeworks_passed: 1,
      avg_homework_pct: 70,
      math_vocab_passed: 1,
      rw_vocab_passed: 1,
      vocab_passed: 2,
    });
    expect(by("Bek")).toMatchObject({
      homeworks_done: 2,
      homeworks_passed: 2,
      avg_homework_pct: 100,
      math_vocab_passed: 1,
      rw_vocab_passed: 1,
    });
    expect(by("Cho")).toMatchObject({ homeworks_done: 2, homeworks_passed: 1, rw_vocab_passed: 2, math_vocab_passed: 0 });
    expect(by("Dil")).toMatchObject({ homeworks_done: 0, vocab_passed: 0, avg_homework_pct: null });
  });

  test("compares with last week's rank", async () => {
    const body = await (await get(path(group.id), as(teacher))).json();
    const by = (name: string) => body.entries.find((x: any) => x.full_name === name);
    expect(by("Bek")).toMatchObject({ previous_rank: null, rank_change: null });
    expect(by("Ali")).toMatchObject({ previous_rank: 3, rank_change: 1 });
    expect(by("Cho")).toMatchObject({ previous_rank: 2, rank_change: 0 });
    expect(by("Dil")).toMatchObject({ previous_rank: 1, rank_change: null });
  });

  test("the week runs Monday to Sunday in Tashkent", async () => {
    const body = await (await get(path(group.id, "?week=2020-01-09"), as(teacher))).json();
    expect(body.week_start).toBe("2020-01-06");
    expect(body.week_end).toBe("2020-01-12");
    expect(body.prev_week).toBe("2019-12-30");
    expect(body.next_week).toBe("2020-01-13");

    // Sunday 23:59 belongs to the week before; Monday 00:00 to the week after.
    const last = await (await get(path(group.id, "?week=2020-01-05"), as(teacher))).json();
    expect(last.week_start).toBe("2019-12-30");
    expect(pick(last)).toEqual([
      { name: "Dil", rank: 1, score: 10 },
      { name: "Cho", rank: 2, score: 10 },
      { name: "Ali", rank: 3, score: 10 },
      { name: "Bek", rank: null, score: 0 },
    ]);
    const next = await (await get(path(group.id, "?week=2020-01-13"), as(teacher))).json();
    expect(next.entries.find((x: any) => x.full_name === "Dil")).toMatchObject({ rank: 1, homeworks_done: 1 });
  });

  test("sums the week", async () => {
    const body = await (await get(path(group.id), as(teacher))).json();
    expect(body.summary).toEqual({
      members: 4,
      active: 3,
      homeworks_done: 6,
      vocab_passed: 6,
      avg_homework_pct: 80,
    });
  });

  test("the current week has no next week", async () => {
    const body = await (await get(path(group.id, ""), as(teacher))).json();
    expect(body.next_week).toBeNull();
    expect(body.prev_week).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });

  test("an admin sees any group", async () => {
    expect((await get(path(group.id), as(admin))).status).toBe(200);
  });

  test("refuses another teacher's group, a missing group, a pupil and a bad week", async () => {
    expect((await get(path(otherGroup.id), as(teacher))).status).toBe(403);
    const missing = await get(path(999_999_999), as(teacher));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ detail: "Group not found" });
    expect((await get(path(group.id), as(a))).status).toBe(403);
    expect((await get(path(group.id, "?week=abc"), as(teacher))).status).toBe(422);
    expect((await get(path(group.id))).status).toBe(401);
  });
});

describe("periods other than a week", () => {
  const path = (q: string) => `/teacher/groups/${group.id}/weekly?${q}`;

  test("a week still answers to ?period=week&date=, and counts each pupil's active days", async () => {
    const body = await (await get(path("period=week&date=2020-01-09"), as(teacher))).json();
    expect(body).toMatchObject({
      period: "week",
      start: "2020-01-06",
      end: "2020-01-12",
      prev: { from: "2019-12-30", to: "2020-01-05" },
      next: { from: "2020-01-13", to: "2020-01-19" },
      days: 7,
      elapsed_days: 7,
      week_start: "2020-01-06",
    });
    const by = (name: string) => body.entries.find((x: any) => x.full_name === name);
    // Ali: homework on the 7th and 8th, vocabulary on the 8th and 9th.
    expect(by("Ali").active_days).toBe(3);
    // Bek's failed set-one round on the 8th is still a day of work.
    expect(by("Bek").active_days).toBe(3);
    expect(by("Dil").active_days).toBe(0);
  });

  test("a calendar month: a homework counts once across its weeks, ranks compare with last month", async () => {
    const res = await get(path("period=month&date=2020-01-20"), as(teacher));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({
      period: "month",
      start: "2020-01-01",
      end: "2020-01-31",
      prev: { from: "2019-12-01", to: "2019-12-31" },
      next: { from: "2020-02-01", to: "2020-02-29" },
      days: 31,
      elapsed_days: 31,
      week_start: "2020-01-01",
      prev_week: "2019-12-01",
      next_week: "2020-02-01",
    });
    expect(pick(body)).toEqual([
      { name: "Bek", rank: 1, score: 30 },
      { name: "Ali", rank: 2, score: 30 },
      { name: "Cho", rank: 2, score: 30 },
      // Linear equations on the 5th and again on the 13th: one homework.
      { name: "Dil", rank: 4, score: 10 },
    ]);
    const by = (name: string) => body.entries.find((x: any) => x.full_name === name);
    // Cho: 80% on the 1st, 90% on the 6th — the best of the month.
    expect(by("Cho")).toMatchObject({ homeworks_done: 2, avg_homework_pct: 70, active_days: 3 });
    expect(by("Dil")).toMatchObject({ homeworks_done: 1, active_days: 2 });
    // December: only Ali's 31st, so Ali was first and is now second.
    expect(by("Ali")).toMatchObject({ previous_rank: 1, rank_change: -1 });
    expect(by("Bek")).toMatchObject({ previous_rank: null, rank_change: null });
  });

  test("a date range is inclusive at both ends and compares with the same length before it", async () => {
    const body = await (await get(path("period=range&from=2020-01-05&to=2020-01-06"), as(teacher))).json();
    expect(body).toMatchObject({
      period: "range",
      start: "2020-01-05",
      end: "2020-01-06",
      prev: { from: "2020-01-03", to: "2020-01-04" },
      next: { from: "2020-01-07", to: "2020-01-08" },
      days: 2,
    });
    // Dil at 23:59 on Sunday the 5th, Cho at 00:00 on Monday the 6th.
    expect(pick(body).filter((x: any) => x.rank !== null)).toEqual([
      { name: "Dil", rank: 1, score: 10 },
      { name: "Cho", rank: 2, score: 10 },
    ]);
  });

  test("the current month has begun but not finished", async () => {
    const body = await (await get(path("period=month"), as(teacher))).json();
    expect(body.next).toBeNull();
    expect(body.next_week).toBeNull();
    expect(body.elapsed_days).toBeGreaterThanOrEqual(1);
    expect(body.elapsed_days).toBeLessThanOrEqual(body.days);
  });

  test("refuses a broken range and an unknown period", async () => {
    const detail = async (q: string) => {
      const res = await get(path(q), as(teacher));
      expect(res.status).toBe(400);
      return (await res.json()).detail;
    };
    expect(await detail("period=range&from=2020-01-05")).toBe("A date range needs both from and to");
    expect(await detail("period=range&from=2020-01-06&to=2020-01-05")).toBe("The range ends before it starts");
    expect(await detail("period=range&from=2020-01-01&to=2021-01-02")).toBe("A date range can be at most 366 days");
    expect((await get(path("period=range&from=2020-01-01&to=2020-12-31"), as(teacher))).status).toBe(200);
    expect((await get(path("period=year"), as(teacher))).status).toBe(422);
    expect((await get(path("period=range&from=nope&to=2020-01-05"), as(teacher))).status).toBe(422);
  });

  test("every route takes the period: counselor, admin and the pupil", async () => {
    const q = "period=month&date=2020-01-01";
    const cls1 = await (await get(`/counselor/classes/${cls.id}/weekly?${q}`, as(counselor))).json();
    expect(cls1.period).toBe("month");
    const all = await (await get(`/analytics/admin/weekly?${q}`, as(admin))).json();
    expect(all).toMatchObject({ period: "month", start: "2020-01-01" });
    expect(all.entries.map((x: any) => x.full_name)).toEqual(["Bek", "Ali", "Cho", "Dil", "Eli"]);
    const mine = await (await get(`/analytics/weekly?${q}`, as(d))).json();
    expect(mine.me).toMatchObject({ rank: 4, score: 10, active_days: 2 });
    const none = await (await get(`/analytics/weekly?${q}`, as(e))).json();
    expect(none).toMatchObject({ period: "month", start: "2020-01-01", entries: [] });
  });
});

describe("GET /counselor/classes/:class_id/weekly", () => {
  const path = (id: number) => `/counselor/classes/${id}/weekly?week=${WEEK}`;

  test("ranks the class's members", async () => {
    const res = await get(path(cls.id), as(counselor));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scope.kind).toBe("class");
    expect(pick(body)).toEqual([
      { name: "Bek", rank: 1, score: 30 },
      { name: "Ali", rank: 2, score: 30 },
    ]);
  });

  test("another counselor's class is not found, and a teacher is refused", async () => {
    const res = await get(path(cls.id), as(otherCounselor));
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Class not found" });
    expect((await get(path(cls.id), as(teacher))).status).toBe(403);
  });
});

describe("GET /analytics/admin/weekly", () => {
  const path = (q: string) => `/analytics/admin/weekly?week=${WEEK}${q}`;

  test("school-wide: every pupil who did something that week, and nobody else", async () => {
    const res = await get(path(""), as(admin));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scope).toEqual({ kind: "all", id: null, name: null });
    expect(pick(body)).toEqual([
      { name: "Bek", rank: 1, score: 30 },
      { name: "Ali", rank: 2, score: 30 },
      { name: "Cho", rank: 2, score: 30 },
      { name: "Eli", rank: 4, score: 10 },
    ]);
    expect(body.total).toBe(4);
    expect(body.summary).toMatchObject({ members: 4, active: 4, homeworks_done: 7, vocab_passed: 6 });
    expect(body.entries.find((x: any) => x.full_name === "Ali").rank_change).toBe(1);
  });

  test("pages the school-wide list", async () => {
    const body = await (await get(path("&page=2&page_size=2"), as(admin))).json();
    expect(body.entries.map((x: any) => x.full_name)).toEqual(["Cho", "Eli"]);
    expect(body).toMatchObject({ total: 4, page: 2, page_size: 2 });
    expect((await get(path("&page_size=201"), as(admin))).status).toBe(422);
    expect((await get(path("&page=abc"), as(admin))).status).toBe(422);
  });

  test("one group", async () => {
    const body = await (await get(path(`&group_id=${group.id}`), as(admin))).json();
    expect(body.scope.kind).toBe("group");
    expect(body.entries.map((x: any) => x.full_name)).toEqual(["Bek", "Ali", "Cho", "Dil"]);
    expect((await get(path("&group_id=999999999"), as(admin))).status).toBe(404);
  });

  test("admins only", async () => {
    expect((await get(path(""), as(a))).status).toBe(403);
    expect((await get(path(""), as(teacher))).status).toBe(403);
  });
});

describe("GET /analytics/weekly (the pupil's own view)", () => {
  test("ranks the pupil inside their first live group and points out their row", async () => {
    const res = await get(`/analytics/weekly?week=${WEEK}`, as(a));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.scope.id).toBe(group.id);
    expect(body.groups).toEqual([{ id: group.id, name: group.name }]); // not the archived one
    expect(body.me).toMatchObject({ student_id: a.id, rank: 2, score: 30 });
    expect(body.entries).toHaveLength(4);
  });

  test("only the pupil's own groups", async () => {
    expect((await get(`/analytics/weekly?group_id=${group.id}&week=${WEEK}`, as(b))).status).toBe(200);
    const theirs = await get(`/analytics/weekly?group_id=${otherGroup.id}`, as(a));
    expect(theirs.status).toBe(403);
    expect(await theirs.json()).toEqual({ detail: "Not your group" });
    expect((await get("/analytics/weekly?group_id=999999999", as(a))).status).toBe(404);
  });

  test("a pupil in no group gets an empty rating", async () => {
    const body = await (await get(`/analytics/weekly?week=${WEEK}`, as(e))).json();
    expect(body).toMatchObject({ entries: [], total: 0, groups: [], me: null, week_start: WEEK });
    expect(body.scope.id).toBeNull();
  });

  test("needs a sign-in", async () => {
    expect((await get("/analytics/weekly")).status).toBe(401);
  });
});

describe("POST /vocabulary/sets/:set_id/quiz-result", () => {
  const send = (u: DbUser | null, setId: number, json: unknown) =>
    post(`/vocabulary/sets/${setId}/quiz-result`, { json, ...(u ? as(u) : {}) });

  test("records a finished round and says whether it passed", async () => {
    const res = await send(b, set2.id, { score_correct: 4, score_total: 5 });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ set_id: set2.id, score_correct: 4, score_total: 5, passed: true });
    expect(typeof body.id).toBe("number");
    expect(Date.parse(body.completed_at)).not.toBeNaN();

    const fail = await (await send(b, set1.id, { score_correct: 3, score_total: 5 })).json();
    expect(fail.passed).toBe(false);
  });

  test("the round counts on this week's rating", async () => {
    const body = await (await get("/analytics/weekly", as(b))).json();
    expect(body.me).toMatchObject({ rank: 1, score: 5, rw_vocab_passed: 1, homeworks_done: 0 });
  });

  test("refuses an impossible score", async () => {
    const over = await send(b, set2.id, { score_correct: 6, score_total: 5 });
    expect(over.status).toBe(400);
    expect(await over.json()).toEqual({ detail: "score_correct cannot exceed score_total" });
    const big = await send(b, set2.id, { score_correct: 6, score_total: 6 });
    expect(big.status).toBe(400);
    expect(await big.json()).toEqual({ detail: "score_total exceeds the set's word count" });
    expect((await send(b, set2.id, { score_correct: 0, score_total: 0 })).status).toBe(422);
    expect((await send(b, set2.id, { score_correct: 1 })).status).toBe(422);
  });

  test("a missing set, and no sign-in", async () => {
    const res = await send(b, 999_999_999, { score_correct: 1, score_total: 1 });
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ detail: "Vocabulary set not found" });
    expect((await send(null, set2.id, { score_correct: 1, score_total: 1 })).status).toBe(401);
  });
});
