/**
 * Port of backend/app/api/v1/endpoints/drills.py — practice mode.
 *
 * A drill is the exam engine with everything stateful removed: no attempt row, no modules,
 * no adaptive routing. The student asks for N random questions matching some filters, gets
 * them, and posts the answers back. Because there is no attempt binding the two halves
 * together, /drills/create signs the question ids it handed out and /drills/submit reveals
 * the answer key only to a submission carrying that signature — otherwise anyone could POST
 * a list of ids and read the answers straight out of the bank.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, eq, inArray, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { DrillConfig, DrillPassageView, DrillQuestionView, DrillSession } from "@sat/contracts";
import { settings } from "../../config";
import { db, schema } from "../../db/client";
import {
  apiDomainToDb,
  apiQuestionDifficultyToDb,
  apiSectionToDb,
  dbDomainToApi,
  dbQuestionDifficultyToApi,
  dbQuestionTypeToApi,
} from "../../lib/enums";
import { badRequest, notFound } from "../../lib/errors";
import { iso } from "../../lib/serialize";
import { passagesByIds, type Executor } from "../attempts/service";
import { isServable, servableSql } from "../questions/serving";

const { passages, questions, student_analytics, test_modules } = schema;

export type Question = typeof questions.$inferSelect;
export type Passage = typeof passages.$inferSelect;

/** How long a signed drill session stays good for — `_SESSION_TTL_MINUTES` in the Python. */
const SESSION_TTL_MINUTES = 120;

// === Session tokens ===

/**
 * `HMAC-SHA256(jwt_secret, "<user id>:<sorted question ids>:<expiry>")`, hex.
 *
 * Sorting the ids is what makes the token order-independent: the client may submit its
 * answers in any order and still be recognised. The expiry is inside the signed payload as
 * well as in front of the signature, so it cannot be extended by editing the visible half.
 */
export function signSession(userId: number, questionIds: number[], expiresAt: number): string {
  const payload = `${userId}:${[...questionIds].sort((a, b) => a - b).join(",")}:${expiresAt}`;
  return createHmac("sha256", settings.jwt_secret_key).update(payload).digest("hex");
}

/**
 * The Python wraps the whole check in `except Exception: return False`, so every way of being
 * malformed — the wrong number of dots, a non-numeric expiry, a signature that is not ASCII —
 * is a plain "no" the client cannot tell apart from a wrong signature.
 */
export function verifySession(token: string, userId: number, questionIds: number[]): boolean {
  const parts = token.split(".");
  if (parts.length !== 2) return false;
  const [rawExpires, sig] = parts as [string, string];

  // int() tolerates surrounding whitespace and a leading sign and raises on anything else;
  // the raise lands in the bare except. Beyond 2^53 a JavaScript number could no longer
  // round-trip the digits, and a token that far out is not one this server ever issued.
  const trimmed = rawExpires.trim();
  if (!/^[+-]?\d+$/.test(trimmed)) return false;
  const expiresAt = Number(trimmed);
  if (!Number.isSafeInteger(expiresAt)) return false;
  if (Date.now() / 1000 > expiresAt) return false;

  const expected = signSession(userId, questionIds, expiresAt);
  // hmac.compare_digest raises TypeError on a non-ASCII str, which is also a False.
  if (sig.length !== expected.length || /[^\x00-\x7f]/.test(sig)) return false;
  return timingSafeEqual(Buffer.from(sig, "ascii"), Buffer.from(expected, "ascii"));
}

// === Serialization ===

/**
 * `DrillQuestionView.options` is declared `list[dict]`, not the `list[QuestionOption]` the
 * exam engine uses — so the stored objects come back exactly as they are, with no
 * image_url/image_alt defaults filled in, and a row holding something that is not a list of
 * objects fails Pydantic's validation inside the handler. An unhandled exception there is a
 * plain-text 500, which is what a thrown TypeError produces here.
 */
export function listOfDicts(value: unknown): Record<string, unknown>[] | null {
  if (value == null) return null;
  const ok =
    Array.isArray(value) && value.every((v) => v !== null && typeof v === "object" && !Array.isArray(v));
  if (!ok) throw new TypeError("validation error: options is not a list of dicts");
  return value as Record<string, unknown>[];
}

/** Same for `correct_answer: list[str]` — Pydantic v2 will not coerce a number into a string. */
export function listOfStrings(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((v) => typeof v !== "string")) {
    throw new TypeError("validation error: correct_answer is not a list of strings");
  }
  return value as string[];
}

/**
 * `answer in question.correct_answer` — Python's membership operator, not a list lookup.
 *
 * correct_answer is JSON, so a row storing a bare string instead of a list turns this into a
 * *substring* test, and a row storing a number makes it a TypeError. Both are reproduced:
 * scoring runs before the response is built, so an odd row changes the score first and only
 * then, if at all, fails serialization.
 */
export function isDrillCorrect(answer: string, correctAnswer: unknown): boolean {
  if (Array.isArray(correctAnswer)) return correctAnswer.includes(answer);
  if (typeof correctAnswer === "string") return correctAnswer.includes(answer);
  if (correctAnswer !== null && typeof correctAnswer === "object") {
    return Object.hasOwn(correctAnswer as object, answer);
  }
  const kind = correctAnswer === null ? "NoneType" : typeof correctAnswer;
  throw new TypeError(`argument of type '${kind}' is not iterable`);
}

export function toPassageView(p: Passage): DrillPassageView {
  return { id: p.id, content: p.content, title: p.title, source: p.source };
}

export function toDrillQuestionView(q: Question, passage: Passage | null, number: number): DrillQuestionView {
  return {
    id: q.id,
    question_number: number,
    question_text: q.question_text,
    question_type: dbQuestionTypeToApi[q.question_type as keyof typeof dbQuestionTypeToApi],
    question_image_url: q.question_image_url,
    options: listOfDicts(q.options),
    passage: passage ? toPassageView(passage) : null,
    domain: q.domain ? dbDomainToApi[q.domain as keyof typeof dbDomainToApi] : null,
    difficulty: q.difficulty
      ? dbQuestionDifficultyToApi[q.difficulty as keyof typeof dbQuestionDifficultyToApi]
      : null,
  };
}

/** Postgres timestamptz text → epoch milliseconds, through the same parser the responses use. */
export function epochMs(value: string | null | undefined): number | null {
  if (!value) return null;
  const text = iso(value);
  if (!text) return null;
  const ms = Date.parse(text.replace(/\.(\d{3})\d*Z$/, ".$1Z"));
  return Number.isNaN(ms) ? null : ms;
}

/** Midnight UTC today — the boundary both the daily drill and the streak are measured against. */
export function utcMidnightIso(): string {
  return `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
}

// === Question selection ===

/**
 * Only a question with everything a pupil needs goes into a drill: a stem, real choices, an answer
 * key that can mark them right, an explanation for afterwards, and no "[IMAGE: …]" left where a
 * picture should be (questions/serving.ts). The rest are listed for the admin under
 * GET /questions/held-back.
 */
const isRenderable = (q: Question): boolean => isServable(q);

type DomainLabel = (typeof apiDomainToDb)[keyof typeof apiDomainToDb];

/** API domain values → database labels, dropping the ones that name no domain at all. */
function domainLabels(values: string[]): DomainLabel[] {
  return values
    .map((d) => apiDomainToDb[d as keyof typeof apiDomainToDb] as DomainLabel | undefined)
    .filter((label): label is DomainLabel => Boolean(label));
}

/**
 * Translate a DrillConfig into a WHERE clause.
 *
 * Notice which filters are strict and which are forgiving, because they are not consistent
 * and clients depend on both: an unknown `section` or `difficulty` is a 400, an unknown
 * *domain* or `__domain__` sentinel is silently dropped (and if every domain given was
 * unknown the filter disappears entirely rather than matching nothing), and an unknown
 * `source` is ignored. The checks run in the Python's order, so a request that is wrong in
 * two ways reports the same one of them.
 */
function buildFilters(config: DrillConfig): { where: SQL[]; joinModules: boolean } {
  const where: SQL[] = [];
  let joinModules = false;

  if (config.section) {
    const label = apiSectionToDb[config.section as keyof typeof apiSectionToDb] as string | undefined;
    if (!label) throw badRequest(`Invalid section: ${config.section}`);
    joinModules = true;
    where.push(sql`${test_modules.section} = ${label}`);
  }

  if (config.domains && config.domains.length > 0) {
    const labels = domainLabels(config.domains);
    if (labels.length > 0) where.push(inArray(questions.domain, labels));
  }

  if (config.skill_tags && config.skill_tags.length > 0) {
    const realTags = config.skill_tags.filter((t) => !t.startsWith("__domain__"));
    const fallbacks = domainLabels(
      config.skill_tags.filter((t) => t.startsWith("__domain__")).map((t) => t.slice("__domain__".length)),
    );

    const parts: SQL[] = [];
    if (realTags.length > 0) {
      // JSON strings are always double-quoted, so casting the column to text and looking for
      // `"algebra"` cannot match a tag that merely *contains* the word. SQLAlchemy's
      // .contains() does not escape the needle either, so a `%` inside a tag is still a
      // wildcard — left as it is, because a client may already be relying on it.
      const tagConditions = realTags.map(
        (tag) => sql`cast(${questions.skill_tags} as text) like ${`%"${tag}"%`}`,
      );
      parts.push(tagConditions.length > 1 ? or(...tagConditions)! : tagConditions[0]!);
    }
    if (fallbacks.length > 0) parts.push(inArray(questions.domain, fallbacks));
    if (parts.length > 0) where.push(parts.length > 1 ? or(...parts)! : parts[0]!);
  }

  if (config.difficulty) {
    const label = apiQuestionDifficultyToDb[
      config.difficulty as keyof typeof apiQuestionDifficultyToDb
    ] as string | undefined;
    if (!label) throw badRequest(`Invalid difficulty: ${config.difficulty}`);
    where.push(sql`${questions.difficulty} = ${label}`);
  }

  if (config.difficulties && config.difficulties.length > 0) {
    const labels = config.difficulties.map((d) => {
      const label = apiQuestionDifficultyToDb[d as keyof typeof apiQuestionDifficultyToDb] as
        | (typeof apiQuestionDifficultyToDb)[keyof typeof apiQuestionDifficultyToDb]
        | undefined;
      if (!label) throw badRequest(`Invalid difficulty: ${d}`);
      return label;
    });
    where.push(inArray(questions.difficulty, labels));
  }

  if (config.source === "official") where.push(eq(questions.is_official, true));
  else if (config.source === "platform") where.push(eq(questions.is_official, false));

  return { where, joinModules };
}

/** `SELECT … ORDER BY random() LIMIT n`, joining test_modules only when a section was asked for. */
async function randomQuestions(joinModules: boolean, where: SQL[], limit: number): Promise<Question[]> {
  let query = db.select({ question: questions }).from(questions).$dynamic();
  if (joinModules) query = query.innerJoin(test_modules, eq(questions.module_id, test_modules.id));
  const rows = await query
    .where(where.length > 0 ? and(...where) : undefined)
    .orderBy(sql`random()`)
    .limit(limit);
  return rows.map((r) => r.question);
}

/**
 * Pick the questions for a drill and sign them.
 *
 * The pool is the whole question bank, not one test's worth — a drill is deliberately not
 * bound to a published test the way the exam engine is. Blank rows are the complication:
 * they cannot be excluded in SQL, because the gate is a predicate over the options JSON, so
 * the query over-fetches `count * 2 + 10` and the predicate trims. When even that is not
 * enough the pool is widened from the *same* filtered set, never from the raw one — a drill
 * that quietly slipped in questions the filters excluded would be worse than a short drill.
 */
export async function buildDrill(userId: number, config: DrillConfig): Promise<DrillSession> {
  const { where, joinModules } = buildFilters(config);
  // The same check in SQL, so the over-fetch is not spent on rows isRenderable would then drop.
  where.push(servableSql());

  const candidates = await randomQuestions(joinModules, where, config.question_count * 2 + 10);
  const picked = candidates.filter(isRenderable).slice(0, config.question_count);

  if (picked.length < config.question_count) {
    const seen = candidates.map((q) => q.id);
    const widened = seen.length > 0 ? [...where, notInArray(questions.id, seen)] : where;
    const extra = await randomQuestions(joinModules, widened, 1000);
    picked.push(...extra.filter(isRenderable).slice(0, config.question_count - picked.length));
  }

  if (picked.length === 0) {
    throw notFound("No questions found for these filters. Try broadening your selection.");
  }

  const nowTs = Math.floor(Date.now() / 1000);
  const expiresAt = nowTs + SESSION_TTL_MINUTES * 60;
  const ids = picked.map((q) => q.id);
  const passageMap = await passagesByIds([
    ...new Set(picked.map((q) => q.passage_id).filter((id): id is number => id !== null)),
  ]);

  return {
    drill_id: `drill_${userId}_${nowTs}`,
    session_token: `${expiresAt}.${signSession(userId, ids, expiresAt)}`,
    question_count: picked.length,
    questions: picked.map((q, i) =>
      toDrillQuestionView(q, q.passage_id ? (passageMap.get(q.passage_id) ?? null) : null, i + 1),
    ),
    section: config.section,
    domains: config.domains,
    difficulty: config.difficulty,
  };
}

// === Streak ===

/**
 * Bump the daily-drill streak and return what it became.
 *
 * The window is a whole UTC day: yesterday's drill followed by today's continues the streak,
 * a gap of a full day resets it to 1, and a second drill on the same day changes nothing.
 *
 * The number returned here is not necessarily the number that survives the request. submit
 * calls the analytics recalculation afterwards, and for a student who has finished at least
 * one full test that derives `current_streak_days` from study sessions instead and overwrites
 * this one. So the response reports what this function computed while the row ends up holding
 * the other value. That is FastAPI's behaviour, so it is this port's behaviour.
 */
export async function updateDailyStreak(tx: Executor, userId: number): Promise<number> {
  const nowIso = new Date().toISOString();
  const todayMs = Date.parse(utcMidnightIso());
  const yesterdayMs = todayMs - 86_400_000;

  const rows = await tx
    .select()
    .from(student_analytics)
    .where(eq(student_analytics.user_id, userId))
    .limit(1);
  const existing = rows[0];

  if (!existing) {
    // Python builds StudentAnalytics(user_id, …) and lets the mapper's column defaults fill
    // in the NOT NULL counters; Drizzle has no such defaults, so they are spelled out.
    await tx.insert(student_analytics).values({
      user_id: userId,
      total_tests_taken: 0,
      total_questions_answered: 0,
      total_study_time_minutes: 0,
      current_streak_days: 1,
      longest_streak_days: 1,
      last_activity_date: nowIso,
      last_calculated_at: nowIso,
    });
    return 1;
  }

  const last = epochMs(existing.last_activity_date);
  let current = existing.current_streak_days;
  if (last !== null && yesterdayMs <= last && last < todayMs) current += 1;
  else if (last === null || last < yesterdayMs) current = 1;
  // last >= today: already counted today, leave it alone.

  await tx
    .update(student_analytics)
    .set({
      current_streak_days: current,
      longest_streak_days: Math.max(existing.longest_streak_days, current),
      last_activity_date: nowIso,
      updated_at: nowIso,
    })
    .where(eq(student_analytics.id, existing.id));
  return current;
}
