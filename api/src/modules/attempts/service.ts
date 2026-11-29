/**
 * Port of backend/app/api/v1/endpoints/attempts.py — the exam engine.
 *
 * The adaptive rule, the scoring and the completion conditions are reproduced exactly;
 * see the learning site's "exam engine" chapter for the reasoning behind each branch.
 */
import { and, count, desc, eq, inArray, isNull } from "drizzle-orm";
import type { AnswerConstraints, SubmitModuleRequest, TrialPromoView } from "@sat/contracts";
import { settings } from "../../config";
import { db, schema } from "../../db/client";
import {
  dbAttemptStatusToApi,
  dbDifficultyToApi,
  dbDomainToApi,
  dbModuleToApi,
  dbQuestionTypeToApi,
  dbSectionToApi,
} from "../../lib/enums";
import { tokenUrlsafe } from "../../lib/hash";
import { round1 } from "../../lib/numbers";
import { calculateScaledScore } from "../../lib/scoring";
import { iso } from "../../lib/serialize";
import { toPassageResponse } from "../passages/serialize";

const { attempt_answers, mock_session_participants, module_results, passages, promo_codes, questions, test_attempts, test_modules, tests, users } = schema;

/**
 * Either the pool-wide client or an open transaction. Drizzle gives a transaction its own
 * type, so helpers that must work inside and outside one take the union.
 */
export type Executor = typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0];

export type Attempt = typeof test_attempts.$inferSelect;
export type TestModule = typeof test_modules.$inferSelect;
export type Question = typeof questions.$inferSelect;

/** Config the client chose at start time, tucked into the attempt's domain_breakdown JSON. */
export interface AttemptConfig {
  time_multiplier?: number;
  scope?: string;
  selected_module_id?: number | null;
  filtered_module_ids?: number[];
  /**
   * A unit test that serves part of its pool: the questions this sitting drew, fixed when the
   * attempt started so a refresh resumes the same paper. Absent means every question.
   */
  question_ids?: number[];
}

export function configOf(attempt: Pick<Attempt, "domain_breakdown">): AttemptConfig {
  const blob = attempt.domain_breakdown as { _config?: AttemptConfig } | null;
  return blob?._config ?? {};
}

/** The questions of a module this attempt was served: all of them, or the sitting's draw. */
export function servedQuestions<T extends { id: number }>(
  attempt: Pick<Attempt, "domain_breakdown">,
  qs: T[],
): T[] {
  const ids = configOf(attempt).question_ids;
  if (!ids || ids.length === 0) return qs;
  const keep = new Set(ids);
  return qs.filter((q) => keep.has(q.id));
}

export function scopeOf(attempt: Pick<Attempt, "domain_breakdown">): string {
  return configOf(attempt).scope ?? "full";
}

// Reading & Writing comes before Math, Module 1 before Module 2 — the keys are the Postgres
// enum labels, which are the SQLAlchemy member names rather than the API values.
const SECTION_ORDER: Record<string, number> = { READING_WRITING: 0, MATH: 1 };
const MODULE_ORDER: Record<string, number> = { MODULE_1: 0, MODULE_2: 1 };

export function sortModules<T extends Pick<TestModule, "section" | "module" | "order_index">>(modules: T[]): T[] {
  return [...modules].sort(
    (a, b) =>
      (SECTION_ORDER[a.section] ?? 99) - (SECTION_ORDER[b.section] ?? 99) ||
      (MODULE_ORDER[a.module] ?? 99) - (MODULE_ORDER[b.module] ?? 99) ||
      a.order_index - b.order_index,
  );
}

/**
 * A grid-in question stores every acceptable spelling of the answer in `correct_answer`,
 * so both question types are the same membership test.
 */
export function isAnswerCorrect(question: Question, answer: string | null | undefined): boolean {
  if (!answer) return false;
  const accepted = question.correct_answer;
  return Array.isArray(accepted) && accepted.includes(answer);
}

// === Serialization ===

/**
 * Pydantic re-validates every stored option through QuestionOption, so a row written without
 * image_url or image_alt still comes back carrying both as null. Drizzle hands the jsonb
 * column back untouched, so the defaults have to be applied here.
 */
export function toOptions(raw: unknown) {
  if (!Array.isArray(raw)) return raw ?? null;
  return raw.map((entry) => {
    const option = (entry ?? {}) as Record<string, unknown>;
    return {
      id: option.id,
      text: option.text,
      image_url: option.image_url ?? null,
      image_alt: option.image_alt ?? null,
      // The editor's chosen size, only when one was saved: an option without it keeps the
      // exact four keys the Python sent.
      ...(typeof option.image_width === "string" ? { image_width: option.image_width } : {}),
    };
  });
}

/**
 * AnswerConstraints is a real Pydantic model with defaults and two aliases, and FastAPI
 * serialises responses with by_alias=True — so a row storing only {"min": 0} comes back as
 * {"min":0,"max":null,"allow_fraction":true,"allow_decimal":true,"allow_negative":true}.
 * (Python floats would render 0 as 0.0; no row in the database has ever set one.)
 */
export function toAnswerConstraints(raw: unknown): AnswerConstraints | null {
  if (raw == null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const c = raw as Record<string, unknown>;
  const pick = (alias: string, name: string) =>
    ((c[alias] !== undefined ? c[alias] : c[name]) ?? null) as number | null;
  const flag = (key: string) => (c[key] === undefined ? true : Boolean(c[key]));
  return {
    min: pick("min", "min_value"),
    max: pick("max", "max_value"),
    allow_fraction: flag("allow_fraction"),
    allow_decimal: flag("allow_decimal"),
    allow_negative: flag("allow_negative"),
  };
}

/**
 * Exactly the columns toStudentQuestion reads. Naming them rather than taking a whole Question
 * is what lets a caller hand over a projected row — see studentQuestionsForModule — while the
 * callers that already hold a full row carry on unchanged.
 */
export type StudentQuestion = Pick<
  Question,
  | "id"
  | "question_number"
  | "question_text"
  | "question_type"
  | "question_image_url"
  | "question_image_alt"
  | "options"
  | "answer_constraints"
>;

export function toStudentQuestion(q: StudentQuestion, passage: typeof passages.$inferSelect | null) {
  return {
    id: q.id,
    question_number: q.question_number,
    question_text: q.question_text,
    question_type: dbQuestionTypeToApi[q.question_type as keyof typeof dbQuestionTypeToApi],
    question_image_url: q.question_image_url,
    question_image_alt: q.question_image_alt,
    options: toOptions(q.options),
    answer_constraints: toAnswerConstraints(q.answer_constraints),
    // Same PassageResponse the /passages routes serve, field-for-field.
    passage: passage ? toPassageResponse(passage) : null,
  };
}

export function toAttemptResponse(
  attempt: Attempt,
  testTitle: string,
  extra?: { total_score?: number | null; time_spent_seconds?: number; scope?: string },
) {
  return {
    id: attempt.id,
    test_id: attempt.test_id,
    test_title: testTitle,
    status: dbAttemptStatusToApi[attempt.status as keyof typeof dbAttemptStatusToApi],
    started_at: iso(attempt.started_at),
    completed_at: iso(attempt.completed_at),
    current_module_id: attempt.current_module_id,
    current_question_number: attempt.current_question_number,
    // TestAttemptResponse declares these three with defaults, so FastAPI emits them on every
    // response — including POST /attempts, which never fills them in.
    total_score: extra?.total_score ?? null,
    time_spent_seconds: extra?.time_spent_seconds ?? null,
    scope: extra?.scope ?? "full",
  };
}

// === Queries ===

export async function findAttempt(attemptId: number, userId: number): Promise<Attempt | undefined> {
  return db.query.test_attempts.findFirst({
    where: and(eq(test_attempts.id, attemptId), eq(test_attempts.user_id, userId)),
  });
}

export async function findActiveAttempt(attemptId: number, userId: number): Promise<Attempt | undefined> {
  return db.query.test_attempts.findFirst({
    where: and(
      eq(test_attempts.id, attemptId),
      eq(test_attempts.user_id, userId),
      eq(test_attempts.status, "IN_PROGRESS"),
    ),
  });
}

export async function questionsForModule(moduleId: number): Promise<Question[]> {
  // TestModule.questions carries order_by="Question.question_number" (models/test.py:111), so
  // the order is part of the contract — and it matters: submitting a module rewrites every
  // question row to bump times_answered, which reshuffles physical order.
  return db
    .select()
    .from(questions)
    .where(eq(questions.module_id, moduleId))
    .orderBy(questions.question_number);
}

/**
 * The same rows questionsForModule returns, cut down to what a pupil sitting the module is
 * actually sent.
 *
 * `SELECT *` pulls explanation, explanation_image_url and explanation_video_url along with
 * everything else, and question_image_url and explanation_image_url both hold base64 data URLs —
 * a few megabytes each. Those columns are TOASTed, so Postgres was de-compressing them out of
 * line and shipping them to this process four times per pupil per sitting purely so that
 * toStudentQuestion could not serialise them. Nothing on the wire changes; the saving is
 * entirely between the database and here, which is upstream of the edge's gzip.
 *
 * Deliberately a sibling rather than a narrowing of questionsForModule: three of that
 * function's callers — the submit path, the review page and the trial routes — grade against
 * correct_answer and need the explanation columns this one drops.
 */
export async function studentQuestionsForModule(moduleId: number): Promise<(StudentQuestion & { passage_id: number | null })[]> {
  return db
    .select({
      id: questions.id,
      question_number: questions.question_number,
      question_text: questions.question_text,
      question_type: questions.question_type,
      question_image_url: questions.question_image_url,
      question_image_alt: questions.question_image_alt,
      options: questions.options,
      answer_constraints: questions.answer_constraints,
      passage_id: questions.passage_id,
    })
    .from(questions)
    .where(eq(questions.module_id, moduleId))
    .orderBy(questions.question_number);
}

export async function passagesByIds(ids: number[]): Promise<Map<number, typeof passages.$inferSelect>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select().from(passages).where(inArray(passages.id, ids));
  return new Map(rows.map((p) => [p.id, p]));
}

// === Adaptive routing ===

/**
 * Module 2's difficulty follows Module 1's performance: at least 70% earns the harder
 * module, 40% or less the easier one, anything between the standard one.
 */
export function nextDifficultyFor(correct: number, total: number): "HARDER" | "EASIER" | "STANDARD" {
  const performance = total > 0 ? correct / total : 0;
  if (performance >= 0.7) return "HARDER";
  if (performance <= 0.4) return "EASIER";
  return "STANDARD";
}

/**
 * Where the student goes after finishing `module`. Module 1 hands off to Module 2 of the
 * same section at the adaptive difficulty; Module 2 hands off to Module 1 of the next
 * section; Math Module 2 ends the test. A missing difficulty variant falls back to any
 * Module 2 of that section rather than stranding the attempt.
 */
export async function findNextModule(
  tx: Executor,
  testId: number,
  module: TestModule,
  targetDifficulty: string,
): Promise<TestModule | null> {
  if (module.module === "MODULE_1") {
    const exact = await tx.query.test_modules.findFirst({
      where: and(
        eq(test_modules.test_id, testId),
        eq(test_modules.section, module.section),
        eq(test_modules.module, "MODULE_2"),
        eq(test_modules.difficulty, targetDifficulty as TestModule["difficulty"]),
      ),
    });
    if (exact) return exact;

    // Postgres orders an enum by label definition order: STANDARD, EASIER, HARDER.
    const candidates = await tx
      .select()
      .from(test_modules)
      .where(
        and(
          eq(test_modules.test_id, testId),
          eq(test_modules.section, module.section),
          eq(test_modules.module, "MODULE_2"),
        ),
      )
      .orderBy(test_modules.difficulty);
    if (candidates.length === 0) return null;
    if (targetDifficulty === "HARDER" || targetDifficulty === "EASIER") {
      return candidates.find((m) => m.difficulty === targetDifficulty) ?? candidates[0]!;
    }
    return candidates[0]!;
  }

  // Finishing Module 2 moves to Module 1 of the next section; Math has no next section.
  if (module.section !== "READING_WRITING") return null;
  const next = await tx.query.test_modules.findFirst({
    where: and(
      eq(test_modules.test_id, testId),
      eq(test_modules.section, "MATH"),
      eq(test_modules.module, "MODULE_1"),
    ),
  });
  return next ?? null;
}

/** Scope decides whether this module is the last one regardless of what comes after it. */
export function scopeEndsTest(scope: string, module: TestModule): boolean {
  if (scope === "single_module") return true;
  if (scope === "rw_only") return module.section === "READING_WRITING" && module.module === "MODULE_2";
  if (scope === "math_only") return module.section === "MATH" && module.module === "MODULE_2";
  return false;
}

// === Final scoring ===

export interface FinalScores {
  reading_writing_raw_score: number | null;
  math_raw_score: number | null;
  reading_writing_scaled_score: number | null;
  math_scaled_score: number | null;
  total_score: number | null;
}

/**
 * Section scores are the sum of that section's module results; the total is simply the two
 * sections added, floored at 400. A full test only gets a total once BOTH sections have
 * results, so an abandoned-then-finished half test never reports a misleading number.
 */
export function finalScores(
  results: { module_id: number; correct_count: number; total_count: number }[],
  allModules: TestModule[],
  scope: string,
): FinalScores {
  const sorted = sortModules(allModules);
  const rwIds = new Set(sorted.filter((m) => m.section === "READING_WRITING").map((m) => m.id));
  const mathIds = new Set(sorted.filter((m) => m.section === "MATH").map((m) => m.id));

  const sum = (ids: Set<number>, field: "correct_count" | "total_count") =>
    results.filter((r) => ids.has(r.module_id)).reduce((acc, r) => acc + r[field], 0);

  const rwCorrect = sum(rwIds, "correct_count");
  const rwTotal = sum(rwIds, "total_count");
  const mathCorrect = sum(mathIds, "correct_count");
  const mathTotal = sum(mathIds, "total_count");

  const rwScaled = rwTotal > 0 ? calculateScaledScore(rwCorrect, rwTotal) : null;
  const mathScaled = mathTotal > 0 ? calculateScaledScore(mathCorrect, mathTotal) : null;

  const rwScore = rwScaled ?? 0;
  const mathScore = mathScaled ?? 0;
  let total: number | null = null;
  const bothScored = rwScore > 0 && mathScore > 0;
  if (scope === "full" ? bothScored : rwScore > 0 || mathScore > 0) {
    total = Math.max(400, rwScore + mathScore);
  }

  return {
    reading_writing_raw_score: rwTotal > 0 ? rwCorrect : null,
    math_raw_score: mathTotal > 0 ? mathCorrect : null,
    reading_writing_scaled_score: rwScaled,
    math_scaled_score: mathScaled,
    total_score: total,
  };
}

/** Finishing a mock test is worth 50 coins; level is one per 100 points, capped at 50. */
export async function awardCompletionCoins(tx: Executor, userId: number): Promise<void> {
  const user = await tx.query.users.findFirst({ where: eq(users.id, userId) });
  if (!user) return;
  const points = (user.total_points ?? 0) + 50;
  await tx
    .update(users)
    .set({
      total_points: points,
      level: Math.min(50, Math.floor(points / 100) + 1),
      updated_at: new Date().toISOString(),
    })
    .where(eq(users.id, userId));
}

// === Domain breakdown ===

export function domainStats(
  answers: { question_id: number; answer: string | null }[],
  questionMap: Map<number, Question>,
) {
  const stats = new Map<string, { correct: number; total: number }>();
  const questionResults: {
    id: number;
    question_number: number;
    is_correct: boolean;
    user_answer: string | null;
    domain: string | null;
  }[] = [];

  for (const answer of answers) {
    const question = questionMap.get(answer.question_id);
    if (!question) continue;
    const correct = isAnswerCorrect(question, answer.answer);
    const domain = question.domain ? dbDomainToApi[question.domain as keyof typeof dbDomainToApi] : null;

    questionResults.push({
      id: question.id,
      question_number: question.question_number,
      is_correct: correct,
      user_answer: answer.answer ?? null,
      domain,
    });

    if (domain) {
      const entry = stats.get(domain) ?? { correct: 0, total: 0 };
      entry.total += 1;
      if (correct) entry.correct += 1;
      stats.set(domain, entry);
    }
  }

  const breakdown = [...stats.entries()].map(([domain, s]) => ({
    domain,
    correct: s.correct,
    total: s.total,
    accuracy: round1(s.total > 0 ? (s.correct / s.total) * 100 : 0),
  }));

  return { breakdown, questionResults };
}

// -----------------------------------------------------------------------------------------
// The post-mock free trial
// -----------------------------------------------------------------------------------------

/** Days of access activating the code grants. */
export const TRIAL_DURATION_DAYS = 7;

/**
 * Days the pupil has to activate it. Deliberately longer than the access it unlocks: a pupil
 * sits a mock on a Saturday with a school laptop and reads the result at home on Monday, and
 * a window equal to the trial itself would make "you have seven days" mean two different
 * things on the same banner.
 */
export const TRIAL_CLAIM_DAYS = 14;

/** BASIC, not PREMIUM. `hasPremium` only asks that the plan is not FREE, so BASIC opens every
 * gate on the platform; what it does not do is give away the tier that is actually sold. */
export const TRIAL_PLAN = "BASIC" as const;

const DAY_MS = 24 * 60 * 60 * 1000;
const TRIAL_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no I/O/0/1 — these get read off a screen and typed

/** `TRIAL-7D-XXXXXX`. The suffix is 32^6, about a billion, and it is not a secret: the code is
 * useless to anyone but its owner, because activation matches on owner_user_id too. */
function generateTrialCode(): string {
  const buf = new Uint8Array(6);
  crypto.getRandomValues(buf);
  let out = "";
  for (const b of buf) out += TRIAL_ALPHABET[b % TRIAL_ALPHABET.length];
  return `TRIAL-${TRIAL_DURATION_DAYS}D-${out}`;
}

function toTrialPromoView(row: {
  code: string;
  expires_at: string | null;
  duration_days: number | null;
  used_at: string | null;
}): TrialPromoView {
  return {
    code: row.code,
    expires_at: iso(row.expires_at)!,
    duration_days: row.duration_days ?? TRIAL_DURATION_DAYS,
    activated_at: iso(row.used_at),
  };
}

/** The pupil's trial code for one sitting, or null — for the results page and nothing else. */
export async function trialPromoForAttempt(
  userId: number,
  attemptId: number,
): Promise<TrialPromoView | null> {
  const [row] = await db
    .select({
      code: promo_codes.code,
      expires_at: promo_codes.expires_at,
      duration_days: promo_codes.duration_days,
      used_at: promo_codes.used_at,
    })
    .from(promo_codes)
    .where(
      and(
        eq(promo_codes.attempt_id, attemptId),
        eq(promo_codes.owner_user_id, userId),
        eq(promo_codes.kind, "trial"),
      ),
    )
    .limit(1);
  return row ? toTrialPromoView(row) : null;
}

/**
 * Did this attempt fill a seat on a mock-sitting roster? That is the whole definition of a
 * "real mock" here: not a test flagged is_mock, but a paper actually sat under a code the
 * school handed out. `submit-module` already knows the answer at the moment it finishes, so
 * this exists only for the read path, which has to work out afterwards what happened.
 */
export async function wasMockSitting(attemptId: number): Promise<boolean> {
  const [row] = await db
    .select({ id: mock_session_participants.id })
    .from(mock_session_participants)
    .where(eq(mock_session_participants.attempt_id, attemptId))
    .limit(1);
  return row !== undefined;
}

/**
 * How long a parent's link stays live. Half a year: long enough that a counsellor's SMS is
 * still worth opening weeks after a sitting, short enough that a phone sold or a number
 * recycled does not carry a child's score report with it indefinitely.
 */
export const SHARE_TTL_DAYS = 180;

/**
 * The capability URL a pupil sends their parents, minted on the first read of a finished
 * sitting rather than at submit time - the same reasoning as the trial code below. Three
 * hundred pupils hand in their last module inside the same half minute, and an UPDATE that no
 * score depends on should not be in that queue.
 *
 * 16 bytes, so 128 bits, as 22 base64url characters. Every character of that alphabet is in
 * GSM-7, so a link pasted into an SMS cannot silently promote the whole message to UCS-2 and
 * halve how much of it fits in one part.
 *
 * Safe against a race without a transaction, and the unique index is what makes it so: the
 * conditional UPDATE ... WHERE share_token IS NULL means the loser matches no rows, gets
 * nothing back, and re-reads the winner's token. Two parents never get two different links.
 */
export async function issueShareToken(attemptId: number): Promise<string> {
  const token = tokenUrlsafe(16);
  const [claimed] = await db
    .update(test_attempts)
    .set({
      share_token: token,
      share_expires_at: new Date(Date.now() + SHARE_TTL_DAYS * 86_400_000).toISOString(),
      // Re-minting a revoked attempt is the enable path, and it gets a fresh window to go
      // with its fresh token.
      share_revoked_at: null,
    })
    .where(and(eq(test_attempts.id, attemptId), isNull(test_attempts.share_token)))
    .returning({ share_token: test_attempts.share_token });
  if (claimed?.share_token) return claimed.share_token;

  const [row] = await db
    .select({ share_token: test_attempts.share_token })
    .from(test_attempts)
    .where(eq(test_attempts.id, attemptId));
  return row!.share_token!;
}

/**
 * The absolute URL that token is reachable at. Absolute because this string is pasted into an
 * SMS, where a relative path is not a link at all, and built from FRONTEND_URL because the API
 * and the SPA share an origin in production (static.ts serves both).
 */
export function shareUrl(token: string): string {
  return settings.frontend_url.replace(/\/+$/, "") + "/s?t=" + token;
}

/**
 * The per-domain tally a results page shows, computed from the answers rather than read from
 * test_attempts.domain_breakdown - that column holds the config the client chose at start time
 * (see AttemptConfig above), not a breakdown, which is a trap worth naming out loud.
 *
 * Extracted so the parent's page and the pupil's page are the same arithmetic. Two tables that
 * disagree about the same paper is the kind of thing a counsellor gets asked about on the phone.
 */
export async function domainBreakdown(
  answers: { question_id: number; is_correct: boolean | null }[],
): Promise<{ domain: string; correct: number; total: number; percentage: number }[] | null> {
  if (answers.length === 0) return null;
  const qs = await db
    .select({ id: questions.id, domain: questions.domain })
    .from(questions)
    .where(inArray(questions.id, answers.map((a) => a.question_id)));
  const byId = new Map(qs.map((q) => [q.id, q]));

  const stats = new Map<string, { correct: number; total: number }>();
  for (const answer of answers) {
    const domain = byId.get(answer.question_id)?.domain;
    if (!domain) continue;
    const key = dbDomainToApi[domain as keyof typeof dbDomainToApi];
    const entry = stats.get(key) ?? { correct: 0, total: 0 };
    entry.total += 1;
    if (answer.is_correct) entry.correct += 1;
    stats.set(key, entry);
  }
  const list = [...stats.entries()].map(([domain, s]) => ({
    domain,
    correct: s.correct,
    total: s.total,
    percentage: round1(s.total > 0 ? (s.correct / s.total) * 100 : 0),
  }));
  return list.length > 0 ? list : null;
}

/**
 * Mint the trial code a finished mock sitting earns, or return the one that already exists.
 *
 * Called after the submit transaction has committed, never inside it. Inside, a unique-index
 * collision on `code` would roll back the pupil's whole exam submission — a scored paper lost
 * to a promotional giveaway, which is not a trade this platform should ever make. Out here the
 * worst case is a pupil with no banner, and `GET /attempts/:id` will mint it on the next read.
 *
 * Everything that makes this safe to call more than once is in the database: the partial
 * unique index on `attempt_id` means the second caller inserts nothing, and the SELECT that
 * follows a no-op insert is what turns that into "here is the code the first one made".
 */
export async function issueTrialPromo(
  userId: number,
  attemptId: number,
  now: string,
): Promise<TrialPromoView | null> {
  const existing = await trialPromoForAttempt(userId, attemptId);
  if (existing) return existing;

  const expiresAt = new Date(new Date(now).getTime() + TRIAL_CLAIM_DAYS * DAY_MS).toISOString();

  // Five tries. A no-op insert is ambiguous — it means either this attempt already has a code
  // or the random suffix collided with an unrelated one — so each round re-reads by attempt_id
  // to tell the two apart, and only a genuine collision is worth another draw.
  for (let i = 0; i < 5; i += 1) {
    const [row] = await db
      .insert(promo_codes)
      .values({
        code: generateTrialCode(),
        description: `Mock sinovdan keyin ${TRIAL_DURATION_DAYS} kunlik bepul kirish`,
        // Not a discount and never spendable as one — the checkout path filters on kind — but
        // the column is NOT NULL and predates this feature, so it gets a truthful 100.
        discount_percent: 100,
        expires_at: expiresAt,
        is_active: true,
        kind: "trial",
        duration_days: TRIAL_DURATION_DAYS,
        owner_user_id: userId,
        attempt_id: attemptId,
        // The pupil is the only person involved; there is no admin behind an earned code.
        created_by_user_id: userId,
        created_at: now,
        updated_at: now,
      })
      .onConflictDoNothing()
      .returning({
        code: promo_codes.code,
        expires_at: promo_codes.expires_at,
        duration_days: promo_codes.duration_days,
        used_at: promo_codes.used_at,
      });
    if (row) return toTrialPromoView(row);

    const raced = await trialPromoForAttempt(userId, attemptId);
    if (raced) return raced;
  }
  return null;
}
