/**
 * Port of backend/app/api/v1/endpoints/content.py — the lesson library: articles, videos and
 * practice pages grouped into categories, with a per-user progress record on each one.
 *
 * Four things in the Python are bugs rather than contract. Three are reproduced because a
 * client could depend on them; the fourth is not, because it loses data:
 *   - GET /content/categories never nests. The loop builds a response for every category but
 *     only appends the roots; the `else` branch that would attach a child to its parent is a
 *     bare `pass`. So `children` is always [] and a category with a parent_id is invisible.
 *     Reproduced exactly — see list_categories below.
 *   - PATCH on a content or a category returns the row as it was *before* the write. The
 *     session runs with autoflush off and neither route flushes, so TimestampMixin's
 *     `onupdate` has not fired when the response is serialised; the client is told the old
 *     `updated_at` while the database gets the new one on commit. The port returns the row it
 *     actually wrote. (Invisible to the parity harness, which masks timestamps.)
 *   - PATCH /content/categories/{id} counts the category's contents by the id in the *path*,
 *     ignoring a category_id the same request may have changed, and counts unpublished
 *     contents even though GET /content/categories counts only published ones. Reproduced.
 *   - DELETE /content/{id} answers 204 without deleting anything whenever the content has
 *     progress rows. `Content.progress_records` has no cascade, so SQLAlchemy tries to orphan
 *     them with `UPDATE content_progress SET content_id = NULL`, which the NOT NULL column
 *     rejects — but the IntegrityError is raised by get_db's commit, *after* the 204 has been
 *     written. The port deletes the row and lets the FK's ON DELETE CASCADE take the progress
 *     with it, so a delete that reports success is a delete that happened.
 *
 * Nothing on the web or the mobile app calls /content today, so these are latent rather than
 * live; the route ordering below still matters, because /categories has to be declared before
 * /:content_id in Hono exactly as it is in FastAPI.
 */
import { Hono } from "hono";
import { and, asc, count, desc, eq, ilike, ne, or, type SQL } from "drizzle-orm";
import {
  AdminContentListQuery,
  ContentCategoryCreate,
  ContentCategoryUpdate,
  ContentCreate,
  ContentListQuery,
  ContentProgressUpdate,
  ContentUpdate,
  type ContentCategoryTreeResponse,
  type ContentListResponse,
  type ContentWithProgressResponse,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { apiContentTypeToDb, apiDomainToDb, apiSectionToDb } from "../../lib/enums";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { definedOnly } from "../../lib/serialize";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, getUser, type AuthEnv } from "../../middleware/auth";
import { toCategoryResponse, toContentResponse, toProgressResponse } from "./serialize";

const { content_categories, content_progress, contents, subscriptions } = schema;
const nowIso = () => new Date().toISOString();

async function contentById(id: number) {
  const row = await db.query.contents.findFirst({ where: eq(contents.id, id) });
  if (!row) throw notFound("Content not found");
  return row;
}

async function categoryById(id: number) {
  const row = await db.query.content_categories.findFirst({ where: eq(content_categories.id, id) });
  if (!row) throw notFound("Category not found");
  return row;
}

export const contentRoutes = new Hono<AuthEnv>()

  .get("/", activeUser, validate("query", ContentListQuery), async (c) => {
    const { page, page_size, category_id, section, domain, content_type, search } = c.req.valid("query");

    const filters: SQL[] = [eq(contents.is_published, true)];
    // Each filter is guarded by a bare `if value:`, so ?category_id=0 is silently no filter.
    if (category_id) filters.push(eq(contents.category_id, category_id));
    if (section) filters.push(eq(contents.section, apiSectionToDb[section]));
    if (domain) filters.push(eq(contents.domain, apiDomainToDb[domain]));
    if (content_type) filters.push(eq(contents.content_type, apiContentTypeToDb[content_type]));
    if (search) {
      const like = `%${search}%`;
      // description is nullable, and `ilike` on NULL is NULL, so a description-less row can
      // only match through its title — the same as the SQLAlchemy `|`.
      filters.push(or(ilike(contents.title, like), ilike(contents.description, like))!);
    }
    const where = and(...filters);

    const [totals] = await db.select({ total: count() }).from(contents).where(where);
    const total = totals?.total ?? 0;

    const rows = await db
      .select()
      .from(contents)
      // order_index is not unique and created_at is shared by everything one import wrote, so
      // FastAPI's two-key ordering leaves ties unspecified; the id pins them.
      .orderBy(asc(contents.order_index), desc(contents.created_at), desc(contents.id))
      .where(where)
      .limit(page_size)
      .offset((page - 1) * page_size);

    const body: ContentListResponse = {
      total,
      page,
      page_size,
      total_pages: Math.floor((total + page_size - 1) / page_size),
      items: rows.map(toContentResponse),
    };
    return c.json(body);
  })

  // Declared before /:content_id, exactly as in the Python — otherwise "categories" would be
  // parsed as a content id and every list request would be a 422.
  .get("/categories", activeUser, async (c) => {
    const rows = await db
      .select()
      .from(content_categories)
      .orderBy(asc(content_categories.order_index), asc(content_categories.id));

    // `len([c for c in cat.contents if c.is_published])` — the selectinload counts published
    // contents only, which is where this route and PATCH /categories/{id} disagree.
    const counts = await db
      .select({ category_id: contents.category_id, total: count() })
      .from(contents)
      .where(eq(contents.is_published, true))
      .groupBy(contents.category_id);
    const published = new Map<number, number>();
    for (const row of counts) if (row.category_id !== null) published.set(row.category_id, row.total);

    // Only roots are returned and `children` is always empty: see the header.
    const body: ContentCategoryTreeResponse[] = rows
      .filter((row) => row.parent_id === null)
      .map((row) => ({ ...toCategoryResponse(row, published.get(row.id) ?? 0), children: [] }));
    return c.json(body);
  })

  .get("/:content_id", activeUser, async (c) => {
    const user = getUser(c);
    const id = pathInt(c, "content_id");

    const row = await db.query.contents.findFirst({
      where: and(eq(contents.id, id), eq(contents.is_published, true)),
    });
    if (!row) throw notFound("Content not found");

    if (row.is_premium && user.role !== "ADMIN") {
      // subscriptions.user_id is unique, so this can only ever match one row.
      const sub = await db.query.subscriptions.findFirst({
        where: and(
          eq(subscriptions.user_id, user.id),
          eq(subscriptions.status, "ACTIVE"),
          ne(subscriptions.plan, "FREE"),
        ),
      });
      // A null expires_at means "never expires", not "expired".
      const expired = sub?.expires_at != null && new Date(sub.expires_at).getTime() < Date.now();
      if (!sub || expired) throw forbidden("This content requires an active premium subscription");
    }

    const progress = await db.query.content_progress.findFirst({
      where: and(eq(content_progress.user_id, user.id), eq(content_progress.content_id, id)),
    });

    const body: ContentWithProgressResponse = {
      ...toContentResponse(row),
      progress: progress ? toProgressResponse(progress) : null,
    };
    return c.json(body);
  })

  .post("/:content_id/progress", activeUser, validate("json", ContentProgressUpdate), async (c) => {
    const user = getUser(c);
    const id = pathInt(c, "content_id");

    // This route checks only that the content exists — a draft can be progressed through,
    // even though GET /content/{id} refuses to serve it.
    await contentById(id);

    const data = c.req.valid("json");
    const patch = definedOnly(data);
    const existing = await db.query.content_progress.findFirst({
      where: and(eq(content_progress.user_id, user.id), eq(content_progress.content_id, id)),
    });

    const { time_spent_seconds, ...rest } = patch;
    const set: Record<string, unknown> = { ...rest, updated_at: nowIso() };
    if ("time_spent_seconds" in patch) {
      // `progress.total_time_seconds += update_data.pop("time_spent_seconds")`. An explicit
      // null is `int += None`, a TypeError Python never catches, so the client gets a bare
      // 500; an uncaught throw here produces the same text/plain body.
      if (time_spent_seconds == null) {
        throw new Error("unsupported operand type(s) for +=: 'int' and 'NoneType'");
      }
      set.total_time_seconds = (existing?.total_time_seconds ?? 0) + time_spent_seconds;
    }
    // Checked against the parsed body, not the patch: an absent key is None and falsy. On a
    // brand-new record completed_at is null, so the first `is_completed: true` always stamps.
    if (data.is_completed && !existing?.completed_at) {
      set.completed_at = nowIso();
      set.progress_percent = 100;
    }

    let row;
    if (existing) {
      [row] = await db
        .update(content_progress)
        .set(set)
        .where(eq(content_progress.id, existing.id))
        .returning();
    } else {
      const now = nowIso();
      // `ContentProgress(user_id=..., content_id=...)` leaves the rest to the column defaults.
      const values: Record<string, unknown> = {
        user_id: user.id,
        content_id: id,
        is_completed: false,
        completed_at: null,
        progress_percent: 0,
        last_position_seconds: 0,
        total_time_seconds: 0,
        notes: null,
        created_at: now,
        updated_at: now,
        ...set,
      };
      [row] = await db
        .insert(content_progress)
        .values(values as typeof content_progress.$inferInsert)
        .returning();
    }
    return c.json(toProgressResponse(row!));
  })

  // === Admin ===

  .get("/admin/all", adminUser, validate("query", AdminContentListQuery), async (c) => {
    const { page, page_size, is_published } = c.req.valid("query");
    const where = is_published === undefined ? undefined : eq(contents.is_published, is_published);

    const [totals] = await db.select({ total: count() }).from(contents).where(where);
    const total = totals?.total ?? 0;

    const rows = await db
      .select()
      .from(contents)
      .orderBy(desc(contents.created_at), desc(contents.id))
      .where(where)
      .limit(page_size)
      .offset((page - 1) * page_size);

    const body: ContentListResponse = {
      total,
      page,
      page_size,
      total_pages: Math.floor((total + page_size - 1) / page_size),
      items: rows.map(toContentResponse),
    };
    return c.json(body);
  })

  .post("/", adminUser, validate("json", ContentCreate), async (c) => {
    const data = c.req.valid("json");

    const clash = await db.query.contents.findFirst({ where: eq(contents.slug, data.slug) });
    if (clash) throw badRequest("Content with this slug already exists");

    const now = nowIso();
    // `Content(**data.model_dump())` — the full dump, so every schema default is written too.
    const [row] = await db
      .insert(contents)
      .values({
        title: data.title,
        slug: data.slug,
        description: data.description ?? null,
        content_type: apiContentTypeToDb[data.content_type],
        category_id: data.category_id ?? null,
        body: data.body ?? null,
        video_url: data.video_url ?? null,
        video_duration_seconds: data.video_duration_seconds ?? null,
        video_thumbnail_url: data.video_thumbnail_url ?? null,
        resources: data.resources ?? null,
        section: data.section ? apiSectionToDb[data.section] : null,
        domain: data.domain ? apiDomainToDb[data.domain] : null,
        skill_tags: data.skill_tags ?? null,
        is_published: data.is_published,
        is_premium: data.is_premium,
        order_index: data.order_index,
        estimated_time_minutes: data.estimated_time_minutes ?? null,
        related_question_ids: data.related_question_ids ?? null,
        created_at: now,
        updated_at: now,
      })
      .returning();
    return c.json(toContentResponse(row!), 201);
  })

  .patch("/:content_id", adminUser, validate("json", ContentUpdate), async (c) => {
    const id = pathInt(c, "content_id");
    await contentById(id);

    const patch = definedOnly(c.req.valid("json"));
    const set: Record<string, unknown> = { ...patch, updated_at: nowIso() };
    // An explicit null on any of these three reaches the column, and content_type is NOT NULL
    // — a 500 either way: ResponseValidationError there, a constraint violation here.
    if (patch.content_type !== undefined) {
      set.content_type = patch.content_type ? apiContentTypeToDb[patch.content_type] : null;
    }
    if (patch.section !== undefined) set.section = patch.section ? apiSectionToDb[patch.section] : null;
    if (patch.domain !== undefined) set.domain = patch.domain ? apiDomainToDb[patch.domain] : null;

    const [row] = await db.update(contents).set(set).where(eq(contents.id, id)).returning();
    return c.json(toContentResponse(row!));
  })

  .delete("/:content_id", adminUser, async (c) => {
    const id = pathInt(c, "content_id");
    await contentById(id);
    // The FK is ON DELETE CASCADE, so the progress rows go with it. See the header for why
    // FastAPI's 204 is not always a delete.
    await db.delete(contents).where(eq(contents.id, id));
    return c.body(null, 204, { "content-type": "application/json" });
  })

  // === Categories (admin) ===

  .post("/categories", adminUser, validate("json", ContentCategoryCreate), async (c) => {
    const data = c.req.valid("json");

    // Only the slug is checked, though `name` is unique too: a duplicate name is a 500 on
    // both sides, raised by the insert rather than by this guard.
    const clash = await db.query.content_categories.findFirst({
      where: eq(content_categories.slug, data.slug),
    });
    if (clash) throw badRequest("Category with this slug already exists");

    const now = nowIso();
    const [row] = await db
      .insert(content_categories)
      .values({
        name: data.name,
        slug: data.slug,
        description: data.description ?? null,
        icon: data.icon ?? null,
        section: data.section ? apiSectionToDb[data.section] : null,
        domain: data.domain ? apiDomainToDb[data.domain] : null,
        parent_id: data.parent_id ?? null,
        order_index: data.order_index,
        created_at: now,
        updated_at: now,
      })
      .returning();
    // A freshly created category is reported with content_count 0 without asking the database.
    return c.json(toCategoryResponse(row!, 0), 201);
  })

  .patch("/categories/:category_id", adminUser, validate("json", ContentCategoryUpdate), async (c) => {
    const id = pathInt(c, "category_id");
    await categoryById(id);

    const patch = definedOnly(c.req.valid("json"));
    const set: Record<string, unknown> = { ...patch, updated_at: nowIso() };
    if (patch.section !== undefined) set.section = patch.section ? apiSectionToDb[patch.section] : null;
    if (patch.domain !== undefined) set.domain = patch.domain ? apiDomainToDb[patch.domain] : null;

    const [row] = await db
      .update(content_categories)
      .set(set)
      .where(eq(content_categories.id, id))
      .returning();

    // Counted against the path id and including drafts — unlike GET /content/categories.
    const [totals] = await db.select({ total: count() }).from(contents).where(eq(contents.category_id, id));
    return c.json(toCategoryResponse(row!, totals?.total ?? 0));
  })

  .delete("/categories/:category_id", adminUser, async (c) => {
    const id = pathInt(c, "category_id");
    await categoryById(id);
    // Both FKs pointing here are ON DELETE SET NULL, so contents and child categories survive.
    await db.delete(content_categories).where(eq(content_categories.id, id));
    return c.body(null, 204, { "content-type": "application/json" });
  });
