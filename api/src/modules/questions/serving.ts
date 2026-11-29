/**
 * Is this question ready to hand to a pupil in the Question Bank?
 *
 * quality.ts asks only "would the card render blank". A drill needs more than a card: the pupil
 * reads the stem, picks a choice, and after submitting sees the right answer and why. So a
 * question is held back from drills when any of that is missing:
 *
 * - `stem`            no text and no picture to read
 * - `options`         a multiple-choice question with fewer than two choices, a blank choice
 *                     among them ("D" with nothing in it), a choice with no id or a repeated
 *                     one; or an options value that is not a list of objects at all, which
 *                     would fail the drill response
 * - `answer_key`      no answer, an answer that is not a list of strings (submit would fail),
 *                     or, for multiple choice, no answer that names one of the choices
 * - `explanation`     nothing to show after the answer: no text, picture or video
 * - `missing_picture` the stem or a choice still says `[IMAGE: …]` / `[FIGURE 2: …]` (what an
 *                     import leaves when it could not place a picture) or a raw `[[TABLE 1]]`
 *
 * `held_back` in GET /questions/held-back lists these for the admin to fix; the drill engine
 * skips them (drills/service.ts). Tests, homework and unit tests are not filtered here: those
 * are built by hand and checked by the Test Builder when they are published.
 */
import { desc, eq, lt, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type { QuestionHeldBackItem, QuestionHeldBackResponse } from "@sat/contracts";
import { db, schema, sql as rawSql } from "../../db/client";
import { dbDomainToApi, dbQuestionTypeToApi, dbSectionToApi } from "../../lib/enums";
import { hasUsableOptions, hasUsableStem } from "./quality";
import { plainText } from "./text";

const { questions, test_modules, tests } = schema;

export const SERVING_PROBLEMS = ["stem", "options", "answer_key", "explanation", "missing_picture"] as const;
export type ServingProblem = (typeof SERVING_PROBLEMS)[number];

/** The columns the check reads; a full `questions` row satisfies it. */
export interface ServingFields {
  question_text: string | null;
  question_image_url: string | null;
  /** The database enum name: MULTIPLE_CHOICE, MULTIPLE_CHOICE_MATH or STUDENT_PRODUCED_RESPONSE. */
  question_type: string;
  options: unknown;
  correct_answer: unknown;
  explanation: string | null;
  explanation_image_url: string | null;
  explanation_video_url: string | null;
}

const TAG = /<[^>]+>/g;

/**
 * `[IMAGE: …]`, `[FIGURE 2: …]`, `[TABLE: …]`: the note an import (or an AI writing one) leaves
 * where a picture should be. `[[FIGURE 1]]`, `[[TABLE 1]]`, `[[IMAGE 1]]`: a marker that was never
 * replaced. A plain "[Figure 1]" in a sentence is neither and is left alone.
 */
const PICTURE_NOTE =
  /\[\s*(?:image|photo|figure|fig\.?|table|graph|diagram|chart)\s*\d*\s*:|\[\[\s*(?:image|figure|fig\.?|table)\s*\d+\s*\]\]/i;

function isBlankHtml(value: unknown): boolean {
  if (typeof value !== "string" || !value) return true;
  if (value.toLowerCase().includes("<img")) return false;
  return !value.replace(TAG, "").replace(/&nbsp;|&#160;/gi, " ").trim();
}

function hasPictureNote(value: unknown): boolean {
  return typeof value === "string" && PICTURE_NOTE.test(value);
}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** Everything wrong with `q` for a drill, in SERVING_PROBLEMS order; empty means ready. */
export function servingProblems(q: ServingFields): ServingProblem[] {
  const problems = new Set<ServingProblem>();
  const apiType = dbQuestionTypeToApi[q.question_type as keyof typeof dbQuestionTypeToApi] ?? q.question_type;
  const gridIn = apiType === "student_produced_response";

  if (!hasUsableStem(q.question_text, q.question_image_url)) problems.add("stem");
  if (hasPictureNote(q.question_text)) problems.add("missing_picture");

  // The drill response sends `options` as a list of objects whatever the type; anything else
  // there is a 500 for the whole drill (listOfDicts), so it is held back even on a grid-in.
  const rawOptions = q.options;
  const optionsShapeOk =
    rawOptions == null || (Array.isArray(rawOptions) && rawOptions.every((o) => isObject(o)));
  const options = optionsShapeOk && Array.isArray(rawOptions) ? (rawOptions as Record<string, unknown>[]) : [];
  if (!optionsShapeOk) problems.add("options");

  if (!gridIn && optionsShapeOk) {
    let usable = false;
    try {
      usable = hasUsableOptions(rawOptions, apiType);
    } catch {
      usable = false; // a choice whose text is a number: quality.ts raises, which is a "no" here
    }
    const ids = options.map((o) => (typeof o.id === "string" ? o.id.trim() : ""));
    const everyChoiceShows = options.every((o) => !isBlankHtml(o.text) || (typeof o.image_url === "string" && o.image_url.trim() !== ""));
    if (!usable || !everyChoiceShows || ids.some((id) => !id) || new Set(ids).size !== ids.length) {
      problems.add("options");
    }
  }
  if (options.some((o) => hasPictureNote(o.text))) problems.add("missing_picture");

  // Drill scoring is `correct_answer.includes(answer)` and the review is listOfStrings(...), so
  // the key has to be a list of strings, one of them not blank — and for multiple choice, one of
  // them an option id exactly as the pupil's click sends it.
  const key = q.correct_answer;
  const keyOk = Array.isArray(key) && key.length > 0 && key.every((k) => typeof k === "string") && key.some((k) => (k as string).trim() !== "");
  if (!keyOk) problems.add("answer_key");
  else if (!gridIn && options.length > 0) {
    const ids = new Set(options.map((o) => o.id));
    if (!(key as string[]).some((k) => ids.has(k))) problems.add("answer_key");
  }

  const explained =
    !isBlankHtml(q.explanation) ||
    (typeof q.explanation_image_url === "string" && q.explanation_image_url.trim() !== "") ||
    (typeof q.explanation_video_url === "string" && q.explanation_video_url.trim() !== "");
  if (!explained) problems.add("explanation");

  return SERVING_PROBLEMS.filter((p) => problems.has(p));
}

export const isServable = (q: ServingFields): boolean => servingProblems(q).length === 0;

/**
 * servingProblems as one SQL condition, for queries over the whole bank: the drill pool and the
 * Question Bank's counts, so a tile never offers a question the drill would then skip. It is
 * the same rules clause for clause; test/questionServing.test.ts runs both over the same rows
 * and fails if they disagree. The drill still runs the JavaScript check on what comes back.
 *
 * Postgres does not promise to evaluate AND left to right, so every jsonb_array_elements and
 * jsonb_array_length sits inside a CASE that has already established the value is an array:
 * on anything else they raise. `x ~ '\S'` is "has a character that is not whitespace", the
 * SQL for JavaScript's `x.trim() !== ""`. `t` is how the query names the questions table.
 */
function servableClause(t: string): string {
  const note = PICTURE_NOTE.source; // a JS pattern that is also a valid Postgres ARE
  const visible = (x: string) =>
    String.raw`(position('<img' in lower(${x})) > 0 OR regexp_replace(regexp_replace(${x}, '<[^>]+>', '', 'g'), '&nbsp;|&#160;', ' ', 'gi') ~ '\S')`;
  return String.raw`(
    (regexp_replace(${t}.question_text, '<[^>]+>', '', 'g') ~ '\S'
      OR coalesce(${t}.question_image_url, '') <> ''
      OR position('<img' in lower(${t}.question_text)) > 0)
    AND ${t}.question_text !~* '${note}'
    AND CASE
      WHEN ${t}.options IS NULL OR jsonb_typeof(${t}.options) = 'null' THEN TRUE
      WHEN jsonb_typeof(${t}.options) = 'array' THEN NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(${t}.options) o
        WHERE jsonb_typeof(o) <> 'object'
           OR (jsonb_typeof(o->'text') = 'string' AND (o->>'text') ~* '${note}'))
      ELSE FALSE END
    AND CASE
      WHEN jsonb_typeof(${t}.correct_answer) = 'array' THEN
        jsonb_array_length(${t}.correct_answer) > 0
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(${t}.correct_answer) k WHERE jsonb_typeof(k) <> 'string')
        AND EXISTS (SELECT 1 FROM jsonb_array_elements_text(${t}.correct_answer) k WHERE k ~ '\S')
      ELSE FALSE END
    AND (${t}.question_type::text = 'STUDENT_PRODUCED_RESPONSE' OR CASE
      WHEN jsonb_typeof(${t}.options) = 'array' THEN
        jsonb_array_length(${t}.options) >= 2
        AND NOT EXISTS (
          SELECT 1 FROM jsonb_array_elements(${t}.options) o
          WHERE NOT coalesce(
            jsonb_typeof(o) = 'object'
            AND jsonb_typeof(o->'id') = 'string' AND (o->>'id') ~ '\S'
            AND coalesce(jsonb_typeof(o->'text'), 'null') IN ('string', 'null')
            AND ((jsonb_typeof(o->'text') = 'string' AND ${visible("(o->>'text')")})
              OR (jsonb_typeof(o->'image_url') = 'string' AND (o->>'image_url') ~ '\S')),
            FALSE))
        AND (SELECT count(DISTINCT btrim(o->>'id')) FROM jsonb_array_elements(${t}.options) o)
            = jsonb_array_length(${t}.options)
        AND EXISTS (
          SELECT 1 FROM jsonb_array_elements(${t}.options) o
          WHERE ${t}.correct_answer @> jsonb_build_array(o->>'id'))
      ELSE FALSE END)
    AND (coalesce(${t}.explanation_image_url, '') ~ '\S'
      OR coalesce(${t}.explanation_video_url, '') ~ '\S'
      OR ${visible(`coalesce(${t}.explanation, '')`)})
  )`;
}

/** The condition for a Drizzle query over `questions`. */
export function servableSql(): SQL {
  return sql.raw(servableClause(`"questions"`));
}

/** `AND <condition>` as a postgres.js fragment, for the raw SQL that aliases questions `q`. */
export function andServableQ() {
  return rawSql.unsafe(`AND ${servableClause("q")}`);
}

/** The condition over a raw table name or alias, for tests that compare it with servingProblems. */
export const servableClauseFor = servableClause;

/**
 * A text column with every `data:` URL cut to `data:x`. Uploads are base64 strings in these
 * columns (CLAUDE.md), so a scan of the whole bank would otherwise read every picture in it;
 * the check only needs to know a picture is there. The pattern stops at the end of an HTML
 * attribute, a CSS url(), or a JSON string's escaped quote, so the JSON cast below stays valid.
 */
const DATA_URL = String.raw`data:[^"'\s)>\\]*`;
const thin = (column: SQL | PgColumn) =>
  sql`regexp_replace(${column}, ${DATA_URL}, 'data:x', 'g')`;

const BATCH = 500;

/**
 * Every question in the bank run through servingProblems, newest first, a batch at a time.
 * `limit` caps the list, never the counts.
 */
export async function heldBackReport(limit = 500): Promise<QuestionHeldBackResponse> {
  const by_problem = Object.fromEntries(SERVING_PROBLEMS.map((p) => [p, 0])) as Record<ServingProblem, number>;
  const items: QuestionHeldBackItem[] = [];
  let checked = 0;
  let held_back = 0;
  let before: number | null = null;

  for (;;) {
    const rows = await db
      .select({
        id: questions.id,
        question_text: sql<string>`${thin(questions.question_text)}`,
        question_image_url: sql<string | null>`${thin(questions.question_image_url)}`,
        question_type: questions.question_type,
        options: sql<unknown>`CASE WHEN ${questions.options} IS NULL THEN NULL
          ELSE (${thin(sql`${questions.options}::text`)})::jsonb END`,
        correct_answer: questions.correct_answer,
        explanation: sql<string | null>`${thin(questions.explanation)}`,
        explanation_image_url: sql<string | null>`${thin(questions.explanation_image_url)}`,
        explanation_video_url: questions.explanation_video_url,
        section: test_modules.section,
        domain: questions.domain,
        test_id: tests.id,
        test_title: tests.title,
      })
      .from(questions)
      .leftJoin(test_modules, eq(test_modules.id, questions.module_id))
      .leftJoin(tests, eq(tests.id, test_modules.test_id))
      .where(before === null ? undefined : lt(questions.id, before))
      .orderBy(desc(questions.id))
      .limit(BATCH);
    if (rows.length === 0) break;
    before = rows[rows.length - 1]!.id;
    checked += rows.length;

    for (const row of rows) {
      const problems = servingProblems(row);
      if (problems.length === 0) continue;
      held_back += 1;
      for (const p of problems) by_problem[p] += 1;
      if (items.length < limit) {
        const text = plainText(row.question_text);
        items.push({
          id: row.id,
          problems,
          text: text.length > 140 ? `${text.slice(0, 140)}…` : text,
          section: row.section ? (dbSectionToApi[row.section as keyof typeof dbSectionToApi] ?? row.section) : "",
          domain: row.domain ? (dbDomainToApi[row.domain as keyof typeof dbDomainToApi] ?? null) : null,
          question_type: dbQuestionTypeToApi[row.question_type as keyof typeof dbQuestionTypeToApi] ?? row.question_type,
          test_id: row.test_id,
          test_title: row.test_title,
        });
      }
    }
    if (rows.length < BATCH) break;
  }

  return { checked, held_back, by_problem, items };
}
