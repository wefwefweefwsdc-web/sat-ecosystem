/**
 * Helpers behind backend/app/api/v1/endpoints/trial.py — the logged-out exam.
 *
 * The thing to understand before touching any of this: the trial does NOT share the exam
 * engine's scoring, however much it looks like it does. trial.py keeps its own copy of the
 * scaling formula and its own answer comparison, and both differ from
 * app/services/scoring_service and app/api/v1/endpoints/attempts.py in ways that are visible
 * on the wire — `trialScaledScore` and `answerMatches` below say exactly how. Everything that
 * genuinely IS shared (Python's banker's rounding, the adaptive-difficulty rule, the
 * question/passage loaders) is imported from lib/scoring and modules/attempts rather than
 * rewritten here.
 *
 * `trial_attempts` is raw `text()` SQL in the Python because the table is not in the
 * SQLAlchemy metadata at all — only backend/migrate.py creates it. Drizzle has the table, so
 * the port uses it like any other. `_update_trial` is not ported: nothing in the repo calls it.
 */
import { and, eq, sql } from "drizzle-orm";
import type { TrialModuleInfo, TrialPassage, TrialQuestionOption } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { dbModuleToApi, dbSectionToApi } from "../../lib/enums";
import { notFound } from "../../lib/errors";
import { pyRound } from "../../lib/scoring";

const { passages, questions, tests, trial_attempts } = schema;

export type TrialRow = typeof trial_attempts.$inferSelect;
export type DbTest = typeof tests.$inferSelect;
export type DbTestModule = typeof schema.test_modules.$inferSelect;
export type DbPassage = typeof passages.$inferSelect;

/**
 * How many mock-course tests a guest may play, in catalog order. The frontend reads it back
 * as `free_count` from /trial/catalog instead of hardcoding it, so the number is contract.
 */
export const GUEST_FREE_MOCK_COUNT = 5;

// === SQLAlchemy shapes ===

/**
 * `scalar_one_or_none()`: one row or none — and a *second* row raises MultipleResultsFound,
 * which nothing catches, so Starlette answers a bare text/plain 500 instead of a JSON
 * envelope. Nothing in the schema enforces a single published hero test or a single Math
 * Module 1 per test, so both call sites can really reach it; throwing a plain Error hands it
 * to lib/errors' onError, which produces exactly that plain-text 500.
 */
export function scalarOneOrNone<T>(rows: T[]): T | null {
  if (rows.length > 1) throw new Error("Multiple rows were found when one or none was required");
  return rows[0] ?? null;
}

/** `_get_trial` — the lookup every token route opens with. `token` carries a unique index. */
export async function getTrial(token: string): Promise<TrialRow> {
  const row = await db.query.trial_attempts.findFirst({
    where: eq(trial_attempts.token, token),
  });
  if (!row) throw notFound("Trial session not found");
  return row;
}

// === Catalog ordering ===

const DIGIT = /\p{Nd}/u;
const DIGIT_RUN = /\p{Nd}+/u;

/**
 * The numeric value of one Unicode decimal digit. Every Nd block is ten consecutive code
 * points starting at its own zero, so walking backwards to the first non-digit gives the
 * value — which is how Python's `int()` reads an Arabic-Indic title that JS `Number()` would
 * turn into NaN.
 */
function digitValue(ch: string): number {
  const cp = ch.codePointAt(0) ?? 0;
  let d = 0;
  while (d < 9 && DIGIT.test(String.fromCodePoint(cp - d - 1))) d += 1;
  return d;
}

/**
 * `_parse_test_number` — the first run of digits anywhere in the title ("MOCK 3" -> 3), or a
 * 9999 sentinel so unnumbered titles sort last. Two Python details are load-bearing:
 * `re.search(r"\d+")` on a str is Unicode-aware where a JS `\d` is ASCII-only, hence `\p{Nd}`;
 * and Python ints are arbitrary precision, so a 25-digit title number is still an exact sort
 * key where a JS number would round it and silently merge two distinct titles. Hence bigint.
 */
export function parseTestNumber(title: string | null): bigint {
  const match = DIGIT_RUN.exec(title ?? "");
  if (!match) return 9999n;
  let digits = "";
  for (const ch of match[0]) digits += String(digitValue(ch));
  return BigInt(digits);
}

/**
 * `_list_mock_course_tests_ordered` — the single source of truth for "which index is each
 * mock test at", shared by GET /trial/catalog and the POST /trial/start free-window guard.
 *
 * The Python query has NO ORDER BY; it sorts in memory by
 * (parsed title number, order_index, created_at) with Python's *stable* sort, so rows tying
 * on all three keep whatever order Postgres happened to return — and that decides which tests
 * a guest may play for free. Ordering the query by the two lower keys plus `id`, then stable-
 * sorting on the title number alone, reproduces the same sequence with the last tie pinned.
 * Without the `id` pin the free/locked window could shuffle between two requests from the
 * same visitor and a test they just started would come back locked.
 *
 * The Python also eagerly hydrates every question of every mock test here purely to `len()`
 * them later; the counts are fetched separately, and only where they are used.
 */
export async function listMockCourseTestsOrdered(): Promise<DbTest[]> {
  const rows = await db
    .select()
    .from(tests)
    .where(and(eq(tests.is_published, true), eq(tests.in_mock_course, true)))
    .orderBy(tests.order_index, tests.created_at, tests.id);
  return rows.sort((a, b) => {
    const left = parseTestNumber(a.title);
    const right = parseTestNumber(b.title);
    return left < right ? -1 : left > right ? 1 : 0;
  });
}

// === Scoring: trial-local, deliberately not the exam engine's ===

/**
 * `_calculate_scaled_score`. Identical to scoring_service.calculate_scaled_score up to
 * `scaled = 800 - wrong * points_per_wrong`, and then it stops: the service's next line,
 * `scaled = round(scaled / 10) * 10`, is simply absent here. So a trial score is an arbitrary
 * integer (773) while every logged-in TestAttempt score is a multiple of ten (770). Calling
 * lib/scoring's calculateScaledScore instead would quietly snap every trial score and change
 * the number printed on the claim page.
 *
 * The rounding is Python's `round()`, which breaks an exact tie toward the even number, so
 * round(772.5) is 772 where Math.round(772.5) is 773. `600 / total` is float division and the
 * ties are real (any even `total` dividing 600 evenly reaches one). The clamp is a no-op for
 * correct <= total and is kept only because the Python spells it.
 */
export function trialScaledScore(correct: number, total: number): number {
  if (total === 0) return 200;
  const wrong = total - correct;
  const pointsPerWrong = 600 / total;
  const scaled = 800 - wrong * pointsPerWrong;
  return Math.max(200, Math.min(800, pyRound(scaled)));
}

/**
 * The trial's answer comparison: `user.strip().upper() in [c.strip().upper() for c in
 * correct_answer]`. The logged-in engine (attempts.py, and `isAnswerCorrect` in
 * modules/attempts/service.ts) compares `answer in question.correct_answer` — exact, case
 * sensitive, no stripping — so " a " scores correct in the trial and wrong in the real exam.
 * The two are not unified; reusing isAnswerCorrect here would silently change guest scores.
 *
 * The `if user_ans` truthiness guard lives at the call sites, because only three of the four
 * comparisons in trial.py have one: GET /{token}/review compares an empty string for real.
 */
export function answerMatches(answer: string | null | undefined, correctAnswer: unknown): boolean {
  const needle = (answer ?? "").trim().toUpperCase();
  const accepted = Array.isArray(correctAnswer) ? correctAnswer : [];
  return accepted.some((c) => typeof c === "string" && c.trim().toUpperCase() === needle);
}

// === Stored progress: the two jsonb columns ===

/** One entry of `all_answers[str(module_id)]`, in the key order POST /submit writes it. */
export interface StoredAnswer {
  question_id: number;
  answer: string | null;
  correct: boolean;
}

export type AllAnswers = Record<string, StoredAnswer[]>;

/**
 * `(list(raw) if isinstance(raw, list) else []) if raw else []`. The Python comment explains
 * the double guard as covering both shapes asyncpg might return; note that if the driver ever
 * did hand back a JSON *string*, the guard discards the guest's progress rather than parsing
 * it. Non-numeric entries are dropped here where the Python keeps them, but every later use
 * is a module-id lookup that misses and is skipped, so the response is the same either way.
 */
export function modulesDoneOf(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((value): value is number => typeof value === "number");
}

/** The same guard for `all_answers`; `dict(raw)` is a shallow copy, so this copies too. */
export function allAnswersOf(raw: unknown): AllAnswers {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return { ...(raw as AllAnswers) };
}

/** `all_answers.get(str(mid), [])`. */
export function answersForModule(all: AllAnswers, moduleId: number): StoredAnswer[] {
  const list = all[String(moduleId)];
  return Array.isArray(list) ? list : [];
}

/**
 * `{a["question_id"]: a["answer"] for a in ans_list}` — a later duplicate question_id
 * overwrites an earlier one, which is how a module submitted twice keeps only its last answer
 * per question. (/submit's finalise pass hard-subscripts both keys where /review reads the
 * answer with `.get`; the difference shows only on a hand-edited row, since every entry this
 * module writes carries both.)
 */
export function answerMapOf(entries: StoredAnswer[]): Map<number, string | null> {
  const map = new Map<number, string | null>();
  for (const entry of entries) map.set(entry.question_id, entry.answer ?? null);
  return map;
}

/** `sd = trial["score_data"] or {}` — a JSON null and an empty object both become `{}`. */
export function scoreDataOf(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return raw as Record<string, unknown>;
}

/** `sd.get(key, fallback)`, narrowed to the number the response model declares. */
export function scoreNumber(sd: Record<string, unknown>, key: string, fallback: number): number {
  const value = sd[key];
  return typeof value === "number" ? value : fallback;
}

/** `sd.get(key)` with no default — /review's three score fields are null on an unscored row. */
export function scoreNumberOrNull(sd: Record<string, unknown>, key: string): number | null {
  const value = sd[key];
  return typeof value === "number" ? value : null;
}

// === Modules and questions ===

const SECTION_ORDER: Record<string, number> = { READING_WRITING: 0 };
const MODULE_ORDER: Record<string, number> = { MODULE_1: 0 };

/**
 * `sorted(test.modules, key=(0 if RW else 1, 0 if MODULE_1 else 1))`. Note this is NOT
 * `sortModules` from modules/attempts/service.ts: that one falls back to `order_index` as a
 * third key and scores unknown sections 99, while trial.py has only the two boolean keys and
 * lumps everything that is not RW / not Module 1 into bucket 1.
 *
 * The input is the `Test.modules` relationship, which declares no order_by, so a test with
 * two Module 1 rows in one section (perfectly legal — the unique constraint includes
 * difficulty) starts on whichever row Postgres returned first. Callers order the query by
 * `id` to pin that, otherwise a guest could be handed a different first module on a retry.
 */
export function sortTrialModules<T extends Pick<DbTestModule, "section" | "module">>(
  modules: T[],
): T[] {
  return [...modules].sort(
    (a, b) =>
      (SECTION_ORDER[a.section] ?? 1) - (SECTION_ORDER[b.section] ?? 1) ||
      (MODULE_ORDER[a.module] ?? 1) - (MODULE_ORDER[b.module] ?? 1),
  );
}

/** `_module_info`. `time_limit_minutes` is NOT NULL in the schema, so the int field is safe. */
export function moduleInfo(m: DbTestModule, questionCount: number): TrialModuleInfo {
  return {
    id: m.id,
    section: dbSectionToApi[m.section as keyof typeof dbSectionToApi],
    module: dbModuleToApi[m.module as keyof typeof dbModuleToApi],
    question_count: questionCount,
    time_limit_minutes: m.time_limit_minutes,
  };
}

/** `len(module.questions)`, which the Python pays a full selectinload of every row to learn. */
export async function questionCount(moduleId: number): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(questions)
    .where(eq(questions.module_id, moduleId));
  return row?.n ?? 0;
}

// === Serialization ===

/**
 * `[... ] if q.options else None`. The guard is Python truthiness, so a stored EMPTY LIST
 * serialises as `null` exactly like a missing one — `q.options ?? null` or `q.options?.map()`
 * would emit `[]` and change the payload. `o["id"]` and `o["text"]` are hard subscripts in the
 * Python (a malformed option row is a KeyError, i.e. an unhandled 500); only image_url is read
 * with `.get`. This is also why `toOptions` from modules/attempts/service.ts is not reused:
 * that one adds an `image_alt` key TrialQuestionOption does not declare.
 */
export function toTrialOptions(raw: unknown): TrialQuestionOption[] | null {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  return raw.map((entry) => {
    const option = (entry ?? {}) as Record<string, unknown>;
    return {
      id: option.id as string,
      text: option.text as string,
      image_url: (option.image_url ?? null) as string | null,
    };
  });
}

/** The passage is a bare `dict`, so it keeps this literal key order and only these three keys. */
export function toTrialPassage(passage: DbPassage | null | undefined): TrialPassage | null {
  if (!passage) return null;
  return { id: passage.id, content: passage.content, title: passage.title };
}

/** `q.correct_answer or []` — the column is NOT NULL, but a stored `[]` still has to survive. */
export function correctAnswerList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((value): value is string => typeof value === "string");
}

/** `name.strip()[:100]` slices Unicode CODE POINTS; a JS `slice` would count UTF-16 units. */
export function truncateCodePoints(value: string, limit: number): string {
  return [...value].slice(0, limit).join("");
}
