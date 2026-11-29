import { afterAll, beforeAll, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import { db } from "../src/db/client";
import { authHeaders, cleanup, cleanupSat, createFullSat, createUser, get, post, testAdmin, tokenFor } from "./helpers";

let admin: string;
let checker: string;
let testId: number;
let questionIds: number[] = [];

beforeAll(async () => {
  await cleanup();
  await cleanupSat();
  admin = await tokenFor(await testAdmin());
  checker = await tokenFor(await createUser({ email: "checker@test.com", full_name: "Test Checker", role: "CHECKER" as never, subscription: false }));
  const sat = await createFullSat(3, 2);
  testId = sat.test.id;
  const first = await sat.questionsOf(sat.first.id);
  questionIds = first.map((q) => q.id);
  // A question whose text is HTML with an inline image, the way uploads are stored.
  await db.execute(
    sql`UPDATE questions SET question_text=${'<p><img src="data:image/png;base64,' + "A".repeat(9000) + '"></p>'} WHERE id=${questionIds[2]!}`,
  );
  await db.execute(
    sql`UPDATE questions SET question_text=${"<p>Which choice&nbsp;best <b>completes</b> the text?</p>"} WHERE id=${questionIds[0]!}`,
  );
});
afterAll(async () => {
  if (questionIds.length)
    await db.execute(sql`DELETE FROM content_activity WHERE entity_type='question' AND entity_id IN ${questionIds}`);
  await cleanupSat();
  await cleanup();
});

for (const who of ["admin", "checker"] as const) {
  test(`${who}: every list the workspace calls answers 200`, async () => {
    const h = { headers: authHeaders(who === "admin" ? admin : checker) };
    for (const path of [
      "/checker/collections?kind=test&page=1",
      "/checker/collections?kind=course&page=1",
      "/checker/collections?kind=book_lesson&page=1",
      "/checker/collections?kind=word&page=1",
      "/checker/collections?kind=math_word&page=1",
      "/checker/collections?kind=test&search=bun-test",
      `/checker/items?kind=test&search=&page=1&collection_id=${testId}`,
      `/checker/items?kind=test&status=todo&collection_id=${testId}`,
      "/checker/items?kind=bank&page=1",
      "/checker/items?kind=bank&search=42&status=reviewed",
      "/checker/items?kind=course&collection_id=1",
      "/checker/items?kind=book_lesson&search=&page=1",
      "/checker/items?kind=book_lesson&collection_id=1&status=needs_work",
      "/checker/items?kind=word&search=&page=1",
      "/checker/items?kind=word&collection_id=1",
      "/checker/items?kind=math_word&search=&page=1",
      "/checker/items?kind=math_word&collection_id=1&status=todo",
      "/checker/activity",
      "/questions?search=&page=1&page_size=20",
    ]) {
      const r = await get(path, h);
      if (r.status !== 200) console.log(who, path, r.status, await r.text());
      expect(r.status).toBe(200);
    }
  });
}

test("lists carry a plain-text snippet, never the stored HTML or images", async () => {
  const h = { headers: authHeaders(checker) };
  const rows = await (await get(`/checker/items?kind=test&collection_id=${testId}`, h)).json();
  const first = rows.find((r: { id: number }) => r.id === questionIds[0]);
  expect(first.title).toBe("Which choice best completes the text?");
  expect(first).toMatchObject({ section: "READING_WRITING", module: "MODULE_1", number: 1, review: null, edited: false });
  const image = rows.find((r: { id: number }) => r.id === questionIds[2]);
  expect(image.title).toBe("");
  expect(image.has_image).toBe(true);
  expect(JSON.stringify(rows)).not.toContain("base64");
});

test("#id search finds one question in the bank", async () => {
  const h = { headers: authHeaders(checker) };
  const rows = await (await get(`/checker/items?kind=bank&search=%23${questionIds[1]}`, h)).json();
  expect(rows.map((r: { id: number }) => r.id)).toEqual([questionIds[1]]);
  expect(rows[0].context).toContain("[bun-test]");
});

test("a review shows on the item, filters by status, and counts on the collection", async () => {
  const h = { headers: authHeaders(checker) };
  const mark = (id: number, status: string) =>
    post("/checker/reviews", { ...h, json: { entity_type: "question", entity_id: id, status } });
  expect((await mark(questionIds[0]!, "reviewed")).status).toBe(200);
  expect((await mark(questionIds[1]!, "needs_work")).status).toBe(200);

  const items = (status: string) =>
    get(`/checker/items?kind=test&collection_id=${testId}&status=${status}`, h).then((r) => r.json());
  const reviewed = await items("reviewed");
  expect(reviewed.map((r: { id: number }) => r.id)).toEqual([questionIds[0]]);
  expect(reviewed[0]).toMatchObject({ review: "reviewed", review_by: "Test Checker" });
  expect((await items("needs_work")).map((r: { id: number }) => r.id)).toEqual([questionIds[1]]);
  const todo = await items("todo");
  expect(todo.some((r: { id: number }) => r.id === questionIds[0] || r.id === questionIds[1])).toBe(false);
  expect(todo.length).toBe(4 * 3 + 4 * 2 - 2);

  // The latest verdict wins: flipping needs-work to reviewed moves it between filters.
  expect((await mark(questionIds[1]!, "reviewed")).status).toBe(200);
  expect((await items("needs_work")).length).toBe(0);

  const cols = await (await get("/checker/collections?kind=test&search=bun-test", h)).json();
  const mine = cols.find((c: { id: number }) => c.id === testId);
  expect(mine).toMatchObject({ items: 20, reviewed: 2, needs_work: 0 });
});

test("someone else's verdict in between is not swallowed as a repeat", async () => {
  const as = (token: string, status: string) =>
    post("/checker/reviews", {
      headers: authHeaders(token),
      json: { entity_type: "question", entity_id: questionIds[2]!, status },
    });
  const latest = async () => {
    const rows = await (await get(`/checker/items?kind=test&collection_id=${testId}`, { headers: authHeaders(checker) })).json();
    return rows.find((r: { id: number }) => r.id === questionIds[2]).review;
  };
  expect((await as(checker, "reviewed")).status).toBe(200);
  expect((await as(admin, "needs_work")).status).toBe(200);
  expect(await latest()).toBe("needs_work");
  // The checker re-confirms: their earlier "reviewed" must not make this a no-op.
  expect((await as(checker, "reviewed")).status).toBe(200);
  expect(await latest()).toBe("reviewed");
  // A true repeat (same person, same verdict, nothing in between) adds no row.
  expect((await as(checker, "reviewed")).status).toBe(200);
  const [n] = await db.execute(
    sql`SELECT count(*)::int AS n FROM content_activity WHERE entity_type='question' AND entity_id=${questionIds[2]!}`,
  );
  expect(n!.n).toBe(3);
});
