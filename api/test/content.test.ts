/**
 * Port of backend/tests/test_content.py, plus the cases that file never covered: the premium
 * gate, the two content_count rules that disagree with each other, the flat category "tree",
 * and the delete that FastAPI reports as a success without performing.
 *
 * The pytest fixtures build `test_content_category` and `test_content` directly in the
 * session; the same rows are built here through Drizzle, with a `bun-test-` slug prefix so
 * cleanup can find them again.
 */
import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { eq, like } from "drizzle-orm";
import { db, schema } from "../src/db/client";
import { authHeaders, cleanup, createUser, del, get, patch, post, testAdmin, testStudent, tokenFor } from "./helpers";

const PREFIX = "bun-test-";

let adminToken: string;
let studentToken: string;
let student: Awaited<ReturnType<typeof testStudent>>;

const admin = () => ({ headers: authHeaders(adminToken) });
const asStudent = () => ({ headers: authHeaders(studentToken) });

async function cleanupContent() {
  await db.delete(schema.contents).where(like(schema.contents.slug, `${PREFIX}%`));
  await db.delete(schema.content_categories).where(like(schema.content_categories.slug, `${PREFIX}%`));
}

beforeEach(async () => {
  await cleanup();
  await cleanupContent();
  adminToken = await tokenFor(await testAdmin());
  student = await testStudent();
  studentToken = await tokenFor(student);
});

afterAll(async () => {
  await cleanup();
  await cleanupContent();
});

/** conftest.py's test_content_category fixture. */
async function createCategory(extra: Partial<typeof schema.content_categories.$inferInsert> = {}) {
  const now = new Date().toISOString();
  const [row] = await db
    .insert(schema.content_categories)
    .values({
      name: `Algebra Fundamentals ${PREFIX}`,
      slug: `${PREFIX}algebra-fundamentals`,
      description: "Core algebra concepts for SAT Math",
      section: "MATH",
      domain: "ALGEBRA",
      order_index: 0,
      created_at: now,
      updated_at: now,
      ...extra,
    })
    .returning();
  return row!;
}

/** conftest.py's test_content fixture. */
async function createContent(extra: Partial<typeof schema.contents.$inferInsert> = {}) {
  const now = new Date().toISOString();
  const [row] = await db
    .insert(schema.contents)
    .values({
      title: "Solving Linear Equations",
      slug: `${PREFIX}solving-linear-equations`,
      description: "Learn the fundamentals of solving linear equations",
      content_type: "LESSON",
      body: "# Solving Linear Equations\n\nA linear equation is...",
      section: "MATH",
      domain: "ALGEBRA",
      skill_tags: ["linear-equations", "algebra-basics"],
      is_published: true,
      is_premium: false,
      order_index: 0,
      estimated_time_minutes: 15,
      created_at: now,
      updated_at: now,
      ...extra,
    })
    .returning();
  return row!;
}

/** The fixture pair the pytest suite uses almost everywhere: a category with one lesson in it. */
async function fixture() {
  const category = await createCategory();
  const content = await createContent({ category_id: category.id });
  return { category, content };
}

describe("listing published content", () => {
  test("the pagination envelope comes back in the PaginatedResponse order", async () => {
    await fixture();
    const res = await get("/content", asStudent());
    expect(res.status).toBe(200);
    const page = await res.json();
    expect(Object.keys(page)).toEqual(["total", "page", "page_size", "total_pages", "items"]);
    expect(page.page).toBe(1);
    expect(page.page_size).toBe(20);
  });

  test("a content object carries the fields in Pydantic's MRO order", async () => {
    const { content } = await fixture();
    const page = await (await get("/content?page_size=100", asStudent())).json();
    const item = page.items.find((c: { id: number }) => c.id === content.id);
    expect(Object.keys(item)).toEqual([
      "created_at",
      "updated_at",
      "title",
      "slug",
      "description",
      "content_type",
      "body",
      "video_url",
      "video_duration_seconds",
      "video_thumbnail_url",
      "resources",
      "section",
      "domain",
      "skill_tags",
      "is_published",
      "is_premium",
      "order_index",
      "estimated_time_minutes",
      "id",
      "category_id",
    ]);
    expect(item.content_type).toBe("lesson");
    expect(item.section).toBe("math");
    expect(item.domain).toBe("algebra");
  });

  test("drafts are never listed", async () => {
    const draft = await createContent({ slug: `${PREFIX}draft`, is_published: false });
    const page = await (await get("/content?page_size=100", asStudent())).json();
    expect(page.items.some((c: { id: number }) => c.id === draft.id)).toBe(false);
  });

  test("filtering by section", async () => {
    await fixture();
    await createContent({ slug: `${PREFIX}rw`, section: "READING_WRITING", domain: "CRAFT_AND_STRUCTURE" });
    const res = await get("/content?section=math&page_size=100", asStudent());
    expect(res.status).toBe(200);
    const page = await res.json();
    for (const item of page.items) expect(item.section).toBe("math");
  });

  test("filtering by content_type", async () => {
    await fixture();
    await createContent({ slug: `${PREFIX}video`, content_type: "VIDEO" });
    const res = await get("/content?content_type=lesson&page_size=100", asStudent());
    expect(res.status).toBe(200);
    const page = await res.json();
    for (const item of page.items) expect(item.content_type).toBe("lesson");
  });

  test("filtering by domain and by category", async () => {
    const { category, content } = await fixture();
    const byDomain = await (await get("/content?domain=algebra&page_size=100", asStudent())).json();
    expect(byDomain.items.some((c: { id: number }) => c.id === content.id)).toBe(true);
    const byCategory = await (await get(`/content?category_id=${category.id}&page_size=100`, asStudent())).json();
    expect(byCategory.items.map((c: { id: number }) => c.id)).toEqual([content.id]);
  });

  test("category_id=0 filters nothing, because `if category_id:` is false for 0", async () => {
    const { content } = await fixture();
    const page = await (await get("/content?category_id=0&page_size=100", asStudent())).json();
    expect(page.items.some((c: { id: number }) => c.id === content.id)).toBe(true);
  });

  test("search matches the title or the description, case-insensitively", async () => {
    const { content } = await fixture();
    const byTitle = await (await get("/content?search=LINEAR&page_size=100", asStudent())).json();
    expect(byTitle.items.some((c: { id: number }) => c.id === content.id)).toBe(true);
    const byDescription = await (await get("/content?search=fundamentals&page_size=100", asStudent())).json();
    expect(byDescription.items.some((c: { id: number }) => c.id === content.id)).toBe(true);
  });

  test("order_index ascending, then newest first", async () => {
    const late = await createContent({ slug: `${PREFIX}a`, order_index: 5 });
    await Bun.sleep(5);
    const early = await createContent({ slug: `${PREFIX}b`, order_index: 1 });
    await Bun.sleep(5);
    const newest = await createContent({ slug: `${PREFIX}c`, order_index: 5 });

    const page = await (await get("/content?search=Solving&page_size=100", asStudent())).json();
    const ours = page.items
      .filter((c: { id: number }) => [late.id, early.id, newest.id].includes(c.id))
      .map((c: { id: number }) => c.id);
    expect(ours).toEqual([early.id, newest.id, late.id]);
  });

  test("an unknown enum value is a 422 that names the alternatives", async () => {
    const res = await get("/content?section=bogus", asStudent());
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("enum");
    expect(issue.loc).toEqual(["query", "section"]);
    expect(issue.msg).toBe("Input should be 'reading_writing' or 'math'");
    expect(issue.ctx).toEqual({ expected: "'reading_writing' or 'math'" });
  });

  test("content_type lists its four values in declaration order", async () => {
    const res = await get("/content?content_type=bogus", asStudent());
    expect(res.status).toBe(422);
    expect((await res.json()).detail[0].msg).toBe("Input should be 'video', 'article', 'practice' or 'lesson'");
  });

  test("a non-numeric category_id is a 422", async () => {
    const res = await get("/content?category_id=abc", asStudent());
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("int_parsing");
    expect(issue.loc).toEqual(["query", "category_id"]);
  });

  test("the pagination bounds are enforced", async () => {
    for (const [query, field] of [
      ["page=0", "page"],
      ["page_size=0", "page_size"],
      ["page_size=101", "page_size"],
    ] as const) {
      const res = await get(`/content?${query}`, asStudent());
      expect(res.status).toBe(422);
      expect((await res.json()).detail[0].loc).toEqual(["query", field]);
    }
  });

  test("anonymous callers get 401", async () => {
    const res = await get("/content");
    expect(res.status).toBe(401);
    expect((await res.json()).detail).toBe("Not authenticated");
  });
});

describe("reading one content", () => {
  test("it comes back with the progress slot appended", async () => {
    const { content } = await fixture();
    const res = await get(`/content/${content.id}`, asStudent());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.title).toBe("Solving Linear Equations");
    expect(data).toHaveProperty("body");
    expect(data.progress).toBeNull();
    expect(Object.keys(data).at(-1)).toBe("progress");
  });

  test("once there is progress, it is embedded", async () => {
    const { content } = await fixture();
    await post(`/content/${content.id}/progress`, { json: { progress_percent: 40 }, ...asStudent() });
    const data = await (await get(`/content/${content.id}`, asStudent())).json();
    expect(Object.keys(data.progress)).toEqual([
      "id",
      "content_id",
      "is_completed",
      "completed_at",
      "progress_percent",
      "last_position_seconds",
      "total_time_seconds",
      "notes",
    ]);
    expect(data.progress.progress_percent).toBe(40);
  });

  test("another student's progress is not shown", async () => {
    const { content } = await fixture();
    await post(`/content/${content.id}/progress`, { json: { progress_percent: 40 }, ...asStudent() });
    const other = await createUser({ email: "other@test.com" });
    const res = await get(`/content/${content.id}`, { headers: authHeaders(await tokenFor(other)) });
    expect((await res.json()).progress).toBeNull();
  });

  test("a missing id is a 404", async () => {
    const res = await get("/content/99999", asStudent());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Content not found");
  });

  test("a draft is a 404 too — published is part of the lookup", async () => {
    const draft = await createContent({ slug: `${PREFIX}draft`, is_published: false });
    expect((await get(`/content/${draft.id}`, asStudent())).status).toBe(404);
  });

  test("a non-numeric id is a 422", async () => {
    const res = await get("/content/abc", asStudent());
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("int_parsing");
    expect(issue.loc).toEqual(["path", "content_id"]);
  });
});

describe("the premium gate", () => {
  const premium = () => createContent({ slug: `${PREFIX}premium`, is_premium: true });

  async function setSubscription(plan: "FREE" | "BASIC" | "PREMIUM", expires_at: string | null) {
    await db
      .update(schema.subscriptions)
      .set({ plan, status: "ACTIVE", expires_at })
      .where(eq(schema.subscriptions.user_id, student.id));
  }

  test("a free plan is refused", async () => {
    const content = await premium();
    const res = await get(`/content/${content.id}`, asStudent());
    expect(res.status).toBe(403);
    expect((await res.json()).detail).toBe("This content requires an active premium subscription");
  });

  test("any non-free active plan is enough — the check is `plan != FREE`, not `plan == PREMIUM`", async () => {
    const content = await premium();
    await setSubscription("BASIC", null);
    expect((await get(`/content/${content.id}`, asStudent())).status).toBe(200);
  });

  test("a null expires_at means it never expires", async () => {
    const content = await premium();
    await setSubscription("PREMIUM", null);
    expect((await get(`/content/${content.id}`, asStudent())).status).toBe(200);
  });

  test("an expired subscription is refused", async () => {
    const content = await premium();
    await setSubscription("PREMIUM", new Date(Date.now() - 86_400_000).toISOString());
    expect((await get(`/content/${content.id}`, asStudent())).status).toBe(403);
  });

  test("a cancelled subscription is refused, however far in the future it runs", async () => {
    const content = await premium();
    await db
      .update(schema.subscriptions)
      .set({ plan: "PREMIUM", status: "CANCELLED", expires_at: new Date(Date.now() + 86_400_000).toISOString() })
      .where(eq(schema.subscriptions.user_id, student.id));
    expect((await get(`/content/${content.id}`, asStudent())).status).toBe(403);
  });

  test("an admin skips the gate entirely", async () => {
    const content = await premium();
    expect((await get(`/content/${content.id}`, admin())).status).toBe(200);
  });

  test("the gate does not apply to free content", async () => {
    const { content } = await fixture();
    expect((await get(`/content/${content.id}`, asStudent())).status).toBe(200);
  });
});

describe("tracking progress", () => {
  test("the first post creates the record", async () => {
    const { content } = await fixture();
    const res = await post(`/content/${content.id}/progress`, {
      json: { progress_percent: 50, last_position_seconds: 300, time_spent_seconds: 120 },
      ...asStudent(),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.progress_percent).toBe(50);
    expect(data.last_position_seconds).toBe(300);
    expect(data.total_time_seconds).toBe(120);
    expect(data.is_completed).toBe(false);
    expect(data.completed_at).toBeNull();
    expect(data.notes).toBeNull();
  });

  test("marking it complete forces 100% and stamps completed_at", async () => {
    const { content } = await fixture();
    const res = await post(`/content/${content.id}/progress`, { json: { is_completed: true }, ...asStudent() });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.is_completed).toBe(true);
    expect(data.progress_percent).toBe(100);
    expect(data.completed_at).not.toBeNull();
  });

  test("completion overrides a progress_percent sent in the same request", async () => {
    const { content } = await fixture();
    const data = await (
      await post(`/content/${content.id}/progress`, {
        json: { is_completed: true, progress_percent: 7 },
        ...asStudent(),
      })
    ).json();
    expect(data.progress_percent).toBe(100);
  });

  test("completed_at is stamped once and never moved", async () => {
    const { content } = await fixture();
    const first = await (
      await post(`/content/${content.id}/progress`, { json: { is_completed: true }, ...asStudent() })
    ).json();
    await Bun.sleep(5);
    const second = await (
      await post(`/content/${content.id}/progress`, { json: { is_completed: true }, ...asStudent() })
    ).json();
    expect(second.completed_at).toBe(first.completed_at);
  });

  test("time accumulates across posts", async () => {
    const { content } = await fixture();
    await post(`/content/${content.id}/progress`, { json: { time_spent_seconds: 60 }, ...asStudent() });
    const res = await post(`/content/${content.id}/progress`, { json: { time_spent_seconds: 60 }, ...asStudent() });
    expect(res.status).toBe(200);
    expect((await res.json()).total_time_seconds).toBe(120);
  });

  test("only the fields sent are written — the rest of the record is left alone", async () => {
    const { content } = await fixture();
    await post(`/content/${content.id}/progress`, {
      json: { progress_percent: 30, notes: "halfway" },
      ...asStudent(),
    });
    const data = await (
      await post(`/content/${content.id}/progress`, { json: { last_position_seconds: 9 }, ...asStudent() })
    ).json();
    expect(data.progress_percent).toBe(30);
    expect(data.notes).toBe("halfway");
    expect(data.last_position_seconds).toBe(9);
  });

  test("progress can be recorded against a draft, which cannot even be read", async () => {
    const draft = await createContent({ slug: `${PREFIX}draft`, is_published: false });
    expect((await get(`/content/${draft.id}`, asStudent())).status).toBe(404);
    expect((await post(`/content/${draft.id}/progress`, { json: { progress_percent: 5 }, ...asStudent() })).status).toBe(200);
  });

  test("a missing content is a 404", async () => {
    const res = await post("/content/99999/progress", { json: { progress_percent: 5 }, ...asStudent() });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Content not found");
  });

  test("progress_percent is bounded at 0 and 100", async () => {
    const { content } = await fixture();
    for (const value of [-1, 101]) {
      const res = await post(`/content/${content.id}/progress`, { json: { progress_percent: value }, ...asStudent() });
      expect(res.status).toBe(422);
      expect((await res.json()).detail[0].loc).toEqual(["body", "progress_percent"]);
    }
  });

  test("an explicit null time_spent_seconds is a 500 — `int += None` in the Python", async () => {
    const { content } = await fixture();
    const res = await post(`/content/${content.id}/progress`, { json: { time_spent_seconds: null }, ...asStudent() });
    expect(res.status).toBe(500);
    expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(await res.text()).toBe("Internal Server Error");
  });

  test("an empty body is a no-op that still returns the record", async () => {
    const { content } = await fixture();
    const res = await post(`/content/${content.id}/progress`, { json: {}, ...asStudent() });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.progress_percent).toBe(0);
    expect(data.total_time_seconds).toBe(0);
  });
});

describe("the category list", () => {
  test("a category carries the fields in MRO order, with children last", async () => {
    const { category } = await fixture();
    const res = await get("/content/categories", asStudent());
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(Array.isArray(data)).toBe(true);
    const ours = data.find((c: { id: number }) => c.id === category.id);
    expect(Object.keys(ours)).toEqual([
      "created_at",
      "updated_at",
      "name",
      "slug",
      "description",
      "icon",
      "section",
      "domain",
      "order_index",
      "id",
      "parent_id",
      "content_count",
      "children",
    ]);
    expect(ours.children).toEqual([]);
    expect(ours.section).toBe("math");
  });

  test("content_count counts published contents only", async () => {
    const { category } = await fixture();
    await createContent({ slug: `${PREFIX}draft`, category_id: category.id, is_published: false });
    const data = await (await get("/content/categories", asStudent())).json();
    expect(data.find((c: { id: number }) => c.id === category.id).content_count).toBe(1);
  });

  test("a child category is invisible: the tree branch that would nest it is a bare `pass`", async () => {
    const { category } = await fixture();
    const child = await createCategory({
      name: `Child ${PREFIX}`,
      slug: `${PREFIX}child`,
      parent_id: category.id,
    });
    const data = await (await get("/content/categories", asStudent())).json();
    expect(data.some((c: { id: number }) => c.id === child.id)).toBe(false);
    expect(data.find((c: { id: number }) => c.id === category.id).children).toEqual([]);
  });

  test("any signed-in student may read it", async () => {
    await fixture();
    expect((await get("/content/categories", asStudent())).status).toBe(200);
    expect((await get("/content/categories")).status).toBe(401);
  });
});

describe("admin content management", () => {
  const payload = (extra: Record<string, unknown> = {}) => ({
    title: "New Lesson",
    slug: `${PREFIX}new-lesson`,
    description: "A new lesson on quadratics",
    content_type: "lesson",
    body: "# Quadratic Equations\n\nA quadratic equation is...",
    section: "math",
    domain: "algebra",
    is_published: true,
    ...extra,
  });

  test("create returns 201 and every schema default", async () => {
    const { category } = await fixture();
    const res = await post("/content", { json: payload({ category_id: category.id }), ...admin() });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.title).toBe("New Lesson");
    expect(data.slug).toBe(`${PREFIX}new-lesson`);
    expect(data.category_id).toBe(category.id);
    expect(data.is_premium).toBe(false);
    expect(data.order_index).toBe(0);
    expect(data.resources).toBeNull();
    expect(data.skill_tags).toBeNull();
  });

  test("resources are stored and handed back as exactly title/url/type", async () => {
    const resources = [{ title: "Worksheet", url: "https://example.com/w.pdf", type: "pdf", extra: "dropped" }];
    const res = await post("/content", { json: payload({ resources }), ...admin() });
    expect(res.status).toBe(201);
    expect((await res.json()).resources).toEqual([
      { title: "Worksheet", url: "https://example.com/w.pdf", type: "pdf" },
    ]);
  });

  test("a resource missing one of the three fields is a 422", async () => {
    const res = await post("/content", { json: payload({ resources: [{ url: "u", type: "pdf" }] }), ...admin() });
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("missing");
    expect(issue.loc).toEqual(["body", "resources", 0, "title"]);
  });

  test("a duplicate slug is a 400", async () => {
    const { content } = await fixture();
    const res = await post("/content", { json: payload({ slug: content.slug }), ...admin() });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Content with this slug already exists");
  });

  test("content_type is required", async () => {
    const res = await post("/content", { json: { title: "T", slug: `${PREFIX}t` }, ...admin() });
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("missing");
    expect(issue.loc).toEqual(["body", "content_type"]);
  });

  test("update writes only the fields sent", async () => {
    const { content } = await fixture();
    const res = await patch(`/content/${content.id}`, {
      json: { title: "Updated Lesson Title", is_premium: true },
      ...admin(),
    });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.title).toBe("Updated Lesson Title");
    expect(data.is_premium).toBe(true);
    expect(data.slug).toBe(content.slug);
    expect(data.description).toBe(content.description);
  });

  test("an explicit null clears a nullable column", async () => {
    const { content } = await fixture();
    const data = await (await patch(`/content/${content.id}`, { json: { description: null }, ...admin() })).json();
    expect(data.description).toBeNull();
  });

  test("updated_at moves, created_at does not", async () => {
    const { content } = await fixture();
    const before = await (await get(`/content/${content.id}`, admin())).json();
    await Bun.sleep(5);
    const after = await (await patch(`/content/${content.id}`, { json: { order_index: 3 }, ...admin() })).json();
    expect(after.created_at).toBe(before.created_at);
    expect(new Date(after.updated_at).getTime()).toBeGreaterThan(new Date(before.updated_at).getTime());
  });

  test("updating a missing content is a 404", async () => {
    const res = await patch("/content/99999", { json: { title: "x" }, ...admin() });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Content not found");
  });

  test("delete returns 204 with an empty body", async () => {
    const content = await createContent({ slug: `${PREFIX}to-delete`, title: "To Delete", content_type: "ARTICLE", is_published: false });
    const res = await del(`/content/${content.id}`, admin());
    expect(res.status).toBe(204);
    expect(await res.text()).toBe("");
    const rows = await db.select().from(schema.contents).where(eq(schema.contents.id, content.id));
    expect(rows).toEqual([]);
  });

  test("a content with progress records really is deleted", async () => {
    // FastAPI answers 204 here and deletes nothing: the un-cascaded progress_records
    // relationship tries to null out content_progress.content_id, and the IntegrityError
    // only surfaces in get_db's commit, long after the 204 went out. Registered deviation.
    const { content } = await fixture();
    await post(`/content/${content.id}/progress`, { json: { progress_percent: 10 }, ...asStudent() });

    const res = await del(`/content/${content.id}`, admin());
    expect(res.status).toBe(204);
    expect(await db.select().from(schema.contents).where(eq(schema.contents.id, content.id))).toEqual([]);
    const orphans = await db
      .select()
      .from(schema.content_progress)
      .where(eq(schema.content_progress.content_id, content.id));
    expect(orphans).toEqual([]);
  });

  test("deleting twice is a 404 the second time", async () => {
    const { content } = await fixture();
    await del(`/content/${content.id}`, admin());
    const res = await del(`/content/${content.id}`, admin());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Content not found");
  });

  test("students are refused on every admin route", async () => {
    const { content } = await fixture();
    expect((await post("/content", { json: payload(), ...asStudent() })).status).toBe(403);
    expect((await patch(`/content/${content.id}`, { json: { title: "x" }, ...asStudent() })).status).toBe(403);
    expect((await del(`/content/${content.id}`, asStudent())).status).toBe(403);
    expect((await get("/content/admin/all", asStudent())).status).toBe(403);
  });

  test("/content/admin/all shows drafts, and can filter on them", async () => {
    const { content } = await fixture();
    const draft = await createContent({ slug: `${PREFIX}draft`, is_published: false });

    const all = await (await get("/content/admin/all?page_size=100", admin())).json();
    const ids = all.items.map((c: { id: number }) => c.id);
    expect(ids).toContain(content.id);
    expect(ids).toContain(draft.id);

    const drafts = await (await get("/content/admin/all?is_published=false&page_size=100", admin())).json();
    const draftIds = drafts.items.map((c: { id: number }) => c.id);
    expect(draftIds).toContain(draft.id);
    expect(draftIds).not.toContain(content.id);
  });

  test("a nonsense is_published is a 422", async () => {
    const res = await get("/content/admin/all?is_published=maybe", admin());
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("bool_parsing");
    expect(issue.loc).toEqual(["query", "is_published"]);
  });
});

describe("admin category management", () => {
  const payload = (extra: Record<string, unknown> = {}) => ({
    name: `Advanced Math ${PREFIX}`,
    slug: `${PREFIX}advanced-math`,
    description: "Advanced math topics",
    section: "math",
    domain: "advanced_math",
    ...extra,
  });

  test("create returns 201 with content_count 0", async () => {
    const res = await post("/content/categories", { json: payload(), ...admin() });
    expect(res.status).toBe(201);
    const data = await res.json();
    expect(data.name).toBe(`Advanced Math ${PREFIX}`);
    expect(data.content_count).toBe(0);
    expect(data.parent_id).toBeNull();
    expect(data.order_index).toBe(0);
    expect(data.domain).toBe("advanced_math");
    expect(Object.keys(data)).not.toContain("children");
  });

  test("a duplicate slug is a 400", async () => {
    const { category } = await fixture();
    const res = await post("/content/categories", { json: payload({ slug: category.slug }), ...admin() });
    expect(res.status).toBe(400);
    expect((await res.json()).detail).toBe("Category with this slug already exists");
  });

  test("update returns a content_count that includes drafts", async () => {
    // GET /content/categories counts published contents; this route counts every content in
    // the category. Both are the Python's behaviour, and they disagree by design accident.
    const { category } = await fixture();
    await createContent({ slug: `${PREFIX}draft`, category_id: category.id, is_published: false });

    const res = await patch(`/content/categories/${category.id}`, { json: { icon: "sigma" }, ...admin() });
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.icon).toBe("sigma");
    expect(data.content_count).toBe(2);

    const listed = await (await get("/content/categories", asStudent())).json();
    expect(listed.find((c: { id: number }) => c.id === category.id).content_count).toBe(1);
  });

  test("updating a missing category is a 404", async () => {
    const res = await patch("/content/categories/99999", { json: { icon: "x" }, ...admin() });
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Category not found");
  });

  test("delete returns 204 and leaves its contents behind with a null category_id", async () => {
    const { category, content } = await fixture();
    const res = await del(`/content/categories/${category.id}`, admin());
    expect(res.status).toBe(204);
    const [row] = await db.select().from(schema.contents).where(eq(schema.contents.id, content.id));
    expect(row!.category_id).toBeNull();
  });

  test("deleting a missing category is a 404", async () => {
    const res = await del("/content/categories/99999", admin());
    expect(res.status).toBe(404);
    expect((await res.json()).detail).toBe("Category not found");
  });

  test("students are refused", async () => {
    const { category } = await fixture();
    expect((await post("/content/categories", { json: payload(), ...asStudent() })).status).toBe(403);
    expect((await patch(`/content/categories/${category.id}`, { json: { icon: "x" }, ...asStudent() })).status).toBe(403);
    expect((await del(`/content/categories/${category.id}`, asStudent())).status).toBe(403);
  });

  test("PATCH /content/categories with no id falls through to the content route and 422s", async () => {
    const res = await patch("/content/categories", { json: { icon: "x" }, ...admin() });
    expect(res.status).toBe(422);
    const issue = (await res.json()).detail[0];
    expect(issue.type).toBe("int_parsing");
    expect(issue.loc).toEqual(["path", "content_id"]);
  });
});
