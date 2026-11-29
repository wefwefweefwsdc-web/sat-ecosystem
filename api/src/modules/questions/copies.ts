import { recordContentActivity, contentVersion } from "../checker/activity";
import type { DbUser } from "../../middleware/auth";
/**
 * A question's copies, and one edit applied to all of them.
 *
 * A question used in many places is usually ONE row: mocks, homework pools, book units, courses
 * and review screens all read it live, so editing the row already changes it everywhere it is
 * referenced. What does not follow the edit is a COPY - a separate row holding the same question,
 * made by one of the seven paths that duplicate questions (the create-test loop, /questions/bulk,
 * the JSON and official imports, the course import and both OCR imports; the course and OCR PDF
 * imports also shuffle and relabel the options). Nothing records which row was copied from which,
 * so copies can only be recognised by their content.
 *
 * A missed copy costs the admin one more edit; a false match silently rewrites a different
 * question. So every rule here leans towards missing: the fingerprint is the stem, the passage,
 * the multiset of options, the type family and the stem image, and a short stem with no passage is
 * not fingerprinted at all - thousands of Reading & Writing questions share "Which choice completes
 * the text…". Nor is a question with a figure inside its text or passage: the key drops tags, so two
 * questions that differ only in an embedded image would read as one. The answer and the explanation are left out on purpose: a copy still carrying the
 * old wrong key is exactly what has to be found. And the edit is re-checked under row locks, so a
 * copy that changed after the admin looked is skipped, not overwritten.
 */
import { and, asc, count, eq, inArray, ne, sql, type SQL } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import type {
  QuestionApplyEdit,
  QuestionApplyEditResult,
  QuestionCopies,
  QuestionPlace,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { dbModuleToApi, dbQuestionTypeToApi, dbSectionToApi } from "../../lib/enums";
import { ApiError, badRequest, conflict, notFound } from "../../lib/errors";
import { pgErrorOf } from "../../lib/pgError";
import { changedOnly, definedOnly } from "../../lib/serialize";
import type { Executor } from "../attempts/service";
import { wordCount } from "../passages/serialize";
import { toQuestionResponse, type PassageRow, type QuestionRow } from "../tests/service";
import { prepareQuestionPatch } from "./edit";
import { plainText, TAG_PATTERN } from "./text";

const { book_unit_pool, homework_pool, passages, questions, test_attempts, test_modules, tests } =
  schema;

const nowIso = () => new Date().toISOString();

/** More matches than this is not a set of copies, it is a stem the fingerprint cannot tell apart. */
const MATCH_LIMIT = 2000;

/**
 * Every character JavaScript's `\s` matches, plus the zero-width space, written as the characters
 * themselves rather than escapes so the one string builds the same class in a JS RegExp and in a
 * Postgres regular expression.
 */
export const WS_CHARS =
  " \t\n\v\f\r   -​    　﻿";
const WS_PATTERN = `[${WS_CHARS}]+`;
const WS_RE = new RegExp(WS_PATTERN, "g");
const TAG_RE = new RegExp(TAG_PATTERN, "gi");

/**
 * The entities the rich-text editor writes, in the order both sides apply them. Non-breaking
 * spaces go before whitespace is removed; `&amp;` goes last so `&amp;lt;` stays the text `&lt;`.
 */
export const STEPS: readonly (readonly [string, string])[] = [
  ["&nbsp;", ""],
  ["&#160;", ""],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&#x27;", "'"],
  ["&amp;", "&"],
];

/**
 * A text's identity for matching: tags dropped, entities decoded, every whitespace character
 * removed, lower-cased. Punctuation and symbols are kept - `≤` and `≥` must stay different.
 */
export function stemKey(s: unknown): string {
  if (typeof s !== "string") return "";
  let out = s.replace(TAG_RE, "");
  for (const [from, to] of STEPS) out = out.replaceAll(from, to);
  return out.replace(WS_RE, "").toLowerCase();
}

/**
 * The same key computed by Postgres. Stems and passages are always compared SQL to SQL - both
 * sides through this - because Postgres' `lower` follows the database's locale, not JavaScript's.
 */
export function stemKeySql(expr: SQL | PgColumn): SQL {
  let out = sql`regexp_replace(coalesce(${expr}, ''), ${TAG_PATTERN}::text, '', 'gi')`;
  for (const [from, to] of STEPS) out = sql`replace(${out}, ${from}::text, ${to}::text)`;
  return sql`lower(regexp_replace(${out}, ${WS_PATTERN}::text, '', 'g'))`;
}

const MC_TYPES = ["MULTIPLE_CHOICE", "MULTIPLE_CHOICE_MATH"] as const;
const SPR_TYPES = ["STUDENT_PRODUCED_RESPONSE"] as const;
type DbQuestionType = QuestionRow["question_type"];

const isChoiceType = (t: DbQuestionType) => (MC_TYPES as readonly string[]).includes(t);
const isChoiceApiType = (t: unknown) => t === "multiple_choice" || t === "multiple_choice_math";

interface Option {
  id: string;
  text: unknown;
  image_url: unknown;
}

/** Stored options as a list; anything that is not an array has none. */
function optionList(options: unknown): Option[] {
  if (!Array.isArray(options)) return [];
  return options.map((o) => {
    const r = (o && typeof o === "object" ? o : {}) as Record<string, unknown>;
    return { id: typeof r.id === "string" ? r.id : String(r.id ?? ""), text: r.text, image_url: r.image_url };
  });
}

/** One option's identity: its text key and its image. The id is not part of it - imports relabel. */
function optionKey(o: Option): string {
  return stemKey(o.text) + "\u0000" + (typeof o.image_url === "string" ? o.image_url : "");
}

const sortedKeys = (opts: Option[]) => opts.map(optionKey).sort();
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

export interface Fingerprint {
  stem: string;
  passageKey: string;
  options: string[];
  family: readonly DbQuestionType[];
  /** A word the stem certainly contains, so Postgres can discard most rows before normalising. */
  probe: string | null;
}

export const NO_STEM =
  "This question has no text to recognise it by (it is image only), so its copies can't be " +
  "found safely. This edit applies to this question only.";
export const IMAGE_IN_TEXT =
  "This question has a figure inside its text or passage, which its copies can't be matched by " +
  "safely. This edit applies to this question only.";
export const SHORT_STEM =
  "This question's text is too short to tell its copies from other questions. This edit applies " +
  "to this question only.";

const HAS_IMG = /<img/i;

export function fingerprintOf(
  row: QuestionRow,
  passage: PassageRow | null,
): Fingerprint | { reason: string } {
  const stem = stemKey(row.question_text);
  if (!stem) return { reason: NO_STEM };
  // The key drops tags, figures included: an embedded image cannot tell two questions apart.
  if (HAS_IMG.test(row.question_text ?? "") || HAS_IMG.test(passage?.content ?? "")) {
    return { reason: IMAGE_IN_TEXT };
  }
  const passageKey = stemKey(passage?.content ?? "");
  if (!passageKey && stem.length < 20) return { reason: SHORT_STEM };
  const words = plainText(row.question_text).match(/[A-Za-z0-9]{4,}/g) ?? [];
  const probe = words.reduce<string | null>((best, w) => (!best || w.length > best.length ? w : best), null);
  return {
    stem,
    passageKey,
    options: sortedKeys(optionList(row.options)),
    family: isChoiceType(row.question_type) ? MC_TYPES : SPR_TYPES,
    probe,
  };
}

/**
 * The rows that carry the same question as `primary`, oldest first. `restrict` limits the search
 * to those ids (an empty list finds nothing); null searches the whole bank.
 */
export async function matchCopies(
  ex: Executor,
  primary: QuestionRow,
  passage: PassageRow | null,
  fp: Fingerprint,
  restrict: number[] | null,
): Promise<QuestionRow[]> {
  if (restrict && restrict.length === 0) return [];
  const where: SQL[] = [
    ne(questions.id, primary.id),
    inArray(questions.question_type, [...fp.family]),
    sql`${questions.question_image_url} IS NOT DISTINCT FROM ${primary.question_image_url}::text`,
    sql`${stemKeySql(questions.question_text)} = ${stemKeySql(sql`${primary.question_text}::text`)}`,
    sql`${stemKeySql(passages.content)} = ${stemKeySql(sql`${passage?.content ?? ""}::text`)}`,
    // A candidate with a figure in its text or passage is no safer to match than such a primary.
    sql`${questions.question_text} !~* '<img'`,
    sql`coalesce(${passages.content}, '') !~* '<img'`,
  ];
  if (fp.probe) where.push(sql`${questions.question_text} ILIKE ${"%" + fp.probe + "%"}`);
  if (restrict) where.push(inArray(questions.id, restrict));

  const rows = await ex
    .select()
    .from(questions)
    .leftJoin(passages, eq(passages.id, questions.passage_id))
    .where(and(...where))
    .orderBy(asc(questions.id))
    .limit(MATCH_LIMIT);
  return rows
    .map((r) => r.questions)
    .filter((q) => sameList(sortedKeys(optionList(q.options)), fp.options));
}

/** What the admin reads to recognise a key: each correct option's text, or the grid-in answers. */
function answerText(row: QuestionRow): string {
  const answers = Array.isArray(row.correct_answer) ? row.correct_answer.map(String) : [];
  if (!isChoiceType(row.question_type)) return answers.join(", ");
  const opts = optionList(row.options);
  return answers
    .map((id) => {
      const o = opts.find((x) => x.id === id);
      if (!o) return id;
      return plainText(o.text) || (typeof o.image_url === "string" && o.image_url ? "[image]" : id);
    })
    .join(", ");
}

/** An answer key by content rather than by letter, so a shuffled copy with the same key compares equal. */
function answerSignature(row: QuestionRow): string {
  const answers = Array.isArray(row.correct_answer) ? row.correct_answer.map(String) : [];
  if (!isChoiceType(row.question_type)) return JSON.stringify(answers.map((a) => a.trim()).sort());
  const opts = optionList(row.options);
  return JSON.stringify(
    answers
      .map((id) => {
        const o = opts.find((x) => x.id === id);
        return o ? optionKey(o) : "?" + id;
      })
      .sort(),
  );
}

/** Where each row lives and what depends on it, in the order the rows were given. */
async function placesFor(ex: Executor, primary: QuestionRow, rows: QuestionRow[]): Promise<QuestionPlace[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const moduleIds = [...new Set(rows.map((r) => r.module_id))];

  const mods = await ex
    .select({
      id: test_modules.id,
      section: test_modules.section,
      module: test_modules.module,
      test_id: tests.id,
      title: tests.title,
    })
    .from(test_modules)
    .innerJoin(tests, eq(tests.id, test_modules.test_id))
    .where(inArray(test_modules.id, moduleIds));
  const modById = new Map(mods.map((m) => [m.id, m]));

  const homework = await ex
    .select({ id: homework_pool.question_id, n: count() })
    .from(homework_pool)
    .where(inArray(homework_pool.question_id, ids))
    .groupBy(homework_pool.question_id);
  const books = await ex
    .select({ id: book_unit_pool.question_id, n: count() })
    .from(book_unit_pool)
    .where(inArray(book_unit_pool.question_id, ids))
    .groupBy(book_unit_pool.question_id);
  const testIds = [...new Set(mods.map((m) => m.test_id))];
  const running = testIds.length
    ? await ex
        .select({ id: test_attempts.test_id, n: count() })
        .from(test_attempts)
        .where(and(inArray(test_attempts.test_id, testIds), eq(test_attempts.status, "IN_PROGRESS")))
        .groupBy(test_attempts.test_id)
    : [];
  const homeworkBy = new Map(homework.map((h) => [h.id, h.n]));
  const booksBy = new Map(books.map((b) => [b.id, b.n]));
  const runningBy = new Map(running.map((r) => [r.id, r.n]));
  const primaryAnswer = answerSignature(primary);

  return rows.map((r) => {
    const m = modById.get(r.module_id);
    return {
      id: r.id,
      question_number: r.question_number,
      test_id: m?.test_id ?? null,
      test_title: m?.title ?? null,
      module_id: r.module_id,
      section: m ? dbSectionToApi[m.section] : null,
      module: m ? dbModuleToApi[m.module] : null,
      is_official: r.is_official,
      correct_answer_text: answerText(r),
      same_answer: answerSignature(r) === primaryAnswer,
      usage: {
        homework_pools: homeworkBy.get(r.id) ?? 0,
        book_units: booksBy.get(r.id) ?? 0,
        answered: r.times_answered,
        in_progress: m ? (runningBy.get(m.test_id) ?? 0) : 0,
      },
    };
  });
}

async function passageOf(ex: Executor, id: number | null): Promise<PassageRow | null> {
  if (id == null) return null;
  const [row] = await ex.select().from(passages).where(eq(passages.id, id));
  return row ?? null;
}

/** GET /questions/:id/copies - the question itself and every row that carries the same question. */
export async function findCopies(id: number): Promise<QuestionCopies> {
  const [primary] = await db.select().from(questions).where(eq(questions.id, id));
  if (!primary) throw notFound("Question not found");
  const passage = await passageOf(db, primary.passage_id);
  const fp = fingerprintOf(primary, passage);
  const copies = "reason" in fp ? [] : await matchCopies(db, primary, passage, fp, null);
  const [place, ...rest] = await placesFor(db, primary, [primary, ...copies]);
  return {
    fingerprintable: !("reason" in fp),
    reason: "reason" in fp ? fp.reason : null,
    primary: place!,
    copies: rest,
  };
}

export const COPY_DELETED = "This copy has been deleted.";
export const COPY_CHANGED = "This copy was changed after you opened the question, so it was left alone.";
export const COPY_UNMAPPABLE =
  "This copy's options can't be matched one to one with this question's, so it was left alone.";
export const COPY_REORDERED =
  "Options were added or removed, and this copy's options are in a different order, so it was " +
  "left alone. Edit it separately.";

/** The fields a copy takes exactly as sent. The answer and the options are translated instead. */
const VERBATIM = [
  "question_text",
  "question_image_url",
  "question_image_alt",
  "question_type",
  "explanation",
  "explanation_image_url",
  "explanation_video_url",
  "explanation_video_start_seconds",
  "difficulty",
  "domain",
  "skill_tags",
  "answer_constraints",
] as const;

type PassageInput = NonNullable<QuestionApplyEdit["passage"]>;

const has = (obj: object, key: string) => Object.prototype.hasOwnProperty.call(obj, key);

const isBlankHtml = (content: string) => {
  const t = content.trim();
  return t === "" || t === "<p><br></p>" || t === "<p></p>";
};

/** Rewrites a passage row in place with whatever the edit changed; nothing changed, nothing written. */
async function rewritePassage(tx: Executor, row: PassageRow, input: PassageInput, now: string) {
  const patch = changedOnly(
    definedOnly({ title: input.title, content: input.content, source: input.source, author: input.author }),
    row as unknown as Record<string, unknown>,
  );
  if (Object.keys(patch).length === 0) return;
  if (has(patch, "content")) patch.word_count = wordCount(input.content);
  await tx
    .update(passages)
    .set({ ...patch, updated_at: now })
    .where(eq(passages.id, row.id));
}

async function insertPassage(tx: Executor, input: PassageInput, now: string): Promise<PassageRow> {
  const [row] = await tx
    .insert(passages)
    .values({
      title: input.title ?? null,
      content: input.content,
      source: input.source ?? null,
      author: input.author ?? null,
      word_count: wordCount(input.content),
      created_at: now,
      updated_at: now,
    })
    .returning();
  return row!;
}

/**
 * How the primary's options (before the edit) line up with a copy's: primary id → copy id. The
 * identity when both carry the same ids, texts and images in the same order, compared exactly - the
 * key is lower-cased, so "Paris" and "paris" swapped between A and B would otherwise pass for the
 * same list. Otherwise by content, which needs every option's key to be unique on both sides.
 * Null when neither works.
 */
function optionMap(primary: Option[], copy: Option[]): { map: Map<string, string>; identity: boolean } | null {
  if (primary.length !== copy.length) return null;
  const same = (a: Option, b: Option) =>
    a.id === b.id && (a.text ?? null) === (b.text ?? null) && (a.image_url ?? null) === (b.image_url ?? null);
  if (primary.every((o, i) => same(o, copy[i]!))) {
    return { map: new Map(primary.map((o) => [o.id, o.id])), identity: true };
  }
  const unique = (xs: string[]) => new Set(xs).size === xs.length;
  const pk = primary.map(optionKey);
  const ck = copy.map(optionKey);
  if (![pk, ck, primary.map((o) => o.id), copy.map((o) => o.id)].every(unique)) return null;
  const byKey = new Map(ck.map((k, i) => [k, copy[i]!.id]));
  const map = new Map<string, string>();
  for (let i = 0; i < primary.length; i++) {
    const id = byKey.get(pk[i]!);
    if (id === undefined) return null;
    map.set(primary[i]!.id, id);
  }
  return { map, identity: false };
}

interface Skip {
  id: number;
  reason: string;
}

/**
 * POST /questions/:id/apply-edit - edits the question, then carries the edit to each copy the
 * admin kept ticked, all in one transaction: any copy the edit would leave invalid rolls back the
 * whole thing, and the admin sees which copy and why.
 */
export async function applyEdit(id: number, body: QuestionApplyEdit, actor?: DbUser): Promise<QuestionApplyEditResult> {
  const copyIds = [...new Set(body.copy_ids)].filter((c) => c !== id);
  const now = nowIso();

  const outcome = await db.transaction(
    async (tx) => {
      // Lock first, in id order (the order every writer here takes them), then look: whatever
      // is matched below cannot change underneath the edit.
      const locked = await tx
        .select()
        .from(questions)
        .where(inArray(questions.id, [id, ...copyIds]))
        .orderBy(asc(questions.id))
        .for("update");
      const primary = locked.find((r) => r.id === id);
      if (!primary) throw notFound("Question not found");

      const passageIds = [...new Set(locked.map((r) => r.passage_id).filter((p): p is number => p != null))];
      const lockedPassages = passageIds.length
        ? await tx
            .select()
            .from(passages)
            .where(inArray(passages.id, passageIds))
            .orderBy(asc(passages.id))
            .for("update")
        : [];
      const passageById = new Map(lockedPassages.map((p) => [p.id, p]));
      const oldPassage = primary.passage_id != null ? (passageById.get(primary.passage_id) ?? null) : null;
      if (actor?.role === "CHECKER" && !body.expected_version) throw badRequest("Reload the question before saving a correction.");
      if (body.expected_version && body.expected_version !== contentVersion({ row: primary, passage: oldPassage })) {
        throw conflict("This question or its passage changed. Reload it before saving.");
      }

      // Matched against the question as it was, before this edit touches it.
      const skipped: Skip[] = [];
      const fp = fingerprintOf(primary, oldPassage);
      let matched: QuestionRow[] = [];
      if ("reason" in fp) {
        for (const c of copyIds) skipped.push({ id: c, reason: fp.reason });
      } else {
        matched = await matchCopies(tx, primary, oldPassage, fp, copyIds);
        const matchedIds = new Set(matched.map((m) => m.id));
        const lockedIds = new Set(locked.map((r) => r.id));
        for (const c of copyIds) {
          if (!matchedIds.has(c)) skipped.push({ id: c, reason: lockedIds.has(c) ? COPY_CHANGED : COPY_DELETED });
        }
      }

      // The question itself. A passage sent with the edit rewrites the passage it already has, in
      // place; only a question without one gets a new passage row.
      const auditChanges: Array<{ id: number; fields: string[] }> = [];
      const changes = definedOnly(body.changes as Record<string, unknown>);
      const passageInput = body.passage ?? null;
      if (passageInput) {
        delete changes.passage_id;
        if (isBlankHtml(passageInput.content)) throw badRequest("Passage content cannot be empty");
        if (oldPassage) {
          const fields = Object.keys(changedOnly(definedOnly({ title: passageInput.title, content: passageInput.content, source: passageInput.source, author: passageInput.author }), oldPassage as unknown as Record<string, unknown>));
          if (fields.length && actor) await recordContentActivity(tx, actor, "passage", oldPassage.id, "corrected", fields);
          await rewritePassage(tx, oldPassage, passageInput, now);
        }
        else changes.passage_id = (await insertPassage(tx, passageInput, now)).id;
      }

      const assigned = prepareQuestionPatch(primary, changes);
      const changed = changedOnly(assigned, primary as unknown as Record<string, unknown>);
      let fresh = primary;
      if (Object.keys(changed).length > 0) {
        auditChanges.push({ id: primary.id, fields: Object.keys(changed) });
        try {
          [fresh] = (await tx
            .update(questions)
            .set({ ...changed, updated_at: now })
            .where(eq(questions.id, primary.id))
            .returning()) as [QuestionRow];
        } catch (e) {
          const pg = pgErrorOf(e);
          if (pg?.code === "23505" && pg.constraint === "uq_module_question_number") {
            throw conflict(`Question ${String(changed.question_number)} already exists in this module`);
          }
          throw e;
        }
      }

      // Each copy, translated: its own option ids and order are kept (a shuffled course copy and an
      // exam already in progress both depend on them), and the answer follows the option text.
      const oldOptions = optionList(primary.options);
      const sentOptions = has(changes, "options");
      const sentAnswer = has(changes, "correct_answer");
      const newOptions = changes.options;
      const sameIds =
        Array.isArray(newOptions) &&
        sameList(
          optionList(newOptions).map((o) => o.id).sort(),
          oldOptions.map((o) => o.id).sort(),
        );
      const donePassages = new Set<number>();
      if (primary.passage_id != null) donePassages.add(primary.passage_id);
      const applied: QuestionRow[] = [];

      for (const copy of matched) {
        const copyOptions = optionList(copy.options);
        const om = optionMap(oldOptions, copyOptions);
        if (!om && (sentOptions || sentAnswer)) {
          skipped.push({ id: copy.id, reason: COPY_UNMAPPABLE });
          continue;
        }

        const patch: Record<string, unknown> = {};
        for (const key of VERBATIM) if (has(changes, key)) patch[key] = changes[key];

        let wholesale = false;
        if (sentOptions) {
          if (sameIds && om) {
            const primaryIdOf = new Map([...om.map].map(([p, c]) => [c, p]));
            const sentById = new Map((newOptions as { id: string }[]).map((o) => [o.id, o]));
            patch.options = copyOptions.map((c) => ({ ...sentById.get(primaryIdOf.get(c.id)!)!, id: c.id }));
          } else if (om?.identity) {
            patch.options = newOptions;
            wholesale = true;
          } else {
            skipped.push({ id: copy.id, reason: COPY_REORDERED });
            continue;
          }
        }

        if (wholesale) {
          patch.correct_answer = fresh.correct_answer;
        } else if (sentAnswer) {
          const answer = changes.correct_answer;
          const apiType = (patch.question_type as string | undefined) ?? dbQuestionTypeToApi[copy.question_type];
          patch.correct_answer =
            isChoiceApiType(apiType) && Array.isArray(answer) && om
              ? answer.map((a) => om.map.get(String(a)) ?? a)
              : answer;
        }

        if (passageInput) {
          if (copy.passage_id == null) {
            patch.passage_id = (await insertPassage(tx, passageInput, now)).id;
          } else if (!donePassages.has(copy.passage_id)) {
            donePassages.add(copy.passage_id);
            const own = passageById.get(copy.passage_id);
            if (own) {
              const fields = Object.keys(changedOnly(definedOnly({ title: passageInput.title, content: passageInput.content, source: passageInput.source, author: passageInput.author }), own as unknown as Record<string, unknown>));
              if (fields.length && actor) await recordContentActivity(tx, actor, "passage", own.id, "corrected", fields);
              await rewritePassage(tx, own, passageInput, now);
            }
          }
        }

        let prepared: Record<string, unknown>;
        try {
          prepared = prepareQuestionPatch(copy, patch);
        } catch (e) {
          if (e instanceof ApiError && e.status === 400) throw badRequest(`Copy #${copy.id}: ${String(e.detail)}`);
          throw e;
        }
        const diff = changedOnly(prepared, copy as unknown as Record<string, unknown>);
        let row = copy;
        if (Object.keys(diff).length > 0) {
          auditChanges.push({ id: copy.id, fields: Object.keys(diff) });
          [row] = (await tx
            .update(questions)
            .set({ ...diff, updated_at: now })
            .where(eq(questions.id, copy.id))
            .returning()) as [QuestionRow];
        }
        applied.push(row);
      }

      if (actor) for (const change of auditChanges) {
        await recordContentActivity(tx, actor, "question", change.id, "corrected", change.fields);
      }
      return { fresh, freshPassage: await passageOf(tx, fresh.passage_id), applied, skipped };
    },
    { isolationLevel: "read committed" },
  );

  const skipped = [...outcome.skipped].sort((a, b) => a.id - b.id);
  const titles = skipped.length
    ? await db
        .select({ id: questions.id, title: tests.title })
        .from(questions)
        .innerJoin(test_modules, eq(test_modules.id, questions.module_id))
        .innerJoin(tests, eq(tests.id, test_modules.test_id))
        .where(inArray(questions.id, skipped.map((s) => s.id)))
    : [];
  const titleOf = new Map(titles.map((t) => [t.id, t.title]));

  return {
    question: toQuestionResponse(outcome.fresh, outcome.freshPassage),
    applied: await placesFor(db, outcome.fresh, outcome.applied),
    skipped: skipped.map((s) => ({ id: s.id, test_title: titleOf.get(s.id) ?? null, reason: s.reason })),
  };
}
