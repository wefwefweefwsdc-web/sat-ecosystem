import { beforeEach, expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { PgDialect } from "drizzle-orm/pg-core";
const schema = await import("../src/db/schema");
let role = "CHECKER",
  active = true,
  results: any[][] = [],
  queries: string[] = [];
const dialect = new PgDialect();
const execute = async (q: any) => {
  queries.push(dialect.sqlToQuery(q).sql);
  return results.shift() ?? [];
};
mock.module("../src/db/client", () => ({
  schema,
  db: {
    execute,
    transaction: async (fn: any) => fn({ execute }),
    query: {
      users: {
        findFirst: async () => ({
          id: 7,
          role,
          is_active: active,
          full_name: "Demo Checker",
        }),
      },
    },
  },
}));
mock.module("../src/lib/jwt", () => ({
  decodeToken: async (token: string) =>
    token === "test" ? { sub: "7", type: "access" } : null,
}));
mock.module("../src/lib/alerts", () => ({ reportError: () => {} }));
mock.module("../src/config", () => ({ settings: { app_version: "test" } }));
mock.module("../src/static", () => ({ spaDir: null }));
const { checkerRoutes, contentVersion, validateEditorialChanges } =
  await import("../src/modules/checker/routes");
const { contentEditor, adminUser } = await import("../src/middleware/auth");
const { operationsRoutes, validStatusToken } =
  await import("../src/modules/operations/routes");
const { ApiError } = await import("../src/lib/errors");
const app = new Hono()
  .route("/checker", checkerRoutes)
  .route("/operations", operationsRoutes)
  .get("/admin", adminUser, (c) => c.json({ ok: true }))
  .get("/editor", contentEditor, (c) => c.json({ ok: true }))
  .onError((e, c) => {
    if (e instanceof ApiError) return c.json({ detail: e.detail }, e.status);
    throw e;
  });
const req = (path: string, method = "GET", body?: unknown) =>
  app.request(path, {
    method,
    headers: {
      authorization: "Bearer test",
      "content-type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
beforeEach(() => {
  role = "CHECKER";
  active = true;
  results = [];
  queries = [];
});
test("Checker can correct content but cannot enter admin endpoints", async () => {
  expect((await req("/editor")).status).toBe(200);
  expect((await req("/admin")).status).toBe(403);
});
test("students, managers, cashiers and teachers do not inherit editor privileges", async () => {
  for (const r of ["STUDENT", "MANAGER", "CASHIER", "TEACHER"]) {
    role = r;
    expect((await req("/editor")).status).toBe(403);
  }
});
test("disabled Checker is refused", async () => {
  active = false;
  expect((await req("/editor")).status).toBe(403);
});
test("only admins retain both permission sets", async () => {
  role = "ADMIN";
  expect((await req("/admin")).status).toBe(200);
  expect((await req("/editor")).status).toBe(200);
});
test("content versions ignore object key order but detect changed answers", () => {
  expect(contentVersion({ a: 1, b: { d: 2, c: 3 } })).toBe(
    contentVersion({ b: { c: 3, d: 2 }, a: 1 }),
  );
  expect(contentVersion({ correct_answer: "A" })).not.toBe(
    contentVersion({ correct_answer: "B" }),
  );
});
test("editor cannot change publishing, ownership or account fields", () => {
  for (const field of ["is_published", "order_index", "role", "manager_id"])
    expect(() =>
      validateEditorialChanges("book_lesson", { [field]: true }),
    ).toThrow("not editable");
});
test("book quiz validation refuses invalid keys and duplicate options", () => {
  for (const options of [
    [
      { id: "A", text: "One" },
      { id: "A", text: "Two" },
    ],
    [{ id: "A", text: "One" }],
  ])
    expect(() =>
      validateEditorialChanges("book_lesson", {
        task_json: JSON.stringify([
          { question_text: "Test?", options, correct_answer: "Z" },
        ]),
      }),
    ).toThrow();
});
test("book quiz validation accepts a usable quiz", () => {
  expect(() =>
    validateEditorialChanges("book_lesson", {
      task_json: JSON.stringify([
        {
          question_text: "Test?",
          options: [
            { id: "A", text: "One" },
            { id: "B", text: "Two" },
          ],
          correct_answer: "B",
        },
      ]),
    }),
  ).not.toThrow();
});
test("stale editor saves cannot overwrite newer content", async () => {
  results = [[{ id: 1, word: "changed", definition: "New" }]];
  const response = await req("/checker/content/word/1", "PATCH", {
    version: "a".repeat(64),
    changes: { word: "Old" },
  });
  expect(response.status).toBe(409);
  expect(queries).toHaveLength(1);
});
test("no-op saves do not record completed work", async () => {
  const row = { id: 1, word: "lucid", definition: "clear" };
  results = [[row]];
  expect(
    (
      await req("/checker/content/word/1", "PATCH", {
        version: contentVersion(row),
        changes: { word: "lucid" },
      })
    ).status,
  ).toBe(200);
  expect(queries).toHaveLength(1);
});
test("a real correction writes an audit event in the same transaction", async () => {
  const row = { id: 1, word: "lucd", definition: "clear" };
  results = [[row], [{ ...row, word: "lucid" }], []];
  expect(
    (
      await req("/checker/content/word/1", "PATCH", {
        version: contentVersion(row),
        changes: { word: "lucid" },
      })
    ).status,
  ).toBe(200);
  expect(queries[1]).toContain("UPDATE");
  expect(queries[2]).toContain("INSERT INTO content_activity");
});
test("repeated mark-reviewed does not inflate the finished count", async () => {
  results = [[], [{ id: 1 }], [{ action: "reviewed", actor_id: 7 }]];
  expect(
    (
      await req("/checker/reviews", "POST", {
        entity_type: "question",
        entity_id: 1,
        status: "reviewed",
      })
    ).status,
  ).toBe(200);
  expect(queries.some((q) => q.includes("INSERT INTO content_activity"))).toBe(
    false,
  );
});
test("status token must be configured and match exactly", () => {
  expect(validStatusToken("Bearer local-test", "local-test")).toBe(true);
  expect(validStatusToken("Bearer wrong", "local-test")).toBe(false);
  expect(validStatusToken(undefined, "local-test")).toBe(false);
  expect(validStatusToken("Bearer local-test", undefined)).toBe(false);
});
test("heartbeat accepts only recognized platforms", async () => {
  expect(
    (
      await req("/operations/heartbeat", "POST", {
        platform: "mac",
        version: "1",
      })
    ).status,
  ).toBe(422);
  expect(queries).toHaveLength(0);
});
test("heartbeat throttles writes and uses the authenticated user", async () => {
  expect(
    (
      await req("/operations/heartbeat", "POST", {
        platform: "ios",
        version: "1.1.0",
        user_id: 999,
      })
    ).status,
  ).toBe(204);
  expect(queries[0]).toContain("interval '4 minutes'");
  expect(queries[0]).not.toContain("999");
});
