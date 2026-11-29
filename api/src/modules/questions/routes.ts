/**
 * Port of backend/app/api/v1/endpoints/questions.py — the question bank.
 *
 * The list is the one route here a student may call: FastAPI guards it with ActiveUser, not
 * AdminUser, and narrows a non-admin to questions from published tests. Export, stats and
 * bulk import are admin-only.
 *
 * The filters deserve a note, because they look like enums and are not. Python declares every
 * one of them `str | None`, so the raw query string goes straight to SQLAlchemy, which happily
 * compares it against the Postgres enum. That means two things the port must copy exactly:
 * both spellings work (`domain=algebra` and `domain=ALGEBRA`, the API value and the database
 * label), and an unknown value is not a 422 but a driver error — a plain-text 500 from
 * Starlette's ServerErrorMiddleware. So the value is mapped where it is known and otherwise
 * passed through untouched, and the same crash happens for the same reason.
 */
import { Hono } from "hono";
import { and, count, desc, eq, inArray, isNull, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import {
  BulkImportRequest,
  QuestionApplyEdit,
  QuestionExportQuery,
  QuestionListQuery,
  type BulkImportResponse,
  type QuestionBankItem,
  type QuestionBankResponse,
  type QuestionExportItem,
  type QuestionHeldBackResponse,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import {
  apiDomainToDb,
  apiQuestionDifficultyToDb,
  apiQuestionTypeToDb,
  apiSectionToDb,
  dbDomainToApi,
  dbQuestionDifficultyToApi,
  dbQuestionTypeToApi,
  dbSectionToApi,
} from "../../lib/enums";
import { notFound } from "../../lib/errors";
import { round1 } from "../../lib/numbers";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, contentEditor, getUser, type AuthEnv } from "../../middleware/auth";
import { applyEdit, findCopies } from "./copies";
import { isQuestionUnusable } from "./quality";
import { heldBackReport } from "./serving";
import { plainText, TAG_PATTERN } from "./text";

const { homework_pool, passages, questions, test_modules, tests } = schema;
const nowIso = () => new Date().toISOString();

/** API value → database label where we know it, and the client's own string where we don't. */
function dbLabel(map: Record<string, string>, value: string): string {
  return map[value] ?? value;
}

/**
 * Compare an enum column against a string the client chose. Deliberately untyped: an unknown
 * label has to reach Postgres so it fails there, the way SQLAlchemy's does.
 */
function enumEq(column: PgColumn, value: string): SQL {
  return sql`${column} = ${value}`;
}

const apiDomain = (label: string | null) =>
  label ? (dbDomainToApi[label as keyof typeof dbDomainToApi] ?? null) : null;
const apiDifficulty = (label: string | null) =>
  label ? (dbQuestionDifficultyToApi[label as keyof typeof dbQuestionDifficultyToApi] ?? null) : null;
const apiQuestionType = (label: string) =>
  dbQuestionTypeToApi[label as keyof typeof dbQuestionTypeToApi] ?? label;
const apiSection = (label: string) => dbSectionToApi[label as keyof typeof dbSectionToApi] ?? label;

/** `q.question_text[:200] + "..."` — Python slices by character, and so does this. */
function truncate(text: string, limit: number, ellipsis: string): string {
  return text.length > limit ? text.slice(0, limit) + ellipsis : text;
}

/** `round((correct / answered) * 100, 1)` — null until the question has been answered once. */
function accuracyOf(timesCorrect: number, timesAnswered: number): number | null {
  return timesAnswered > 0 ? round1((timesCorrect / timesAnswered) * 100) : null;
}

/** `%term%` for ILIKE, with the term's own `\`, `%` and `_` matched as themselves. */
function containsPattern(term: string): string {
  return `%${term.replace(/[\\%_]/g, "\\$&")}%`;
}

/**
 * The visible text of an HTML column contains the pattern. The raw ILIKE is the cheap first
 * pass; the second, with the tags removed, is what stops the letters of an inline base64 image
 * or an attribute from counting as a hit. Only real tags are removed (`TAG_PATTERN`): a raw `<` in
 * "if x < 5, what is y" must not take the rest of the stem with it. A phrase that markup splits in
 * two is still missed.
 */
function visibleIlike(expr: SQL | PgColumn, pattern: string): SQL {
  return sql`(${expr} ILIKE ${pattern} ESCAPE '\\' AND regexp_replace(${expr}, ${TAG_PATTERN}::text, '', 'gi') ILIKE ${pattern} ESCAPE '\\')`;
}

type MatchPlace = "text" | "option" | "explanation" | "passage";

/**
 * Every place a search term is looked for, in the order `matched_in` reports them, so the stem
 * wins a tie. The explanation is searched for an admin only: it names the right answer, and
 * this route also answers pupils.
 */
function searchPlaces(term: string, isAdmin: boolean): [MatchPlace, SQL][] {
  const pattern = containsPattern(term);
  const places: [MatchPlace, SQL][] = [
    ["text", visibleIlike(questions.question_text, pattern)],
    [
      "option",
      // `options` is jsonb and not every stored value is an array, so anything else reads as
      // no options rather than as an error out of jsonb_array_elements.
      sql`EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(${questions.options}) = 'array' THEN ${questions.options} ELSE '[]'::jsonb END) AS opt WHERE ${visibleIlike(sql`opt->>'text'`, pattern)})`,
    ],
  ];
  if (isAdmin) places.push(["explanation", visibleIlike(questions.explanation, pattern)]);
  places.push([
    "passage",
    sql`EXISTS (SELECT 1 FROM ${passages} WHERE ${passages.id} = ${questions.passage_id} AND ${visibleIlike(passages.content, pattern)})`,
  ]);
  return places;
}

interface SearchFilter {
  where: SQL | null;
  places: [MatchPlace, SQL][];
}

/** The `search` parameter: `#123` is an id, anything else is looked for in every place above. */
function searchFilter(search: string | undefined, isAdmin: boolean): SearchFilter {
  const term = search?.trim() ?? "";
  if (!term) return { where: null, places: [] };
  // `#123` looks the question up by id. Python guards this with str.isdigit(), which also
  // accepts non-ASCII digits — `#²` passes the guard and then raises inside int(). Nobody
  // types that; ASCII digits only, and anything else falls through to the text search.
  const byId = /^#(\d+)$/.exec(term);
  if (byId) {
    // ids are int4: "#99999999999" is a question that cannot exist, not a query Postgres refuses.
    const id = Number(byId[1]);
    const where = Number.isSafeInteger(id) && id <= 2147483647 ? eq(questions.id, id) : sql`false`;
    return { where, places: [] };
  }
  const places = searchPlaces(term, isAdmin);
  return { where: or(...places.map(([, hit]) => hit)) ?? null, places };
}

/**
 * `CASE WHEN <stem hit> THEN 'text' WHEN <option hit> THEN 'option' … END`. The arms repeat the
 * WHERE's own tests, so a row is never labelled with a place that did not match.
 */
function matchedIn(places: [MatchPlace, SQL][]): SQL<MatchPlace | null> {
  if (places.length === 0) return sql<null>`NULL`;
  const arms = places.map(([name, hit]) => sql`WHEN ${hit} THEN ${sql.raw(`'${name}'`)}`);
  return sql<MatchPlace | null>`CASE ${sql.join(arms, sql` `)} END`;
}

/** An option as a bank row previews it: its id and its words, cut short. */
function optionPreview(options: unknown): { id: string; text: string }[] | null {
  if (!Array.isArray(options)) return null;
  return options
    .filter((o): o is Record<string, unknown> => !!o && typeof o === "object" && !Array.isArray(o))
    .map((o) => ({ id: String(o["id"] ?? ""), text: truncate(plainText(o["text"]), 120, "…") }));
}

/** The filters `list` and `export` share, in the order the Python applies them. */
function commonFilters(q: { section?: string; domain?: string; difficulty?: string }): SQL[] {
  const where: SQL[] = [];
  if (q.section) where.push(enumEq(test_modules.section, dbLabel(apiSectionToDb, q.section)));
  if (q.domain) where.push(enumEq(questions.domain, dbLabel(apiDomainToDb, q.domain)));
  if (q.difficulty) where.push(enumEq(questions.difficulty, dbLabel(apiQuestionDifficultyToDb, q.difficulty)));
  return where;
}

export const questionsRoutes = new Hono<AuthEnv>()

  .get("/", activeUser, validate("query", QuestionListQuery), async (c) => {
    const user = c.get("user");
    const query = c.req.valid("query");
    const { page, page_size } = query;

    const isAdmin = user.role === "ADMIN" || user.role === "CHECKER";

    const where: SQL[] = [];
    // A teacher is not an admin here, so teachers see the published-only view students get.
    if (!isAdmin) where.push(eq(tests.is_published, true));
    // A unit test's questions open with its lesson (courses/unitTests.ts), not in a search.
    if (!isAdmin) where.push(isNull(tests.unit_course_id));

    const search = searchFilter(query.search, isAdmin);
    if (search.where) where.push(search.where);
    where.push(...commonFilters(query));
    if (query.question_type) {
      where.push(enumEq(questions.question_type, dbLabel(apiQuestionTypeToDb, query.question_type)));
    }
    // `if test_id:` in Python, so test_id=0 is falsy and filters nothing at all.
    if (query.test_id) where.push(eq(test_modules.test_id, query.test_id));
    if (query.course_import_only === true) {
      where.push(inArray(questions.id, db.select({ id: homework_pool.question_id }).from(homework_pool)));
    } else if (query.course_import_only === false) {
      where.push(notInArray(questions.id, db.select({ id: homework_pool.question_id }).from(homework_pool)));
    }
    // Any other value of `source` — including a misspelling — is silently ignored.
    if (query.source === "official") where.push(eq(questions.is_official, true));
    else if (query.source === "platform") where.push(eq(questions.is_official, false));

    const condition = where.length ? and(...where) : undefined;

    const [totals] = await db
      .select({ total: count() })
      .from(questions)
      .innerJoin(test_modules, eq(questions.module_id, test_modules.id))
      .innerJoin(tests, eq(test_modules.test_id, tests.id))
      .where(condition);
    const total = totals?.total ?? 0;

    const rows = await db
      .select({
        question: questions,
        module: test_modules,
        test: tests,
        matched_in: matchedIn(isAdmin ? search.places : []),
      })
      .from(questions)
      .innerJoin(test_modules, eq(questions.module_id, test_modules.id))
      .innerJoin(tests, eq(test_modules.test_id, tests.id))
      .where(condition)
      .orderBy(desc(questions.id))
      .limit(page_size)
      .offset((page - 1) * page_size);

    // The join is an inner one, so `q.module` and `q.module.test` are always there — the
    // `else ""` / `else 0` fallbacks in the Python are unreachable.
    const items: QuestionBankItem[] = rows.map(({ question: q, module, test, matched_in }) => ({
      id: q.id,
      question_number: q.question_number,
      question_text: truncate(q.question_text, 200, "..."),
      question_type: apiQuestionType(q.question_type),
      domain: apiDomain(q.domain),
      difficulty: apiDifficulty(q.difficulty),
      times_answered: q.times_answered,
      times_correct: q.times_correct,
      accuracy: accuracyOf(q.times_correct, q.times_answered),
      module_id: q.module_id,
      module_section: apiSection(module.section),
      test_id: module.test_id,
      test_title: test.title,
      is_official: q.is_official,
      // The options and the key are an admin's: this route also answers pupils, and a published
      // test's answer key must not be one list call away.
      matched_in: isAdmin ? matched_in : null,
      options: isAdmin ? optionPreview(q.options) : null,
      correct_answer: isAdmin && Array.isArray(q.correct_answer) ? q.correct_answer.map(String) : null,
    }));

    const body: QuestionBankResponse = {
      total,
      page,
      page_size,
      total_pages: Math.floor((total + page_size - 1) / page_size),
      items,
    };
    return c.json(body);
  })

  .get("/export", adminUser, validate("query", QuestionExportQuery), async (c) => {
    const query = c.req.valid("query");

    const where: SQL[] = [];
    // The list's own search, so an export holds the rows the admin was looking at.
    const search = searchFilter(query.search, true);
    if (search.where) where.push(search.where);
    where.push(...commonFilters(query));

    const rows = await db
      .select({ question: questions, module: test_modules, test: tests, passage: passages })
      .from(questions)
      .innerJoin(test_modules, eq(questions.module_id, test_modules.id))
      .innerJoin(tests, eq(test_modules.test_id, tests.id))
      // The passage is optional, so this one has to be a left join to keep math questions.
      .leftJoin(passages, eq(questions.passage_id, passages.id))
      .where(where.length ? and(...where) : undefined)
      .orderBy(desc(questions.id))
      .limit(query.limit);

    const items: QuestionExportItem[] = rows.map(({ question: q, module, test, passage }) => ({
      id: q.id,
      question_number: q.question_number,
      question_text: q.question_text,
      question_type: apiQuestionType(q.question_type),
      options: (q.options as unknown[] | null) ?? null,
      correct_answer: (q.correct_answer as string[] | null) ?? null,
      explanation: q.explanation,
      explanation_video_url: q.explanation_video_url,
      domain: apiDomain(q.domain),
      difficulty: apiDifficulty(q.difficulty),
      module_section: apiSection(module.section),
      test_title: test.title,
      passage_text: passage?.content ?? null,
    }));
    return c.json(items);
  })

  .get("/stats", contentEditor, async (c) => {
    // Unjoined, so this counts every question in the bank — including ones whose test was
    // never published, which the list route would hide from a student.
    const [totals] = await db.select({ total: count() }).from(questions);

    // GROUP BY has no order of its own; FastAPI hands back whatever Postgres gives it. Sorted
    // by label so the same database always produces the same object.
    const domainRows = await db
      .select({ label: questions.domain, n: count() })
      .from(questions)
      .groupBy(questions.domain)
      .orderBy(questions.domain);
    const by_domain: Record<string, number> = {};
    for (const row of domainRows) {
      const key = apiDomain(row.label);
      if (key) by_domain[key] = row.n;
    }

    const difficultyRows = await db
      .select({ label: questions.difficulty, n: count() })
      .from(questions)
      .groupBy(questions.difficulty)
      .orderBy(questions.difficulty);
    const by_difficulty: Record<string, number> = {};
    for (const row of difficultyRows) {
      const key = apiDifficulty(row.label);
      if (key) by_difficulty[key] = row.n;
    }

    // Lowest accuracy first, among questions answered enough times for that to mean anything.
    // Ties are undefined in the Python; the id keeps them stable here.
    const hardest = await db
      .select()
      .from(questions)
      .where(sql`${questions.times_answered} >= 5`)
      .orderBy(sql`${questions.times_correct} * 1.0 / ${questions.times_answered} ASC`, questions.id)
      .limit(5);

    return c.json({
      total: totals?.total ?? 0,
      by_domain,
      by_difficulty,
      hardest_questions: hardest.map((q) => ({
        id: q.id,
        // 100 characters, and no ellipsis — unlike the list, which adds one.
        text: truncate(q.question_text, 100, ""),
        domain: apiDomain(q.domain),
        accuracy: accuracyOf(q.times_correct, q.times_answered),
      })),
    });
  })

  // What the Question Bank holds back from pupils (no explanation, a blank choice, a key that
  // names no choice, a picture note left in the stem…), counted over the whole bank.
  .get("/held-back", contentEditor, async (c) => {
    const report: QuestionHeldBackResponse = await heldBackReport();
    return c.json(report);
  })

  .post("/bulk", adminUser, validate("json", BulkImportRequest), async (c) => {
    const data = c.req.valid("json");

    const module = await db.query.test_modules.findFirst({ where: eq(test_modules.id, data.module_id) });
    if (!module) throw notFound("Module not found");

    const [maxRow] = await db
      .select({ max: sql<number | null>`max(${questions.question_number})` })
      .from(questions)
      .where(eq(questions.module_id, data.module_id));
    const currentMax = maxRow?.max ?? 0;

    const errors: string[] = [];
    const rows: (typeof questions.$inferInsert)[] = [];

    data.questions.forEach((q, i) => {
      try {
        if (isQuestionUnusable(q.question_text, q.question_image_url, q.options, q.question_type)) {
          errors.push(
            `Question ${i + 1}: skipped — no text/image, or too few options; ` +
              "would render blank for students",
          );
          return;
        }
        rows.push({
          module_id: data.module_id,
          // `current_max + i + 1` counts every question in the request, skipped ones included,
          // so a skip leaves a hole in the numbering rather than closing it up.
          question_number: currentMax + i + 1,
          question_text: q.question_text,
          question_type: apiQuestionTypeToDb[q.question_type],
          options: q.options ?? null,
          correct_answer: q.correct_answer,
          explanation: q.explanation ?? null,
          // SQLAlchemy leaves a column out of the INSERT when the value is None *and* the
          // column has a Python-side default, so an explicit `difficulty=None` still lands as
          // MEDIUM (backend/app/models/test.py:169). `domain` has no such default, so its None
          // is a real NULL.
          difficulty: q.difficulty ? apiQuestionDifficultyToDb[q.difficulty] : "MEDIUM",
          domain: q.domain ? apiDomainToDb[q.domain] : null,
          question_image_url: q.question_image_url ?? null,
          times_answered: 0,
          times_correct: 0,
          created_at: nowIso(),
          updated_at: nowIso(),
        });
      } catch (err) {
        // The Python loop wraps its whole body in `except Exception as e` and reports
        // `str(e)`, so a malformed option is one error line, not a failed request.
        errors.push(`Question ${i + 1}: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    // One flush in the Python, and get_db commits it after the handler returns: the whole
    // import lands or none of it does.
    if (rows.length) await db.insert(questions).values(rows);

    const body: BulkImportResponse = { imported: rows.length, errors };
    return c.json(body);
  })

  // ── One question, edited everywhere it appears ────────────────────────────────────────────
  // The rows that carry the same question (copies made by imports and the create-test loop),
  // and one edit applied to the question and the copies the admin kept ticked. See copies.ts.
  .get("/:question_id/copies", contentEditor, async (c) => {
    return c.json(await findCopies(pathInt(c, "question_id")));
  })

  .post("/:question_id/apply-edit", contentEditor, validate("json", QuestionApplyEdit), async (c) => {
    const me = getUser(c);
    const questionId = pathInt(c, "question_id");
    const result = await applyEdit(questionId, c.req.valid("json"), me);
    console.log(`[question-edit] admin ${me.id} q${questionId} +${result.applied.length} copies`);
    return c.json(result);
  });
