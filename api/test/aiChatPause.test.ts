/**
 * Domla's chat and the question tutor are paused for a student with a test or homework open,
 * so neither can be asked for the answers from a second tab or the phone. Only the paused
 * branch is played through the routes: the other one would call the AI provider if this
 * machine's .env has a key, so `openSitting` / `chatPaused` are checked directly instead.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { PAUSED_REPLY, chatPaused, openSitting } from "../src/modules/aiChat/sitting";
import { authHeaders, cleanup, createTest, createUser, post, tokenFor, type DbUser } from "./helpers";

const MARK = "[bun-test]";
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

let student: DbUser;
let teacher: DbUser;
let testId: number;
let topicId: number;

async function clearAttempts() {
  await db.delete(schema.test_attempts).where(eq(schema.test_attempts.test_id, testId));
  await db.delete(schema.homework_attempts).where(eq(schema.homework_attempts.topic_id, topicId));
}

async function startTest(user: DbUser, startedMinutesAgo = 1, status: "IN_PROGRESS" | "COMPLETED" = "IN_PROGRESS") {
  await db.insert(schema.test_attempts).values({
    user_id: user.id,
    test_id: testId,
    status,
    started_at: ago(startedMinutesAgo),
    completed_at: status === "COMPLETED" ? ago(0) : null,
    current_question_number: 1,
  });
}

async function startHomework(user: DbUser, startedMinutesAgo = 1, completed = false) {
  await db.insert(schema.homework_attempts).values({
    user_id: user.id,
    topic_id: topicId,
    started_at: ago(startedMinutesAgo),
    completed_at: completed ? ago(0) : null,
  });
}

beforeAll(async () => {
  await cleanup();
  student = await createUser({ email: "pause-student@test.com", full_name: "Pause Student" });
  teacher = await createUser({ email: "pause-teacher@test.com", role: "TEACHER", subscription: false });
  testId = (await createTest({ title: `Pause fixture ${MARK}` })).id;
  const [course] = await db
    .insert(schema.courses)
    .values({ title: `Pause course ${MARK}`, order_index: 0, is_published: true })
    .returning();
  const [topic] = await db
    .insert(schema.course_topics)
    .values({ course_id: course!.id, title: "Pause topic", order_index: 0 })
    .returning();
  topicId = topic!.id;
});

afterAll(async () => {
  await db.delete(schema.courses).where(like(schema.courses.title, `%${MARK}`));
  await db.delete(schema.tests).where(like(schema.tests.title, `%${MARK}`));
  await cleanup();
});

describe("openSitting", () => {
  test("nothing open → null", async () => {
    await clearAttempts();
    expect(await openSitting(student.id)).toBeNull();
  });

  test("a test in progress, started an hour ago → test", async () => {
    await clearAttempts();
    await startTest(student, 60);
    expect(await openSitting(student.id)).toBe("test");
  });

  test("a test left in progress five hours ago no longer counts", async () => {
    await clearAttempts();
    await startTest(student, 5 * 60);
    expect(await openSitting(student.id)).toBeNull();
  });

  test("a completed test does not count", async () => {
    await clearAttempts();
    await startTest(student, 30, "COMPLETED");
    expect(await openSitting(student.id)).toBeNull();
  });

  test("an unsubmitted homework from ten minutes ago → homework", async () => {
    await clearAttempts();
    await startHomework(student, 10);
    expect(await openSitting(student.id)).toBe("homework");
  });

  test("homework past its sixty minutes, or submitted, does not count", async () => {
    await clearAttempts();
    await startHomework(student, 90);
    await startHomework(student, 5, true);
    expect(await openSitting(student.id)).toBeNull();
  });

  test("another student's open test is not this student's", async () => {
    await clearAttempts();
    await startTest(teacher, 1);
    expect(await openSitting(student.id)).toBeNull();
  });
});

describe("chatPaused", () => {
  test("only students are paused", async () => {
    await clearAttempts();
    await startTest(teacher, 1);
    expect(await chatPaused("teacher", teacher.id)).toBe(false);
    await startTest(student, 1);
    expect(await chatPaused("student", student.id)).toBe(true);
  });
});

describe("routes during a sitting", () => {
  test("POST /ai/assistant answers with the paused reply and no actions", async () => {
    await clearAttempts();
    await startTest(student, 2);
    const res = await post("/ai/assistant", {
      headers: authHeaders(await tokenFor(student)),
      json: { message: "What is the answer to question 5?", page_path: "/dashboard" },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reply: PAUSED_REPLY, actions: [] });
  });

  test("POST /ai/chat answers with the paused reply while homework is open", async () => {
    await clearAttempts();
    await startHomework(student, 3);
    const res = await post("/ai/chat", {
      headers: authHeaders(await tokenFor(student)),
      json: { message: "Which option is right?", question_context: { question_text: "2 + 2 = ?" } },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reply: PAUSED_REPLY });
  });
});
