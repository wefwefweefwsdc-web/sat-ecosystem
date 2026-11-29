/**
 * Port of backend/app/api/v1/endpoints/passages.py — every route is admin-only.
 *
 * Two things in the Python are bugs rather than contract, and the port does not copy them:
 *   - POST /passages hands SQLAlchemy a list of PassageFigure *models* for a JSON column,
 *     which json.dumps cannot serialise, so any create that carries `figures` is a 500.
 *     (PATCH escapes it because model_dump() turns the nested models into dicts.) Hono
 *     stores the figures and answers 201.
 *   - The list is ordered by created_at alone, and a bulk import writes one transaction
 *     timestamp across every row it creates, so paging through an imported set can repeat or
 *     skip rows. Hono adds the id as a tiebreaker, which FastAPI leaves unspecified.
 */
import { Hono } from "hono";
import { and, count, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import { PassageCreate, PassageListQuery, PassageUpdate, type PassageListResponse } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { notFound } from "../../lib/errors";
import { definedOnly } from "../../lib/serialize";
import { pathInt, validate } from "../../lib/validation";
import { adminUser, type AuthEnv } from "../../middleware/auth";
import { toPassageResponse, wordCount } from "./serialize";

const { passages } = schema;
const nowIso = () => new Date().toISOString();

async function byId(id: number) {
  const row = await db.query.passages.findFirst({ where: eq(passages.id, id) });
  if (!row) throw notFound("Passage not found");
  return row;
}

export const passagesRoutes = new Hono<AuthEnv>()

  .get("/", adminUser, validate("query", PassageListQuery), async (c) => {
    const { page, page_size, search } = c.req.valid("query");

    // ilike on a NULL column yields NULL, and an OR of NULLs is not true — so a row whose
    // title/source/author are all null only matches through its content, as in SQLAlchemy.
    let where: SQL | undefined;
    if (search) {
      const like = `%${search}%`;
      where = or(
        ilike(passages.title, like),
        ilike(passages.content, like),
        ilike(passages.source, like),
        ilike(passages.author, like),
      );
    }

    const [totals] = await db.select({ total: count() }).from(passages).where(where);
    const total = totals?.total ?? 0;

    const rows = await db
      .select()
      .from(passages)
      .where(where)
      .orderBy(desc(passages.created_at), desc(passages.id))
      .limit(page_size)
      .offset((page - 1) * page_size);

    const body: PassageListResponse = {
      total,
      page,
      page_size,
      total_pages: Math.floor((total + page_size - 1) / page_size),
      items: rows.map(toPassageResponse),
    };
    return c.json(body);
  })

  .post("/", adminUser, validate("json", PassageCreate), async (c) => {
    const data = c.req.valid("json");
    const now = nowIso();
    // The route recomputes the count and ignores whatever word_count the client sent.
    const [row] = await db
      .insert(passages)
      .values({
        title: data.title ?? null,
        content: data.content,
        source: data.source ?? null,
        author: data.author ?? null,
        word_count: wordCount(data.content),
        figures: data.figures ?? null,
        genre: data.genre ?? null,
        topic_tags: data.topic_tags ?? null,
        created_at: now,
        updated_at: now,
      })
      .returning();
    return c.json(toPassageResponse(row!), 201);
  })

  .get("/:passage_id", adminUser, async (c) => {
    return c.json(toPassageResponse(await byId(pathInt(c, "passage_id"))));
  })

  .patch("/:passage_id", adminUser, validate("json", PassageUpdate), async (c) => {
    const id = pathInt(c, "passage_id");
    await byId(id);
    // model_dump(exclude_unset=True): an explicit null is a value, an absent key is not.
    const patch = definedOnly(c.req.valid("json"));
    // "if 'content' in update_data and update_data['content']" — an empty string is stored
    // but leaves the old word_count in place.
    const set: Record<string, unknown> = { ...patch, updated_at: nowIso() };
    if (typeof patch.content === "string" && patch.content) set.word_count = wordCount(patch.content);

    const [row] = await db.update(passages).set(set).where(eq(passages.id, id)).returning();
    return c.json(toPassageResponse(row!));
  })

  .delete("/:passage_id", adminUser, async (c) => {
    const id = pathInt(c, "passage_id");
    await byId(id);
    await db.delete(passages).where(eq(passages.id, id));
    return c.body(null, 204, { "content-type": "application/json" });
  });
