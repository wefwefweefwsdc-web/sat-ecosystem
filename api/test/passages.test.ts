/**
 * There is no backend/tests/test_passages.py — the FastAPI endpoints ship untested — so this
 * file is new coverage written against the running FastAPI server's observed behaviour:
 * the admin gate, the ilike search across four columns, the word_count recomputation rules,
 * and the one place where the Python 500s.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { authHeaders, cleanup, createUser, del, get, patch, post, testAdmin, testStudent, tokenFor } from "./helpers";

/** Every passage this file creates carries the marker in its content, so cleanup can find it. */
const MARKER = "[bun-test-passage]";

let adminToken: string;
let studentToken: string;

async function cleanupPassages() {
  await db.delete(schema.passages).where(like(schema.passages.content, `%${MARKER}%`));
}

beforeEach(async () => {
  await cleanup();
  await cleanupPassages();
  adminToken = await tokenFor(await testAdmin());
  studentToken = await tokenFor(await testStudent());
});

afterAll(async () => {
  await cleanup();
  await cleanupPassages();
});

const admin = () => authHeaders(adminToken);
const body = (extra: Record<string, unknown> = {}) => ({ content: `A short passage. ${MARKER}`, ...extra });

/** Create through the API and return the response body. */
async function create(extra: Record<string, unknown> = {}) {
  const res = await post("/passages", { json: body(extra), headers: admin() });
  expect(res.status).toBe(201);
  return await res.json();
}

describe("the admin gate", () => {
  test("every route is admin-only", async () => {
    const student = { headers: authHeaders(studentToken) };
    expect((await get("/passages", student)).status).toBe(403);
    expect((await post("/passages", { json: body(), ...student })).status).toBe(403);
    expect((await get("/passages/1", student)).status).toBe(403);
    expect((await patch("/passages/1", { json: { title: "x" }, ...student })).status).toBe(403);
    expect((await del("/passages/1", student)).status).toBe(403);
  });

  test("a teacher is not an admin either", async () => {
    const teacher = await createUser({ email: "t@test.com", role: "TEACHER", subscription: false });
    const res = await get("/passages", { headers: authHeaders(await tokenFor(teacher)) });
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("Insufficient permissions");
  });

  test("anonymous callers get 401", async () => {
    const res = await get("/passages");
    expect(res.status).toBe(401);
    expect((await res.json()).detail).toBe("Not authenticated");
  });
});

describe("creating a passage", () => {
  test("content is the only required field, and word_count is computed from it", async () => {
    const created = await create();
    expect(created.word_count).toBe(4); // "A short passage. [bun-test-passage]"
    expect(created.title).toBeNull();
    expect(created.source).toBeNull();
    expect(created.author).toBeNull();
    expect(created.figures).toBeNull();
    expect(created.genre).toBeNull();
    expect(created.topic_tags).toBeNull();
    expect(typeof created.id).toBe("number");
    expect(typeof created.created_at).toBe("string");
  });

  test("word_count counts whitespace-separated tokens the way str.split() does", async () => {
    const created = await create({ content: `  one\t\ttwo\n\nthree   ${MARKER}  ` });
    expect(created.word_count).toBe(4);
  });

  test("a word_count sent by the client is ignored", async () => {
    const created = await create({ word_count: 9999 });
    expect(created.word_count).toBe(4);
  });

  test("missing content is a 422", async () => {
    const res = await post("/passages", { json: { title: "no body" }, headers: admin() });
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("missing");
    expect(issue.loc).toEqual(["body", "content"]);
  });

  test("a null content is a 422, not a NOT NULL crash", async () => {
    const res = await post("/passages", { json: { content: null }, headers: admin() });
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].type).toBe("string_type");
  });

  test("figures round-trip with alt and caption defaulted to null", async () => {
    // FastAPI 500s here: it hands SQLAlchemy a list of PassageFigure *models* for a JSON
    // column and json.dumps cannot serialise them. Storing them is the whole point of the
    // field, so the port keeps the 201 — a registered deviation.
    const created = await create({ figures: [{ url: "https://example.com/a.png" }, { url: "b.png", alt: "B" }] });
    expect(created.figures).toEqual([
      { url: "https://example.com/a.png", alt: null, caption: null },
      { url: "b.png", alt: "B", caption: null },
    ]);
    const fetched = await (await get(`/passages/${created.id}`, { headers: admin() })).json();
    expect(fetched.figures).toEqual(created.figures);
  });

  test("a figure without a url is a 422", async () => {
    const res = await post("/passages", { json: body({ figures: [{ alt: "no url" }] }), headers: admin() });
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("missing");
    expect(issue.loc).toEqual(["body", "figures", 0, "url"]);
  });
});

describe("reading one passage", () => {
  test("it comes back field for field", async () => {
    const created = await create({
      title: `T ${MARKER}`,
      source: "Science Weekly",
      author: "J. Smith",
      genre: "science",
      topic_tags: ["climate"],
    });
    const res = await get(`/passages/${created.id}`, { headers: admin() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(created);
  });

  test("a missing id is a 404 with the FastAPI wording", async () => {
    const res = await get("/passages/999999999", { headers: admin() });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Passage not found");
  });

  test("a non-numeric id is a 422", async () => {
    const res = await get("/passages/abc", { headers: admin() });
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("int_parsing");
    expect(issue.loc).toEqual(["path", "passage_id"]);
  });
});

describe("updating a passage", () => {
  test("only the fields actually sent are written", async () => {
    const created = await create({ title: `Before ${MARKER}`, source: "Science Weekly" });
    const res = await patch(`/passages/${created.id}`, { json: { title: `After ${MARKER}` }, headers: admin() });
    expect(res.status).toBe(200);
    const updated = await res.json();
    expect(updated.title).toBe(`After ${MARKER}`);
    expect(updated.source).toBe("Science Weekly");
    expect(updated.content).toBe(created.content);
    expect(updated.word_count).toBe(created.word_count);
  });

  test("an explicit null clears the column — absent and null are different", async () => {
    const created = await create({ source: "Science Weekly" });
    const updated = await (await patch(`/passages/${created.id}`, { json: { source: null }, headers: admin() })).json();
    expect(updated.source).toBeNull();
  });

  test("new content recomputes word_count", async () => {
    const created = await create();
    const next = `one two three four five ${MARKER}`;
    const updated = await (await patch(`/passages/${created.id}`, { json: { content: next }, headers: admin() })).json();
    expect(updated.content).toBe(next);
    expect(updated.word_count).toBe(6);
  });

  test("empty content is stored but leaves the old word_count in place", async () => {
    // `if "content" in update_data and update_data["content"]` — "" is falsy in Python.
    const created = await create();
    const updated = await (await patch(`/passages/${created.id}`, { json: { content: "" }, headers: admin() })).json();
    expect(updated.content).toBe("");
    expect(updated.word_count).toBe(created.word_count);
  });

  test("word_count is not a field of PassageUpdate, so sending it changes nothing", async () => {
    const created = await create();
    const updated = await (await patch(`/passages/${created.id}`, { json: { word_count: 42 }, headers: admin() })).json();
    expect(updated.word_count).toBe(created.word_count);
  });

  test("figures can be replaced and cleared", async () => {
    const created = await create();
    const figures = [{ url: "x.png", caption: "C" }];
    const withFigures = await (await patch(`/passages/${created.id}`, { json: { figures }, headers: admin() })).json();
    expect(withFigures.figures).toEqual([{ url: "x.png", alt: null, caption: "C" }]);
    const cleared = await (await patch(`/passages/${created.id}`, { json: { figures: null }, headers: admin() })).json();
    expect(cleared.figures).toBeNull();
  });

  test("updated_at moves, created_at does not", async () => {
    const created = await create();
    await Bun.sleep(5);
    const updated = await (await patch(`/passages/${created.id}`, { json: { title: `T ${MARKER}` }, headers: admin() })).json();
    expect(updated.created_at).toBe(created.created_at);
    expect(new Date(updated.updated_at).getTime()).toBeGreaterThan(new Date(created.updated_at).getTime());
  });

  test("a missing id is a 404 before the body is even applied", async () => {
    const res = await patch("/passages/999999999", { json: { title: "x" }, headers: admin() });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Passage not found");
  });
});

describe("deleting a passage", () => {
  test("204 with an empty body, and then it is gone", async () => {
    const created = await create();
    const res = await del(`/passages/${created.id}`, { headers: admin() });
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    expect((await get(`/passages/${created.id}`, { headers: admin() })).status).toBe(404);
  });

  test("deleting twice is a 404 the second time", async () => {
    const created = await create();
    await del(`/passages/${created.id}`, { headers: admin() });
    const res = await del(`/passages/${created.id}`, { headers: admin() });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Passage not found");
  });
});

describe("listing passages", () => {
  test("newest first, with the pagination envelope", async () => {
    const first = await create({ title: `One ${MARKER}` });
    await Bun.sleep(5);
    const second = await create({ title: `Two ${MARKER}` });

    const res = await get("/passages?page_size=100", { headers: admin() });
    expect(res.status).toBe(200);
    const page = await res.json();
    expect(Object.keys(page)).toEqual(["total", "page", "page_size", "total_pages", "items"]);
    expect(page.page).toBe(1);
    expect(page.page_size).toBe(100);
    const ours = page.items.filter((p: { id: number }) => p.id === first.id || p.id === second.id);
    expect(ours.map((p: { id: number }) => p.id)).toEqual([second.id, first.id]);
  });

  test("search matches title, content, source and author", async () => {
    const needle = "zarnitsa";
    const byTitle = await create({ title: `${needle} title ${MARKER}` });
    const bySource = await create({ source: `${needle} source` });
    const byAuthor = await create({ author: `${needle} author` });
    const byContent = await create({ content: `the ${needle} itself ${MARKER}` });
    await create({ title: `unrelated ${MARKER}` });

    const page = await (await get(`/passages?search=${needle}&page_size=100`, { headers: admin() })).json();
    const ids = new Set(page.items.map((p: { id: number }) => p.id));
    for (const hit of [byTitle, bySource, byAuthor, byContent]) expect(ids.has(hit.id)).toBe(true);
    expect(page.total).toBe(4);
  });

  test("search is case-insensitive and matches a substring", async () => {
    const created = await create({ title: `Photosynthesis explained ${MARKER}` });
    const page = await (await get("/passages?search=SYNTHESIS&page_size=100", { headers: admin() })).json();
    expect(page.items.some((p: { id: number }) => p.id === created.id)).toBe(true);
  });

  test("an empty search is no search at all", async () => {
    await create();
    const all = await (await get("/passages", { headers: admin() })).json();
    const empty = await (await get("/passages?search=", { headers: admin() })).json();
    expect(empty.total).toBe(all.total);
  });

  test("total_pages rounds up and page walks the set", async () => {
    const ids: number[] = [];
    for (let i = 0; i < 3; i++) {
      ids.unshift((await create({ title: `P${i} ${MARKER}` })).id);
      await Bun.sleep(5);
    }
    const search = encodeURIComponent(MARKER);
    const first = await (await get(`/passages?search=${search}&page=1&page_size=2`, { headers: admin() })).json();
    expect(first.total).toBe(3);
    expect(first.total_pages).toBe(2);
    expect(first.items.map((p: { id: number }) => p.id)).toEqual(ids.slice(0, 2));
    const second = await (await get(`/passages?search=${search}&page=2&page_size=2`, { headers: admin() })).json();
    expect(second.items.map((p: { id: number }) => p.id)).toEqual(ids.slice(2));
  });

  test("a page past the end is empty, not an error", async () => {
    await create();
    const page = await (await get("/passages?page=500&page_size=100", { headers: admin() })).json();
    expect(page.items).toEqual([]);
    expect(page.page).toBe(500);
  });

  test("the pagination bounds are enforced", async () => {
    for (const [query, field] of [
      ["page=0", "page"],
      ["page_size=0", "page_size"],
      ["page_size=101", "page_size"],
      ["page=one", "page"],
    ] as const) {
      const res = await get(`/passages?${query}`, { headers: admin() });
      expect(res.status).toBe(422);
      expect((await res.json()).detail[0].loc).toEqual(["query", field]);
    }
  });
});
