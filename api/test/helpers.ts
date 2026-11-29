/**
 * Port of backend/tests/conftest.py fixtures for `bun test`.
 *
 * Differences from pytest: there is no in-memory SQLite, so users are created in the local
 * Postgres and removed again by `cleanup()` (every fixture address ends in @test.com and the
 * FK cascades delete subscriptions, refresh tokens and reset tokens with the user).
 */
import { eq, like } from "drizzle-orm";
import { databaseUrl } from "../src/config";
import { createApp } from "../src/app";
import { db, schema } from "../src/db/client";
import { dbRoleToApi, type DbRole } from "../src/lib/enums";
import { createAccessToken } from "../src/lib/jwt";
import { hashPassword } from "../src/lib/password";
import { generatePersonalCode } from "../src/lib/serialize";
import { resetRateLimit } from "../src/middleware/rateLimit";

const host = new URL(databaseUrl).hostname;
if (!["localhost", "127.0.0.1", "::1", "[::1]"].includes(host) && !process.env.ALLOW_REMOTE_TEST_DB) {
  throw new Error(`Refusing to run tests against a non-local database (${host}). Set ALLOW_REMOTE_TEST_DB=1 to override.`);
}

export const app = createApp();
export const PASSWORD = "Test1234!";

export type DbUser = typeof schema.users.$inferSelect;

/** A Response whose .json() is `any`, like httpx's response.json() in the pytest suite. */
export type ApiResponse = Omit<Response, "json"> & { json(): Promise<any> };

/** client.post("/api/v1/...", json=...) */
export async function call(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  options: { json?: unknown; headers?: Record<string, string>; cookie?: string; raw?: string } = {},
): Promise<ApiResponse> {
  resetRateLimit();
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  let body: string | undefined;
  if (options.json !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.json);
  } else if (options.raw !== undefined) {
    headers["content-type"] = "application/json";
    body = options.raw;
  }
  if (options.cookie) headers["cookie"] = options.cookie;
  return app.request(`/api/v1${path}`, { method, headers, body });
}

export const get = (path: string, o?: Parameters<typeof call>[2]) => call("GET", path, o);
export const post = (path: string, o?: Parameters<typeof call>[2]) => call("POST", path, o);
export const patch = (path: string, o?: Parameters<typeof call>[2]) => call("PATCH", path, o);
export const del = (path: string, o?: Parameters<typeof call>[2]) => call("DELETE", path, o);

export const authHeaders = (token: string) => ({ Authorization: `Bearer ${token}` });

interface CreateUserOptions {
  email: string;
  password?: string;
  full_name?: string | null;
  role?: DbRole;
  is_active?: boolean;
  is_verified?: boolean;
  /** Preview mode. Off by default, which is what a pupil is. */
  is_preview?: boolean;
  subscription?: boolean;
}

/** test_user / test_teacher / test_admin fixtures */
export async function createUser(o: CreateUserOptions): Promise<DbUser> {
  const now = new Date().toISOString();
  const [user] = await db
    .insert(schema.users)
    .values({
      email: o.email,
      password_hash: await hashPassword(o.password ?? PASSWORD),
      full_name: o.full_name ?? null,
      phone: null,
      role: o.role ?? "STUDENT",
      is_active: o.is_active ?? true,
      is_verified: o.is_verified ?? true,
      is_preview: o.is_preview ?? false,
      total_points: 0,
      level: 1,
      personal_code: generatePersonalCode(),
      created_at: now,
      updated_at: now,
    })
    .returning();
  if (o.subscription ?? true) {
    await db.insert(schema.subscriptions).values({
      user_id: user!.id,
      plan: "FREE",
      status: "ACTIVE",
      created_at: now,
      updated_at: now,
    });
  }
  return user!;
}

export const testStudent = () => createUser({ email: "student@test.com", full_name: "Test Student" });
export const testTeacher = () => createUser({ email: "teacher@test.com", full_name: "Test Teacher", role: "TEACHER", subscription: false });
export const testAdmin = () => createUser({ email: "admin@test.com", full_name: "Test Admin", role: "ADMIN", subscription: false });

/** user_token / teacher_token / admin_token fixtures */
export const tokenFor = (user: DbUser) => createAccessToken(user.id, { role: dbRoleToApi[user.role] });

/** Drop every @test.com account (cascades to subscriptions, refresh tokens, reset tokens). */
export async function cleanup(): Promise<void> {
  await db.delete(schema.users).where(like(schema.users.email, "%@test.com"));
}

/** Read one Set-Cookie value from a response; null when absent. */
export function cookieValue(res: ApiResponse, name: string): string | null {
  for (const raw of res.headers.getSetCookie()) {
    if (raw.startsWith(`${name}=`)) return raw.slice(name.length + 1).split(";")[0] ?? "";
  }
  return null;
}

export function setCookieHeader(res: ApiResponse, name: string): string | null {
  return res.headers.getSetCookie().find((raw) => raw.startsWith(`${name}=`)) ?? null;
}

export async function login(email: string, password = PASSWORD): Promise<ApiResponse> {
  return post("/auth/login", { json: { email, password } });
}

// ---------------------------------------------------------------------------------------------
// Exam fixtures — the TypeScript twin of conftest.py's test_passage / test_full_sat
// ---------------------------------------------------------------------------------------------

/** Marker put on every fixture row so cleanup can find and drop them again. */
const FIXTURE_SUFFIX = "[bun-test]";
const FIXTURE_TITLE = `SAT Practice Test 1 ${FIXTURE_SUFFIX}`;

export interface SatFixture {
  test: typeof schema.tests.$inferSelect;
  modules: (typeof schema.test_modules.$inferSelect)[];
  /** The module a fresh attempt starts on: Reading & Writing, Module 1. */
  first: typeof schema.test_modules.$inferSelect;
  questionsOf(moduleId: number): Promise<(typeof schema.questions.$inferSelect)[]>;
}

const MODULE_PLAN = [
  ["READING_WRITING", "MODULE_1", "STANDARD", 32],
  ["READING_WRITING", "MODULE_2", "STANDARD", 32],
  ["READING_WRITING", "MODULE_2", "EASIER", 32],
  ["READING_WRITING", "MODULE_2", "HARDER", 32],
  ["MATH", "MODULE_1", "STANDARD", 35],
  ["MATH", "MODULE_2", "STANDARD", 35],
  ["MATH", "MODULE_2", "EASIER", 35],
  ["MATH", "MODULE_2", "HARDER", 35],
] as const;

/**
 * A complete published SAT: eight modules (both Module 2 difficulty branches for each
 * section) with questions. Deliberately smaller than the real 27/22 per module — the
 * adaptive branching, not the question count, is what these tests exercise.
 */
export async function createFullSat(rwQuestions = 10, mathQuestions = 8): Promise<SatFixture> {
  const now = new Date().toISOString();

  const [passage] = await db
    .insert(schema.passages)
    .values({
      title: "Sample Reading Passage [bun-test]",
      content: "The study of climate change has evolved significantly over the past century.",
      source: "Science Weekly",
      author: "Dr. Jane Smith",
      word_count: 60,
      genre: "science",
      topic_tags: ["climate", "science", "research"],
      created_at: now,
      updated_at: now,
    })
    .returning();

  const [test] = await db
    .insert(schema.tests)
    .values({
      title: FIXTURE_TITLE,
      description: "Full-length SAT practice test",
      test_type: "FULL_TEST",
      time_limit_minutes: 180,
      is_published: true,
      is_premium: false,
      order_index: 0,
      created_at: now,
      updated_at: now,
    })
    .returning();

  const modules = await db
    .insert(schema.test_modules)
    .values(
      MODULE_PLAN.map(([section, module, difficulty, time_limit_minutes], order_index) => ({
        test_id: test!.id,
        section,
        module,
        difficulty,
        time_limit_minutes,
        order_index,
        created_at: now,
        updated_at: now,
      })),
    )
    .returning();

  for (const module of modules) {
    const isRw = module.section === "READING_WRITING";
    const count = isRw ? rwQuestions : mathQuestions;
    await db.insert(schema.questions).values(
      Array.from({ length: count }, (_, i) => ({
        module_id: module.id,
        question_number: i + 1,
        question_text: isRw ? "Which choice best describes the author's perspective?" : "If 2x + 5 = 13, what is x?",
        question_type: isRw ? ("MULTIPLE_CHOICE" as const) : ("MULTIPLE_CHOICE_MATH" as const),
        passage_id: isRw && i < 3 ? passage!.id : null,
        options: [
          { id: "A", text: "3", image_url: null },
          { id: "B", text: "4", image_url: null },
          { id: "C", text: "5", image_url: null },
          { id: "D", text: "6", image_url: null },
        ],
        correct_answer: ["B"],
        explanation: "2x = 8, so x = 4",
        difficulty: "MEDIUM" as const,
        domain: isRw ? ("INFORMATION_AND_IDEAS" as const) : ("ALGEBRA" as const),
        skill_tags: isRw ? ["reading-comprehension"] : ["linear-equations"],
        times_answered: 0,
        times_correct: 0,
        created_at: now,
        updated_at: now,
      })),
    );
  }

  return {
    test: test!,
    modules,
    first: modules.find((m) => m.section === "READING_WRITING" && m.module === "MODULE_1")!,
    questionsOf: (moduleId: number) =>
      db
        .select()
        .from(schema.questions)
        .where(eq(schema.questions.module_id, moduleId))
        .orderBy(schema.questions.question_number),
  };
}

/** A bare test row, for the catalogue tests: no modules, no questions, just a `tests` row. */
export async function createTest(
  overrides: Partial<typeof schema.tests.$inferInsert> & { title?: string } = {},
): Promise<typeof schema.tests.$inferSelect> {
  const now = new Date().toISOString();
  const [test] = await db
    .insert(schema.tests)
    .values({
      title: `Catalogue fixture ${FIXTURE_SUFFIX}`,
      test_type: "FULL_TEST",
      is_published: true,
      is_premium: false,
      order_index: 0,
      created_at: now,
      updated_at: now,
      ...overrides,
    })
    .returning();
  return test!;
}

/** Drop the exam fixtures; attempts, answers and module results cascade from the FKs. */
export async function cleanupSat(): Promise<void> {
  await db.delete(schema.tests).where(like(schema.tests.title, `%${FIXTURE_SUFFIX}`));
  await db.delete(schema.passages).where(like(schema.passages.title, `%${FIXTURE_SUFFIX}`));
}
