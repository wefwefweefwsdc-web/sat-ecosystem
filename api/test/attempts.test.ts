/**
 * Port of backend/tests/test_attempts.py, plus the adaptive and scoring paths that the
 * pytest suite never covered. The exam engine is the one place where a silent wrong answer
 * costs a student a score, so this file walks a whole test end to end.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { and, eq } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import {
  authHeaders,
  cleanup,
  createUser,
  cleanupSat,
  createFullSat,
  del,
  get,
  post,
  testStudent,
  tokenFor,
  type SatFixture,
} from "./helpers";

let sat: SatFixture;
let token: string;
let userId: number;

beforeEach(async () => {
  await cleanup();
  await cleanupSat();
  sat = await createFullSat();
  const student = await testStudent();
  userId = student.id;
  token = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupSat();
});

const auth = () => ({ headers: authHeaders(token) });

/** Answer every question of a module, getting the first `correct` of them right. */
async function answersFor(moduleId: number, correct: number) {
  const qs = await sat.questionsOf(moduleId);
  return qs.map((q, i) => ({
    question_id: q.id,
    answer: i < correct ? "B" : "A",
    time_spent_seconds: 30,
    is_flagged: false,
  }));
}

async function startAttempt(config?: Record<string, unknown>) {
  const res = await post("/attempts", {
    ...auth(),
    json: config ? { test_id: sat.test.id, config } : { test_id: sat.test.id },
  });
  expect(res.status).toBe(201);
  return res.json();
}

async function submit(attemptId: number, moduleId: number, correct: number) {
  const res = await post(`/attempts/${attemptId}/submit-module`, {
    ...auth(),
    json: {
      module_id: moduleId,
      answers: await answersFor(moduleId, correct),
      time_spent_seconds: 900,
    },
  });
  expect(res.status).toBe(200);
  return res.json();
}

describe("starting an attempt", () => {
  test("creates one and points at Reading & Writing Module 1", async () => {
    const body = await startAttempt();
    expect(body.test_id).toBe(sat.test.id);
    expect(body.status).toBe("in_progress");
    expect(body.current_module_id).toBe(sat.first.id);
    expect(body.current_question_number).toBe(1);
    expect(body.test_title).toBe(sat.test.title);
  });

  test("test_id may come from the query string instead of the body", async () => {
    const res = await post(`/attempts?test_id=${sat.test.id}`, auth());
    expect(res.status).toBe(201);
  });

  test("a second start returns the same attempt rather than a duplicate", async () => {
    const first = await startAttempt();
    const second = await startAttempt();
    expect(second.id).toBe(first.id);
    const rows = await db.select().from(schema.test_attempts).where(eq(schema.test_attempts.user_id, userId));
    expect(rows).toHaveLength(1);
  });

  test("asking for a different scope starts a new attempt instead of resuming the old one", async () => {
    // The bug this covers: a student abandons a Full Test, later picks "Math Only" on the same
    // test, and is handed the old full attempt — which starts on Reading & Writing Module 1.
    const full = await startAttempt();
    const math = await startAttempt({ scope: "math_only" });
    expect(math.id).not.toBe(full.id);
    const math1 = sat.modules.find((m) => m.section === "MATH" && m.module === "MODULE_1")!;
    expect(math.current_module_id).toBe(math1.id);
  });

  test("the abandoned attempt is left IN_PROGRESS so a live session elsewhere can still submit", async () => {
    const full = await startAttempt();
    await startAttempt({ scope: "math_only" });
    const rows = await db
      .select()
      .from(schema.test_attempts)
      .where(eq(schema.test_attempts.user_id, userId));
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.id === full.id)!.status).toBe("IN_PROGRESS");
  });

  test("a different time accommodation is a different exam, not a resume", async () => {
    // Same root cause, and an accessibility one: time_limit_minutes is computed from the
    // *resumed* attempt's config, so reusing a 1x attempt silently denied the accommodation.
    const standard = await startAttempt({ scope: "math_only", time_multiplier: 1 });
    const extended = await startAttempt({ scope: "math_only", time_multiplier: 2 });
    expect(extended.id).not.toBe(standard.id);
  });

  test("the same scope and multiplier still resumes, so a refresh mid-exam is unchanged", async () => {
    const first = await startAttempt({ scope: "math_only", time_multiplier: 1.5 });
    const second = await startAttempt({ scope: "math_only", time_multiplier: 1.5 });
    expect(second.id).toBe(first.id);
  });

  test("single_module with no module id is a 400 rather than a silent Reading & Writing start", async () => {
    const res = await post("/attempts", {
      ...auth(),
      json: { test_id: sat.test.id, config: { scope: "single_module" } },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Selected module not found in this test");
  });

  test("no test_id at all is a 400", async () => {
    const res = await post("/attempts", auth());
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("test_id is required (either as query param or in request body)");
  });

  test("an unknown test is a 404", async () => {
    const res = await post("/attempts?test_id=99999999", auth());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Test not found");
  });

  test("anonymous is 401", async () => {
    expect((await post(`/attempts?test_id=${sat.test.id}`)).status).toBe(401);
  });

  test("math_only starts on Math Module 1", async () => {
    const body = await startAttempt({ scope: "math_only" });
    const math1 = sat.modules.find((m) => m.section === "MATH" && m.module === "MODULE_1")!;
    expect(body.current_module_id).toBe(math1.id);
  });

  test("single_module starts on the module that was asked for", async () => {
    const target = sat.modules.find((m) => m.section === "MATH" && m.difficulty === "HARDER")!;
    const body = await startAttempt({ scope: "single_module", selected_module_id: target.id });
    expect(body.current_module_id).toBe(target.id);
  });

  test("single_module with a module from another test is a 400", async () => {
    const res = await post("/attempts", {
      ...auth(),
      json: { test_id: sat.test.id, config: { scope: "single_module", selected_module_id: 99999999 } },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Selected module not found in this test");
  });
});

describe("the current module", () => {
  test("serves the questions without their answers", async () => {
    const attempt = await startAttempt();
    const res = await get(`/attempts/${attempt.id}/current-module`, auth());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.id).toBe(sat.first.id);
    expect(body.section).toBe("reading_writing");
    expect(body.module).toBe("module_1");
    expect(body.question_count).toBe(body.questions.length);
    for (const q of body.questions) {
      expect(q).not.toHaveProperty("correct_answer");
      expect(q).not.toHaveProperty("explanation");
    }
    expect(body.questions[0].passage).not.toBeNull();
  });

  test("a time multiplier stretches the limit and truncates like Python's int()", async () => {
    const attempt = await startAttempt({ time_multiplier: 1.5 });
    const body = await (await get(`/attempts/${attempt.id}/current-module`, auth())).json();
    expect(body.time_limit_minutes).toBe(48); // int(32 * 1.5)
  });

  test("another student's attempt is a 404, not someone else's exam", async () => {
    const attempt = await startAttempt();
    const other = await tokenFor(await createUser({ email: "other@test.com" }));
    const res = await get(`/attempts/${attempt.id}/current-module`, { headers: authHeaders(other) });
    expect(res.status).toBe(404);
  });
});

describe("adaptive routing", () => {
  test("70% or better on Module 1 unlocks the harder Module 2", async () => {
    const attempt = await startAttempt();
    const body = await submit(attempt.id, sat.first.id, 7); // 7/10 = 70%
    const harder = sat.modules.find((m) => m.section === "READING_WRITING" && m.difficulty === "HARDER")!;
    expect(body.next_module_id).toBe(harder.id);
    expect(body.test_completed).toBe(false);
  });

  test("40% or worse drops to the easier Module 2", async () => {
    const attempt = await startAttempt();
    const body = await submit(attempt.id, sat.first.id, 4); // 4/10 = 40%
    const easier = sat.modules.find((m) => m.section === "READING_WRITING" && m.difficulty === "EASIER")!;
    expect(body.next_module_id).toBe(easier.id);
  });

  test("in between stays on the standard Module 2", async () => {
    const attempt = await startAttempt();
    const body = await submit(attempt.id, sat.first.id, 5);
    const standard = sat.modules.find(
      (m) => m.section === "READING_WRITING" && m.module === "MODULE_2" && m.difficulty === "STANDARD",
    )!;
    expect(body.next_module_id).toBe(standard.id);
  });

  test("finishing Reading & Writing Module 2 hands over to Math Module 1", async () => {
    const attempt = await startAttempt();
    const afterFirst = await submit(attempt.id, sat.first.id, 5);
    const body = await submit(attempt.id, afterFirst.next_module_id, 5);
    const math1 = sat.modules.find((m) => m.section === "MATH" && m.module === "MODULE_1")!;
    expect(body.next_module_id).toBe(math1.id);
    expect(body.test_completed).toBe(false);
  });
});

describe("submitting a module", () => {
  test("scores it, records the answers and bumps the question counters", async () => {
    const attempt = await startAttempt();
    const body = await submit(attempt.id, sat.first.id, 6);

    expect(body.module_score).toEqual({ correct: 6, total: 10 });
    expect(body.section).toBe("reading_writing");
    expect(body.module_type).toBe("module_1");
    expect(body.question_results).toHaveLength(10);
    expect(body.question_results.filter((r: { is_correct: boolean }) => r.is_correct)).toHaveLength(6);
    expect(body.domain_breakdown).toEqual([
      { domain: "information_and_ideas", correct: 6, total: 10, accuracy: 60 },
    ]);

    const saved = await db
      .select()
      .from(schema.attempt_answers)
      .where(eq(schema.attempt_answers.attempt_id, attempt.id));
    expect(saved).toHaveLength(10);

    const qs = await sat.questionsOf(sat.first.id);
    expect(qs.every((q) => q.times_answered === 1)).toBe(true);
    expect(qs.filter((q) => q.times_correct === 1)).toHaveLength(6);
  });

  test("a retried submit is idempotent — no double counting", async () => {
    const attempt = await startAttempt();
    const first = await submit(attempt.id, sat.first.id, 6);
    const retry = await submit(attempt.id, sat.first.id, 6);

    expect(retry.module_score).toEqual(first.module_score);
    expect(retry.next_module_id).toBe(first.next_module_id);
    expect(retry.domain_breakdown).toEqual([]);

    const saved = await db
      .select()
      .from(schema.attempt_answers)
      .where(eq(schema.attempt_answers.attempt_id, attempt.id));
    expect(saved).toHaveLength(10);
    const qs = await sat.questionsOf(sat.first.id);
    expect(qs.every((q) => q.times_answered === 1)).toBe(true);
  });

  test("submitting a module the student is not on is a 400", async () => {
    const attempt = await startAttempt();
    const math1 = sat.modules.find((m) => m.section === "MATH" && m.module === "MODULE_1")!;
    const res = await post(`/attempts/${attempt.id}/submit-module`, {
      ...auth(),
      json: { module_id: math1.id, answers: [], time_spent_seconds: 10 },
    });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Module does not match current module");
  });

  test("an answer for a question outside the module is ignored, not counted", async () => {
    const attempt = await startAttempt();
    const otherModule = sat.modules.find((m) => m.section === "MATH" && m.module === "MODULE_1")!;
    const stray = (await sat.questionsOf(otherModule.id))[0]!;
    const res = await post(`/attempts/${attempt.id}/submit-module`, {
      ...auth(),
      json: {
        module_id: sat.first.id,
        answers: [{ question_id: stray.id, answer: "B", time_spent_seconds: 5, is_flagged: false }],
        time_spent_seconds: 60,
      },
    });
    const body = await res.json();
    expect(body.module_score).toEqual({ correct: 0, total: 10 });
    expect(body.question_results).toHaveLength(0);
  });

  test("a missing module_id is a 422", async () => {
    const attempt = await startAttempt();
    const res = await post(`/attempts/${attempt.id}/submit-module`, {
      ...auth(),
      json: { answers: [], time_spent_seconds: 10 },
    });
    expect(res.status).toBe(422);
  });
});

/** Walk all four modules; returns the body of the final submit. */
async function finishWholeTest(attemptId: number, correct = 5) {
  let moduleId = sat.first.id;
  let body: any;
  for (let i = 0; i < 4; i += 1) {
    body = await submit(attemptId, moduleId, correct);
    moduleId = body.next_module_id;
  }
  return body;
}

describe("finishing the test", () => {
  test("scores both sections and closes the attempt", async () => {
    const attempt = await startAttempt();
    const body = await finishWholeTest(attempt.id, 5);

    expect(body.test_completed).toBe(true);
    expect(body.status).toBe("completed");
    expect(body.next_module_id).toBeNull();

    // 5/10 twice in RW = 10/20 → 800 - 10 × 30 = 500. 5/8 twice in Math = 10/16 → 800 - 6 × 37.5 = 575 → 580.
    expect(body.total_score).toBe(1080);

    const [row] = await db.select().from(schema.test_attempts).where(eq(schema.test_attempts.id, attempt.id));
    expect(row!.status).toBe("COMPLETED");
    expect(row!.current_module_id).toBeNull();
    expect(row!.reading_writing_raw_score).toBe(10);
    expect(row!.math_raw_score).toBe(10);
    expect(row!.reading_writing_scaled_score).toBe(500);
    expect(row!.math_scaled_score).toBe(580);
    expect(row!.completed_at).not.toBeNull();
  });

  test("a perfect run is 1600", async () => {
    const attempt = await startAttempt();
    const body = await finishWholeTest(attempt.id, 99); // more than there are — everything right
    expect(body.total_score).toBe(1600);
  });

  test("completing awards 50 coins and recomputes the analytics cache", async () => {
    const attempt = await startAttempt();
    await finishWholeTest(attempt.id, 5);

    const [user] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
    expect(user!.total_points).toBe(50);
    expect(user!.level).toBe(1);

    const [history] = await db
      .select()
      .from(schema.score_history)
      .where(eq(schema.score_history.test_attempt_id, attempt.id));
    expect(history!.total_score).toBe(1080);

    const [analytics] = await db
      .select()
      .from(schema.student_analytics)
      .where(eq(schema.student_analytics.user_id, userId));
    expect(analytics!.total_tests_taken).toBe(1);
    expect(analytics!.highest_score).toBe(1080);
    expect(analytics!.total_questions_answered).toBe(36);
  });

  test("rw_only ends after Reading & Writing Module 2 and scores only that section", async () => {
    const attempt = await startAttempt({ scope: "rw_only" });
    const first = await submit(attempt.id, sat.first.id, 5);
    const body = await submit(attempt.id, first.next_module_id, 5);

    expect(body.test_completed).toBe(true);
    const [row] = await db.select().from(schema.test_attempts).where(eq(schema.test_attempts.id, attempt.id));
    expect(row!.math_scaled_score).toBeNull();
    expect(row!.reading_writing_scaled_score).toBe(500);
    expect(row!.total_score).toBe(500);
  });

  test("single_module ends after one module", async () => {
    const attempt = await startAttempt({ scope: "single_module", selected_module_id: sat.first.id });
    const body = await submit(attempt.id, sat.first.id, 8);
    expect(body.test_completed).toBe(true);
    expect(body.next_module_id).toBeNull();
    expect(body.total_score).toBe(680); // 800 - 2 × 60
  });
});

describe("listing and reading attempts", () => {
  test("lists newest first with pagination and a status filter", async () => {
    const attempt = await startAttempt();
    await finishWholeTest(attempt.id, 5);

    const listed = await (await get("/attempts", auth())).json();
    expect(listed.total).toBe(1);
    expect(listed.page).toBe(1);
    expect(listed.page_size).toBe(20);
    expect(listed.total_pages).toBe(1);
    expect(listed.items[0].id).toBe(attempt.id);
    expect(listed.items[0].test_title).toBe(sat.test.title);
    expect(listed.items[0].total_score).toBe(1080);
    expect(listed.items[0].time_spent_seconds).toBe(3600); // four modules × 900
    expect(listed.items[0].scope).toBe("full");

    const filtered = await (await get("/attempts?status_filter=abandoned", auth())).json();
    expect(filtered.total).toBe(0);
  });

  test("page_size above 100 is a 422", async () => {
    expect((await get("/attempts?page_size=101", auth())).status).toBe(422);
  });

  test("the detail view carries the section scores and the domain breakdown", async () => {
    const attempt = await startAttempt();
    await finishWholeTest(attempt.id, 5);

    const body = await (await get(`/attempts/${attempt.id}`, auth())).json();
    expect(body.status).toBe("completed");
    expect(body.total_score).toBe(1080);
    expect(body.reading_writing_scaled_score).toBe(500);
    expect(body.module_results).toHaveLength(4);
    expect(body.module_results[0].section).toBe("reading_writing");
    expect(body.module_results[0].next_module_difficulty).toBe("standard");

    const domains = Object.fromEntries(
      body.domain_breakdown.map((d: { domain: string; correct: number }) => [d.domain, d.correct]),
    );
    expect(domains).toEqual({ information_and_ideas: 10, algebra: 10 });
  });

  test("an in-progress attempt has no domain breakdown yet", async () => {
    const attempt = await startAttempt();
    const body = await (await get(`/attempts/${attempt.id}`, auth())).json();
    expect(body.domain_breakdown).toBeNull();
    expect(body.module_results).toEqual([]);
  });

  test("someone else's attempt is a 404", async () => {
    const attempt = await startAttempt();
    const other = await tokenFor(await createUser({ email: "other2@test.com" }));
    expect((await get(`/attempts/${attempt.id}`, { headers: authHeaders(other) })).status).toBe(404);
  });
});

describe("review, practice and cleanup", () => {
  test("review shows only the modules actually sat, with answers and explanations", async () => {
    const attempt = await startAttempt();
    await finishWholeTest(attempt.id, 5);

    const body = await (await get(`/attempts/${attempt.id}/review`, auth())).json();
    expect(body.modules).toHaveLength(4); // not all 8 — the branches not taken stay hidden
    expect(body.modules[0].section).toBe("reading_writing");
    expect(body.modules[3].section).toBe("math");
    expect(body.summary.total_questions).toBe(36);
    expect(body.summary.total_correct).toBe(20);
    expect(body.summary.accuracy).toBe(55.6);
    expect(body.summary.by_domain.algebra).toEqual({ correct: 10, total: 16, accuracy: 62.5 });

    const q = body.modules[0].questions[0];
    expect(q.correct_answer).toEqual(["B"]);
    expect(q.explanation).toBe("2x = 8, so x = 4");
    expect(q.user_answer).toBe("B");
    expect(q.is_correct).toBe(true);
  });

  test("reviewing an unfinished attempt is a 400", async () => {
    const attempt = await startAttempt();
    const res = await get(`/attempts/${attempt.id}/review`, auth());
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Can only review completed or abandoned attempts");
  });

  test("practice-wrong returns the ids that were missed", async () => {
    const attempt = await startAttempt();
    await finishWholeTest(attempt.id, 5);
    const body = await (await post(`/attempts/${attempt.id}/practice-wrong`, auth())).json();
    expect(body.question_count).toBe(16);
    expect(body.wrong_question_ids).toHaveLength(16);
    expect(body.message).toBe("Found 16 questions to practice");
  });

  test("practice-wrong on a flawless attempt is a 400", async () => {
    const attempt = await startAttempt();
    await finishWholeTest(attempt.id, 99);
    const res = await post(`/attempts/${attempt.id}/practice-wrong`, auth());
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("No wrong answers to practice");
  });

  test("abandoning stops the attempt and it can still be reviewed", async () => {
    const attempt = await startAttempt();
    const res = await post(`/attempts/${attempt.id}/abandon`, auth());
    expect(res.status).toBe(200);
    expect((await res.json()).message).toBe("Attempt abandoned");

    const [row] = await db.select().from(schema.test_attempts).where(eq(schema.test_attempts.id, attempt.id));
    expect(row!.status).toBe("ABANDONED");
    expect((await get(`/attempts/${attempt.id}/review`, auth())).status).toBe(200);
    expect((await post(`/attempts/${attempt.id}/abandon`, auth())).status).toBe(404);
  });

  test("deleting takes the answers and module results with it", async () => {
    const attempt = await startAttempt();
    await submit(attempt.id, sat.first.id, 5);

    const res = await del(`/attempts/${attempt.id}`, auth());
    expect(res.status).toBe(200);
    expect((await res.json()).message).toBe("Attempt deleted successfully");

    const answers = await db
      .select()
      .from(schema.attempt_answers)
      .where(eq(schema.attempt_answers.attempt_id, attempt.id));
    expect(answers).toHaveLength(0);
    const results = await db
      .select()
      .from(schema.module_results)
      .where(eq(schema.module_results.attempt_id, attempt.id));
    expect(results).toHaveLength(0);
  });
});
