import { Hono } from "hono";
import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "../../db/client";
import { contentEditor, getUser, type AuthEnv } from "../../middleware/auth";
import { validate, pathInt } from "../../lib/validation";
import { badRequest, conflict, notFound } from "../../lib/errors";
import { recordContentActivity, contentVersion } from "./activity";
const NO_STORE = { "cache-control": "private, no-store" };
export const ENTITY_TABLES = {
  question: "questions",
  book_lesson: "book_lessons",
  passage: "passages",
  word: "vocabulary_words",
  math_word: "math_vocab_words",
} as const;
export const editableFields = {
  book_lesson: ["title", "text_content", "task_json"],
  passage: ["title", "content", "author", "source"],
  word: ["word", "definition", "example_sentence", "part_of_speech"],
  math_word: ["word", "definition", "example_sentence", "part_of_speech"],
} as const;
const entity = z.enum(["book_lesson", "passage", "word", "math_word"]);
const reviewEntity = z.enum([
  "question",
  "book_lesson",
  "passage",
  "word",
  "math_word",
]);
const listQuery = z.object({
  kind: z
    .enum(["bank", "course", "test", "book_lesson", "word", "math_word"])
    .default("course"),
  collection_id: z.coerce.number().int().positive().optional(),
  search: z.string().trim().max(200).default(""),
  status: z.enum(["all", "todo", "reviewed", "needs_work"]).default("all"),
  page: z.coerce.number().int().min(1).max(100000).default(1),
  // Items only: a row offset, so a filtered list can step past rows that left the filter.
  offset: z.coerce.number().int().min(0).max(5000000).optional(),
});
const PAGE = 50;
/** The latest verdict anyone gave an item (reviewed / needs work), joined as `r`. */
const latestReview = (type: string, id: SQL) =>
  sql`LEFT JOIN LATERAL (SELECT a.action,a.actor_name,a.created_at FROM content_activity a WHERE a.entity_type=${type} AND a.entity_id=${id} AND a.action IN ('reviewed','needs_work') ORDER BY a.created_at DESC,a.id DESC LIMIT 1) r ON true`;
const reviewCols = (type: string, id: SQL) =>
  sql`r.action AS review,r.actor_name AS review_by,r.created_at AS review_at,EXISTS(SELECT 1 FROM content_activity e WHERE e.entity_type=${type} AND e.entity_id=${id} AND e.action='corrected') AS edited`;
const statusFilter = (status: string) =>
  status === "all"
    ? sql``
    : status === "todo"
      ? sql`AND r.action IS NULL`
      : sql`AND r.action=${status}`;
/** Per-collection counts: items, and how many carry each latest verdict. `ids` yields `id`. */
const tally = (type: string, ids: SQL) =>
  sql`LEFT JOIN LATERAL (SELECT count(*)::int AS items,(count(*) FILTER (WHERE r.action='reviewed'))::int AS reviewed,(count(*) FILTER (WHERE r.action='needs_work'))::int AS needs_work FROM (${ids}) x ${latestReview(type, sql`x.id`)}) s ON true`;
/**
 * A short plain-text preview of stored HTML. Question text can carry base64 images, so the
 * list never ships the column itself: the first 6000 characters are stripped of tags and
 * entities down to 320.
 */
const snippet = (col: SQL) =>
  sql`left(btrim(regexp_replace(replace(replace(replace(regexp_replace(regexp_replace(left(coalesce(${col},''),6000),'<[^>]*(>|$)',' ','g'),'&(nbsp|#160);',' ','g'),'&lt;','<'),'&gt;','>'),'&amp;','&'),'[[:space:]]+',' ','g')),320)`;
const questionCols = sql`q.id,'question' AS entity_type,${snippet(sql`q.question_text`)} AS title,(q.question_image_url IS NOT NULL OR position('<img' in q.question_text)>0) AS has_image,q.question_type::text AS question_type,m.section::text AS section,m.module::text AS module,m.difficulty::text AS module_difficulty,q.question_number AS number,${reviewCols("question", sql`q.id`)}`;
export { contentVersion };
export function validateEditorialChanges(
  kind: keyof typeof editableFields,
  changes: Record<string, unknown>,
) {
  const allowed: readonly string[] = editableFields[kind];
  if (Object.keys(changes).some((key) => !allowed.includes(key)))
    throw badRequest("This field is not editable by a Checker");
  for (const [key, value] of Object.entries(changes)) {
    if (value !== null && (typeof value !== "string" || value.length > 200000))
      throw badRequest(
        "Content must be text (at most 200000 characters) or null",
      );
    if (
      ["word", "definition", "content", "title"].includes(key) &&
      (key !== "title" || kind === "book_lesson") &&
      (typeof value !== "string" || !value.trim())
    )
      throw badRequest(key + " cannot be empty");
    if (
      ["word", "title", "author", "source"].includes(key) &&
      typeof value === "string" &&
      value.length > 255
    )
      throw badRequest(key + " is too long");
    if (
      key === "part_of_speech" &&
      typeof value === "string" &&
      value.length > 50
    )
      throw badRequest("Part of speech is too long");
    if (key === "task_json" && value !== null && value !== "") {
      let tasks: unknown;
      try {
        tasks = JSON.parse(String(value));
      } catch {
        throw badRequest("Quiz must contain valid JSON");
      }
      const quiz = z.array(
        z
          .object({
            question_text: z.string().trim().min(1),
            options: z
              .array(
                z.object({
                  id: z.string().min(1),
                  text: z.string().trim().min(1),
                }),
              )
              .min(2),
            correct_answer: z.string(),
          })
          .refine(
            (q) =>
              new Set(q.options.map((o) => o.id)).size === q.options.length &&
              q.options.some((o) => o.id === q.correct_answer),
            "Answers must refer to unique option IDs",
          ),
      );
      if (!quiz.safeParse(tasks).success)
        throw badRequest(
          "Quiz questions need text, at least two options with unique IDs, and a matching correct answer",
        );
    }
  }
  return changes;
}
export const checkerRoutes = new Hono<AuthEnv>()
  .use("*", contentEditor)
  .get("/collections", validate("query", listQuery), async (c) => {
    const q = c.req.valid("query");
    const offset = (q.page - 1) * PAGE;
    const search = "%" + q.search.replace(/[\\%_]/g, "\\$&") + "%";
    let rows: unknown[] = [];
    if (q.kind === "test") {
      rows = await db.execute(sql`WITH page AS (
          SELECT id,title,is_published,(is_mock OR in_mock_course) AS is_mock FROM tests
          WHERE title ILIKE ${search} ORDER BY id DESC LIMIT ${PAGE} OFFSET ${offset})
        SELECT p.*,s.items,s.reviewed,s.needs_work FROM page p
        ${tally("question", sql`SELECT q.id FROM questions q JOIN test_modules m ON m.id=q.module_id WHERE m.test_id=p.id`)}
        ORDER BY p.id DESC`);
    } else if (q.kind === "course" || q.kind === "book_lesson") {
      const books = q.kind === "book_lesson" ? sql`AND is_book_course` : sql``;
      const ids =
        q.kind === "course"
          ? sql`SELECT hp.question_id AS id FROM homework_pool hp JOIN course_topics ct ON ct.id=hp.topic_id WHERE ct.course_id=p.id
              UNION SELECT bp.question_id FROM book_unit_pool bp JOIN book_units u ON u.id=bp.unit_id JOIN course_topics ct ON ct.id=u.topic_id WHERE ct.course_id=p.id`
          : sql`SELECT l.id FROM book_lessons l JOIN book_units u ON u.id=l.unit_id JOIN course_topics ct ON ct.id=u.topic_id WHERE ct.course_id=p.id`;
      rows = await db.execute(sql`WITH page AS (
          SELECT id,title,is_published,is_book_course,order_index FROM courses
          WHERE title ILIKE ${search} ${books} ORDER BY order_index,id LIMIT ${PAGE} OFFSET ${offset})
        SELECT p.id,p.title,p.is_published,p.is_book_course,s.items,s.reviewed,s.needs_work FROM page p
        ${tally(q.kind === "course" ? "question" : "book_lesson", ids)}
        ORDER BY p.order_index,p.id`);
    } else if (q.kind === "word") {
      rows = await db.execute(sql`WITH page AS (
          SELECT vs.id,vs.title,b.title AS parent,b.order_index AS bo,vs.order_index AS so FROM vocabulary_sets vs
          LEFT JOIN vocabulary_books b ON b.id=vs.book_id
          WHERE vs.title ILIKE ${search} OR b.title ILIKE ${search}
          ORDER BY b.order_index,vs.order_index,vs.id LIMIT ${PAGE} OFFSET ${offset})
        SELECT p.id,p.title,p.parent,s.items,s.reviewed,s.needs_work FROM page p
        ${tally("word", sql`SELECT w.id FROM vocabulary_words w WHERE w.set_id=p.id`)}
        ORDER BY p.bo,p.so,p.id`);
    } else if (q.kind === "math_word") {
      rows = await db.execute(sql`WITH page AS (
          SELECT id,title,order_index FROM math_vocab_units WHERE title ILIKE ${search}
          ORDER BY order_index,id LIMIT ${PAGE} OFFSET ${offset})
        SELECT p.id,p.title,s.items,s.reviewed,s.needs_work FROM page p
        ${tally("math_word", sql`SELECT w.id FROM math_vocab_words w WHERE w.unit_id=p.id`)}
        ORDER BY p.order_index,p.id`);
    }
    return c.json(rows, 200, NO_STORE);
  })
  .get("/items", validate("query", listQuery), async (c) => {
    const q = c.req.valid("query");
    const offset = q.offset ?? (q.page - 1) * PAGE;
    const search = "%" + q.search.replace(/[\\%_]/g, "\\$&") + "%";
    const status = statusFilter(q.status);
    // "#123" opens one id; bare digits match the id or the text; anything else is text.
    const idMatch = /^(#?)(\d{1,9})$/.exec(q.search);
    const questionSearch = !q.search
      ? sql``
      : idMatch
        ? idMatch[1]
          ? sql`AND q.id=${Number(idMatch[2])}`
          : sql`AND (q.id=${Number(idMatch[2])} OR q.question_text ILIKE ${search})`
        : sql`AND q.question_text ILIKE ${search}`;
    const page = sql`LIMIT ${PAGE} OFFSET ${offset}`;
    let rows;
    if (q.kind === "bank") {
      rows = await db.execute(sql`SELECT ${questionCols},t.title AS context FROM questions q
        JOIN test_modules m ON m.id=q.module_id JOIN tests t ON t.id=m.test_id
        ${latestReview("question", sql`q.id`)}
        WHERE true ${questionSearch} ${status} ORDER BY q.id DESC ${page}`);
    } else if (q.kind === "course") {
      if (!q.collection_id) throw badRequest("Choose a course");
      rows = await db.execute(sql`WITH pool AS (
          SELECT hp.question_id AS id,ct.order_index AS topic_order,hp.order_index AS pos,ct.title AS topic
            FROM homework_pool hp JOIN course_topics ct ON ct.id=hp.topic_id WHERE ct.course_id=${q.collection_id}
          UNION ALL
          SELECT bp.question_id,ct.order_index,bp.order_index,ct.title||' · '||u.title
            FROM book_unit_pool bp JOIN book_units u ON u.id=bp.unit_id JOIN course_topics ct ON ct.id=u.topic_id WHERE ct.course_id=${q.collection_id}
        ), picked AS (
          SELECT id,min(topic_order) AS topic_order,min(pos) AS pos,string_agg(DISTINCT topic,', ') AS context FROM pool GROUP BY id)
        SELECT ${questionCols},p.context FROM picked p
        JOIN questions q ON q.id=p.id JOIN test_modules m ON m.id=q.module_id
        ${latestReview("question", sql`q.id`)}
        WHERE true ${questionSearch} ${status} ORDER BY p.topic_order,p.pos,q.id ${page}`);
    } else if (q.kind === "test") {
      if (!q.collection_id) throw badRequest("Choose a test");
      rows = await db.execute(sql`SELECT ${questionCols} FROM questions q
        JOIN test_modules m ON m.id=q.module_id
        ${latestReview("question", sql`q.id`)}
        WHERE m.test_id=${q.collection_id} ${questionSearch} ${status}
        ORDER BY m.order_index,q.question_number,q.id ${page}`);
    } else if (q.kind === "book_lesson") {
      const scope = q.collection_id ? sql`AND ct.course_id=${q.collection_id}` : sql``;
      rows = await db.execute(sql`SELECT l.id,'book_lesson' AS entity_type,l.title,
          ${snippet(sql`l.text_content`)} AS detail,co.title||' · '||u.title AS context,l.is_published,
          (l.task_json IS NOT NULL AND btrim(l.task_json)<>'') AS has_quiz,${reviewCols("book_lesson", sql`l.id`)}
        FROM book_lessons l JOIN book_units u ON u.id=l.unit_id JOIN course_topics ct ON ct.id=u.topic_id JOIN courses co ON co.id=ct.course_id
        ${latestReview("book_lesson", sql`l.id`)}
        WHERE l.title ILIKE ${search} ${scope} ${status}
        ORDER BY ${q.collection_id ? sql`ct.order_index,u.order_index,l.order_index,l.id` : sql`l.id`} ${page}`);
    } else {
      const parent =
        q.kind === "word"
          ? sql`LEFT JOIN vocabulary_sets g ON g.id=w.set_id`
          : sql`LEFT JOIN math_vocab_units g ON g.id=w.unit_id`;
      const scope = q.collection_id
        ? q.kind === "word"
          ? sql`AND w.set_id=${q.collection_id}`
          : sql`AND w.unit_id=${q.collection_id}`
        : sql``;
      rows = await db.execute(sql`SELECT w.id,${q.kind} AS entity_type,w.word AS title,left(w.definition,320) AS detail,
          w.part_of_speech,g.title AS context,${reviewCols(q.kind, sql`w.id`)}
        FROM ${sql.raw(ENTITY_TABLES[q.kind])} w ${parent}
        ${latestReview(q.kind, sql`w.id`)}
        WHERE (w.word ILIKE ${search} OR w.definition ILIKE ${search}) ${scope} ${status}
        ORDER BY ${q.collection_id ? sql`w.order_index,w.id` : sql`w.id`} ${page}`);
    }
    return c.json(rows, 200, NO_STORE);
  })
  .get(
    "/content/:kind/:id",
    validate(
      "param",
      z.object({ kind: entity, id: z.coerce.number().int().positive() }),
    ),
    async (c) => {
      const { kind, id } = c.req.valid("param");
      const [row] = await db.execute(
        sql`SELECT * FROM ${sql.raw(ENTITY_TABLES[kind])} WHERE id=${id}`,
      );
      if (!row) throw notFound("Content not found");
      return c.json({ data: row, version: contentVersion(row) }, 200, NO_STORE);
    },
  )
  .patch(
    "/content/:kind/:id",
    validate(
      "param",
      z.object({ kind: entity, id: z.coerce.number().int().positive() }),
    ),
    validate(
      "json",
      z.object({
        version: z.string().regex(/^[a-f0-9]{64}$/),
        changes: z.record(z.string(), z.unknown()),
      }),
    ),
    async (c) => {
      const { kind, id } = c.req.valid("param");
      const body = c.req.valid("json");
      const changes = validateEditorialChanges(kind, body.changes);
      const result = await db.transaction(async (tx) => {
        const table = sql.raw(ENTITY_TABLES[kind]);
        const [row] = await tx.execute(
          sql`SELECT * FROM ${table} WHERE id=${id} FOR UPDATE`,
        );
        if (!row) throw notFound("Content not found");
        if (contentVersion(row) !== body.version)
          throw conflict("This content changed. Reload it before saving.");
        const fields = Object.keys(changes).filter(
          (k) => JSON.stringify(changes[k]) !== JSON.stringify(row[k]),
        );
        if (!fields.length) return { data: row, version: contentVersion(row) };
        const assignments = fields.map(
          (k) => sql`${sql.raw('"' + k + '"')}=${changes[k] as string | null}`,
        );
        if (kind === "book_lesson" || kind === "passage")
          assignments.push(sql`updated_at=now()`);
        const [fresh] = await tx.execute(
          sql`UPDATE ${table} SET ${sql.join(assignments, sql`, `)} WHERE id=${id} RETURNING *`,
        );
        await recordContentActivity(
          tx,
          getUser(c),
          kind,
          id,
          "corrected",
          fields,
        );
        return { data: fresh, version: contentVersion(fresh) };
      });
      return c.json(result, 200, NO_STORE);
    },
  )
  .post(
    "/reviews",
    validate(
      "json",
      z.object({
        entity_type: reviewEntity,
        entity_id: z.number().int().positive(),
        status: z.enum(["reviewed", "needs_work"]),
        note: z.string().trim().max(1000).optional(),
      }),
    ),
    async (c) => {
      const body = c.req.valid("json");
      const actor = getUser(c);
      await db.transaction(async (tx) => {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtext(${`review:${body.entity_type}:${body.entity_id}`}))`,
        );
        const [row] = await tx.execute(
          sql`SELECT id FROM ${sql.raw(ENTITY_TABLES[body.entity_type])} WHERE id=${body.entity_id}`,
        );
        if (!row) throw notFound("Content not found");
        // The lists show the latest verdict anyone gave, so a repeat is skipped only when it
        // would change nothing: same person, same verdict, nobody else in between.
        const [prior] = await tx.execute(
          sql`SELECT action,actor_id FROM content_activity WHERE entity_type=${body.entity_type} AND entity_id=${body.entity_id} AND action IN ('reviewed','needs_work') ORDER BY created_at DESC,id DESC LIMIT 1`,
        );
        if (prior?.action !== body.status || prior?.actor_id !== actor.id)
          await recordContentActivity(
            tx,
            actor,
            body.entity_type,
            body.entity_id,
            body.status,
            [],
            body.note ?? null,
          );
      });
      return c.json({ ok: true }, 200, NO_STORE);
    },
  )
  .get("/activity", async (c) => {
    const actor = getUser(c);
    const scope =
      actor.role === "ADMIN" ? sql`` : sql`AND actor_id=${actor.id}`;
    const rows = await db.execute(
      sql`SELECT actor_id,actor_name,entity_type,action,count(DISTINCT entity_id)::int AS items FROM content_activity WHERE created_at>=now()-interval '24 hours' ${scope} GROUP BY actor_id,actor_name,entity_type,action ORDER BY actor_name,entity_type,action`,
    );
    return c.json(rows, 200, NO_STORE);
  });
