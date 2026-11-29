/**
 * Port of backend/app/api/v1/endpoints/trial.py — the logged-out exam.
 *
 * A guest gives a name, gets a 32-hex token, plays a full adaptive mock, and is shown a
 * deliberately blurred score. The token is the entire session: no cookie, no header, no
 * expiry, no rate limit. Only POST /{token}/claim is authenticated, and claiming is what
 * unlocks GET /{token}/review.
 *
 * ROUTE ORDER IS LOAD-BEARING. Hono matches first-registered-wins, and `/:token/...` would
 * happily swallow "mocks", "hero", "catalog" and "start" as tokens — the four static routes
 * are registered first for that reason, exactly as they are spelled below. FastAPI resolves
 * the same way (first matching path in declaration order), so this is not a Hono workaround;
 * it is the Python's own order preserved.
 *
 * Python behaviours reproduced deliberately rather than "fixed":
 *   - /mocks and /hero are declared `-> dict` / `-> dict[str, Any]` with no response_model,
 *     so the dict literal reaches the wire unfiltered and in the order it is spelled. /hero is
 *     also the only route that names a test's id `test_id` rather than `id`.
 *   - /mocks reads `qcount.scalar() or 98` and `test.time_limit_minutes or 134`, so a mock
 *     with genuinely zero questions or a zero time limit advertises 98 questions and 134
 *     minutes. Those two numbers are a hardcoded fallback for a full SAT, and they are wrong
 *     on purpose the moment the data is.
 *   - /mocks orders by (order_index, created_at) while /catalog orders by the number parsed
 *     out of the title. The landing page's "first three mocks" are therefore not necessarily
 *     the first three a guest may play.
 *   - /hero answers 200 with {"hero_test": null} when nothing is featured, not a 404. Two
 *     published hero tests make `scalar_one_or_none` raise, which nothing catches: a
 *     text/plain 500, not a JSON envelope. Same at RW Module 2 -> Math Module 1 in /submit.
 *   - /catalog's `is_accessible` is purely positional (index < 5). The hero exemption exists
 *     only inside /start, so a hero test that is also in the mock course can be listed locked
 *     and still start successfully.
 *   - /submit appends to `modules_done` with no dedupe, so re-submitting a module a second
 *     time makes the finalise pass count its questions twice — inflating rw_total/math_total
 *     and dragging the scaled score down. /review lists the module twice for the same reason.
 *   - /submit stores one entry per answer *in the payload*, not one per question, and the
 *     next module is chosen from the module just submitted rather than from overall progress.
 *   - /results renames score_data's `total_correct` to `correct_count` and hides the scaled
 *     scores; `status` is hardcoded "blurred" and stays "blurred" after the claim.
 *   - /review's 403 is a data gate, not an identity check: it asks only whether *some* account
 *     has claimed the trial, so user A who knows the token sees user B's claimed review.
 *   - The trial scores itself with its own formula and its own answer comparison. See
 *     `trialScaledScore` and `answerMatches` in ./service.
 */
import { Hono } from "hono";
import { and, eq, isNull, sql } from "drizzle-orm";
import {
  TrialStartRequest,
  TrialSubmitRequest,
  type TrialCatalogResponse,
  type TrialClaimResponse,
  type TrialHeroResponse,
  type TrialMocksResponse,
  type TrialQuestion,
  type TrialResultsResponse,
  type TrialReviewModule,
  type TrialReviewQuestion,
  type TrialReviewResponse,
  type TrialStartResponse,
  type TrialSubmitResponse,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { dbDifficultyToApi, dbDomainToApi, dbModuleToApi, dbQuestionTypeToApi, dbSectionToApi } from "../../lib/enums";
import { badRequest, forbidden, notFound } from "../../lib/errors";
import { pyRound1 } from "../../lib/scoring";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, getUser, type AuthEnv } from "../../middleware/auth";
import {
  nextDifficultyFor,
  passagesByIds,
  questionsForModule,
  type Question,
} from "../attempts/service";
import { countsFor } from "../tests/service";
import {
  GUEST_FREE_MOCK_COUNT,
  answerMapOf,
  answerMatches,
  answersForModule,
  allAnswersOf,
  correctAnswerList,
  getTrial,
  listMockCourseTestsOrdered,
  moduleInfo,
  modulesDoneOf,
  questionCount,
  scalarOneOrNone,
  scoreDataOf,
  scoreNumber,
  scoreNumberOrNull,
  sortTrialModules,
  toTrialOptions,
  toTrialPassage,
  trialScaledScore,
  truncateCodePoints,
  type DbTestModule,
} from "./service";

const { test_modules, tests, trial_attempts } = schema;

export const trialRoutes = new Hono<AuthEnv>();

/** The passage of every question in one list, keyed by question id, as `q.passage` would be. */
async function passagesForQuestions(qs: Question[]) {
  const ids = [...new Set(qs.map((q) => q.passage_id).filter((id): id is number => id !== null))];
  return passagesByIds(ids);
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Static segments first — see the route-order note in the file comment.
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** GET /trial/mocks — the three mocks the landing-page hero carousel shows. No auth. */
trialRoutes.get("/mocks", async (c) => {
  // The Python orders by (order_index, created_at) and takes three, with no third key. At the
  // LIMIT boundary a tie decides which test is shown at all, so `id` is pinned last.
  const rows = await db
    .select()
    .from(tests)
    .where(and(eq(tests.is_published, true), eq(tests.in_mock_course, true)))
    .orderBy(tests.order_index, tests.created_at, tests.id)
    .limit(3);

  const counts = await countsFor(rows.map((t) => t.id));
  const body: TrialMocksResponse = {
    mocks: rows.map((test) => ({
      id: test.id,
      title: test.title,
      // `or 98` / `or 134`: zero is falsy in Python, so an empty mock claims a full SAT.
      question_count: (counts.get(test.id)?.questions ?? 0) || 98,
      time_limit_minutes: test.time_limit_minutes || 134,
    })),
  };
  return c.json(body);
});

/** GET /trial/hero — the currently featured test, or `{"hero_test": null}` with a 200. */
trialRoutes.get("/hero", async (c) => {
  // `scalar_one_or_none` over an unordered query: nothing constrains is_hero_test to one row,
  // so two featured tests are a MultipleResultsFound -> plain-text 500. Ordering could not
  // change that outcome, which is why nothing is pinned here; `limit(2)` is only enough rows
  // to detect the second one.
  const rows = await db
    .select()
    .from(tests)
    .where(and(eq(tests.is_hero_test, true), eq(tests.is_published, true)))
    .limit(2);
  const test = scalarOneOrNone(rows);
  if (!test) {
    const empty: TrialHeroResponse = { hero_test: null };
    return c.json(empty);
  }

  // len(test.modules) / sum(len(m.questions)) — every module row counts, including each
  // Module 2 difficulty variant, so a full adaptive test reports 6 modules and ~150 questions
  // rather than the 4 modules and 98 questions a guest actually sits.
  const counts = await countsFor([test.id]);
  const body: TrialHeroResponse = {
    hero_test: {
      test_id: test.id,
      title: test.title,
      description: test.description,
      module_count: counts.get(test.id)?.modules ?? 0,
      question_count: counts.get(test.id)?.questions ?? 0,
    },
  };
  return c.json(body);
});

/** GET /trial/catalog — every mock-course test, the first five marked playable. No auth. */
trialRoutes.get("/catalog", async (c) => {
  const ordered = await listMockCourseTestsOrdered();
  const counts = await countsFor(ordered.map((t) => t.id));
  const body: TrialCatalogResponse = {
    items: ordered.map((test, idx) => ({
      id: test.id,
      title: test.title,
      description: test.description,
      module_count: counts.get(test.id)?.modules ?? 0,
      question_count: counts.get(test.id)?.questions ?? 0,
      time_limit_minutes: test.time_limit_minutes,
      is_accessible: idx < GUEST_FREE_MOCK_COUNT,
    })),
    free_count: GUEST_FREE_MOCK_COUNT,
  };
  return c.json(body);
});

/** POST /trial/start — open a guest session on a chosen test, or on the hero test. */
trialRoutes.post("/start", validate("json", TrialStartRequest), async (c) => {
  const body = c.req.valid("json");
  // `(body.name or "Mehmon").strip()[:100] or "Mehmon"` — the second `or` catches a name that
  // was only whitespace. The surname has no such fallback and may end up "".
  const name = truncateCodePoints((body.name || "Mehmon").trim(), 100) || "Mehmon";
  const surname = truncateCodePoints((body.surname || "").trim(), 100);

  let test;
  if (body.test_id !== null) {
    test = await db.query.tests.findFirst({
      where: and(eq(tests.id, body.test_id), eq(tests.is_published, true), isNull(tests.unit_course_id)),
    });
    if (!test) throw notFound("Test not found");

    // The free-window guard is recomputed server-side on every call so a locked test's id
    // cannot be POSTed directly past the catalog lock. The hero test is exempt even when it
    // sits in the mock course, which keeps the landing-page carousel working.
    if (test.in_mock_course && !test.is_hero_test) {
      const ordered = await listMockCourseTestsOrdered();
      const idx = ordered.findIndex((t) => t.id === test!.id);
      if (idx === -1 || idx >= GUEST_FREE_MOCK_COUNT) {
        throw forbidden("This mock test requires a free account. Sign up to unlock it.");
      }
    }
  } else {
    const rows = await db
      .select()
      .from(tests)
      .where(and(eq(tests.is_hero_test, true), eq(tests.is_published, true)))
      .limit(2);
    const hero = scalarOneOrNone(rows);
    if (!hero) throw notFound("No featured test is currently available");
    test = hero;
  }

  // `test.modules` has no order_by, and a section can hold several Module 1 rows (the unique
  // constraint includes difficulty), so `id` is pinned: without it a guest who retries /start
  // could be handed a different opening module on an otherwise identical request.
  const modules = await db
    .select()
    .from(test_modules)
    .where(eq(test_modules.test_id, test.id))
    .orderBy(test_modules.id);
  const sorted = sortTrialModules(modules);
  const moduleOnes = sorted.filter((m) => m.module === "MODULE_1");
  const pool = moduleOnes.length > 0 ? moduleOnes : sorted;
  const first = pool[0];
  // `m1_modules[0]` on an empty list is an IndexError the Python never guards: a published
  // test with no modules at all answers a plain-text 500, not a 404.
  if (!first) throw new Error("list index out of range");

  const qCount = await questionCount(first.id);
  const token = crypto.randomUUID().replace(/-/g, "");

  await db.insert(trial_attempts).values({
    token,
    test_id: test.id,
    guest_name: name,
    guest_surname: surname,
    modules_done: [],
    all_answers: {},
    status: "in_progress",
  });

  const out: TrialStartResponse = {
    token,
    test_id: test.id,
    test_title: test.title,
    first_module: moduleInfo(first, qCount),
  };
  return c.json(out);
});

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Token-scoped routes.
// ─────────────────────────────────────────────────────────────────────────────────────────────

/** GET /trial/{token}/module/{module_id}/questions — the guest's view, no answers exposed. */
trialRoutes.get("/:token/module/:module_id/questions", async (c) => {
  // FastAPI validates every declared path parameter before the handler body runs, so a
  // non-integer module_id is a 422 even when the token does not exist.
  const moduleId = pathInt(c, "module_id");
  const trial = await getTrial(c.req.param("token"));
  if (trial.status === "completed") throw badRequest("Trial already completed");

  const module = await db.query.test_modules.findFirst({ where: eq(test_modules.id, moduleId) });
  // One 404 covers both "no such module" and "that module belongs to another test", so a
  // guest cannot probe another test's module ids through their own token.
  if (!module || module.test_id !== trial.test_id) throw notFound("Module not found");

  const qs = await questionsForModule(moduleId);
  const passages = await passagesForQuestions(qs);
  const out: TrialQuestion[] = qs.map((q) => ({
    id: q.id,
    question_number: q.question_number,
    question_type: dbQuestionTypeToApi[q.question_type as keyof typeof dbQuestionTypeToApi],
    question_text: q.question_text,
    question_image_url: q.question_image_url,
    options: toTrialOptions(q.options),
    passage: toTrialPassage(q.passage_id === null ? null : passages.get(q.passage_id)),
  }));
  return c.json(out);
});

/** POST /trial/{token}/module/{module_id}/submit — score one module, hand back the next. */
trialRoutes.post("/:token/module/:module_id/submit", validate("json", TrialSubmitRequest), async (c) => {
  const moduleId = pathInt(c, "module_id");
  const token = c.req.param("token");
  const answers = c.req.valid("json").answers;

  const trial = await getTrial(token);
  if (trial.status === "completed") throw badRequest("Trial already completed");

  const module = await db.query.test_modules.findFirst({ where: eq(test_modules.id, moduleId) });
  if (!module || module.test_id !== trial.test_id) throw notFound("Module not found");
  // The guard above just proved these are the same value, and this one is NOT NULL — which
  // matters because trial.test_id goes null if the test is deleted (ON DELETE SET NULL).
  const testId = module.test_id;

  // Score the module. This count is used only to pick Module 2's difficulty; it is never
  // stored, and the final score is recomputed from scratch below.
  const moduleQuestions = await questionsForModule(moduleId);
  const answerMap = new Map<number, string | null>();
  for (const a of answers) answerMap.set(a.question_id, a.answer);
  let correctCount = 0;
  const totalCount = moduleQuestions.length;
  for (const q of moduleQuestions) {
    const userAns = answerMap.get(q.id);
    // The Python's second guard, `and q.correct_answer`, cannot change the outcome: an empty
    // accepted list matches nothing anyway.
    if (userAns && answerMatches(userAns, q.correct_answer)) correctCount += 1;
  }

  const nextDifficulty = module.module === "MODULE_1" ? nextDifficultyFor(correctCount, totalCount) : null;

  const modulesDone = modulesDoneOf(trial.modules_done);
  const allAnswers = allAnswersOf(trial.all_answers);
  // No dedupe. A module submitted twice is listed twice, and every later pass over
  // modules_done counts its questions twice.
  modulesDone.push(moduleId);

  // One entry per answer in the PAYLOAD, not per question: a question the client omitted
  // leaves no record at all, which is what makes /review report is_correct: null for it.
  const byId = new Map(moduleQuestions.map((q) => [q.id, q]));
  allAnswers[String(moduleId)] = answers.map((a) => ({
    question_id: a.question_id,
    answer: a.answer,
    correct:
      Boolean(a.answer) &&
      byId.has(a.question_id) &&
      answerMatches(a.answer, byId.get(a.question_id)?.correct_answer),
  }));

  // Where the guest goes next is decided purely by the module just submitted — not by what
  // modules_done already holds — so re-submitting RW Module 1 rewinds the whole test.
  let nextModule: DbTestModule | null = null;
  if (module.module === "MODULE_1") {
    const targetDifficulty = nextDifficulty ?? "STANDARD";
    // uq_test_module_section_difficulty makes this at most one row, so the
    // scalar_one_or_none here can never raise — unlike the Math Module 1 lookup below.
    const exact = await db
      .select()
      .from(test_modules)
      .where(
        and(
          eq(test_modules.test_id, testId),
          eq(test_modules.section, module.section),
          eq(test_modules.module, "MODULE_2"),
          eq(test_modules.difficulty, targetDifficulty),
        ),
      )
      .limit(2);
    nextModule = scalarOneOrNone(exact);
    if (!nextModule) {
      // Fallback: any Module 2 in this section. The Python takes `candidates[0]` off an
      // unordered query, so `id` is pinned — otherwise a test missing the STANDARD variant
      // could serve a different difficulty on each attempt.
      const candidates = await db
        .select()
        .from(test_modules)
        .where(
          and(
            eq(test_modules.test_id, testId),
            eq(test_modules.section, module.section),
            eq(test_modules.module, "MODULE_2"),
          ),
        )
        .orderBy(test_modules.id);
      nextModule = candidates[0] ?? null;
    }
  } else if (module.section === "READING_WRITING") {
    // Math Module 1 is looked up with scalar_one_or_none and no difficulty filter, so a test
    // carrying two Math Module 1 variants makes this a plain-text 500 mid-exam.
    const rows = await db
      .select()
      .from(test_modules)
      .where(
        and(
          eq(test_modules.test_id, testId),
          eq(test_modules.section, "MATH"),
          eq(test_modules.module, "MODULE_1"),
        ),
      )
      .limit(2);
    nextModule = scalarOneOrNone(rows);
  }
  // Math Module 2 falls through with nextModule still null — the test is over.

  if (nextModule === null) {
    // Finalise. Every module in modules_done is re-read and re-scored from the stored answers;
    // the per-module count computed above is thrown away.
    const moduleRows = new Map<number, DbTestModule>();
    const moduleQs = new Map<number, Question[]>();
    for (const mid of new Set(modulesDone)) {
      const m = await db.query.test_modules.findFirst({ where: eq(test_modules.id, mid) });
      if (!m) continue;
      moduleRows.set(mid, m);
      moduleQs.set(mid, await questionsForModule(mid));
    }

    let rwCorrect = 0;
    let rwTotal = 0;
    let mathCorrect = 0;
    let mathTotal = 0;
    // Iterating modules_done rather than its unique ids is the double-count bug: the loop is
    // written this way in the Python and the duplicate entry lands in the totals twice.
    for (const mid of modulesDone) {
      const m = moduleRows.get(mid);
      if (!m) continue;
      const qs = moduleQs.get(mid) ?? [];
      const stored = answerMapOf(answersForModule(allAnswers, mid));
      let correct = 0;
      for (const q of qs) {
        const a = stored.get(q.id);
        if (a && answerMatches(a, q.correct_answer)) correct += 1;
      }
      if (m.section === "READING_WRITING") {
        rwCorrect += correct;
        rwTotal += qs.length;
      } else {
        // Anything that is not READING_WRITING is counted as Math, section enum or not.
        mathCorrect += correct;
        mathTotal += qs.length;
      }
    }

    const rwScore = trialScaledScore(rwCorrect, rwTotal);
    const mathScore = trialScaledScore(mathCorrect, mathTotal);
    const totalCorrect = rwCorrect + mathCorrect;
    const totalAll = rwTotal + mathTotal;
    // Key order is the Python dict literal's, because this whole object is later handed back
    // through /results, /review and /claim by key lookup — and stored verbatim in jsonb.
    const scoreData = {
      rw_correct: rwCorrect,
      rw_total: rwTotal,
      rw_score: rwScore,
      math_correct: mathCorrect,
      math_total: mathTotal,
      math_score: mathScore,
      total_score: rwScore + mathScore,
      total_correct: totalCorrect,
      total_questions: totalAll,
      // `round(x, 1) if total_all else 0` — an int 0, where every other branch is a float.
      accuracy: totalAll ? pyRound1((totalCorrect / totalAll) * 100) : 0,
    };

    await db
      .update(trial_attempts)
      .set({
        modules_done: modulesDone,
        all_answers: allAnswers,
        score_data: scoreData,
        status: "completed",
        finished_at: sql`NOW()`,
      })
      .where(eq(trial_attempts.token, token));

    const done: TrialSubmitResponse = { status: "done", next_module: null };
    return c.json(done);
  }

  await db
    .update(trial_attempts)
    .set({ modules_done: modulesDone, all_answers: allAnswers })
    .where(eq(trial_attempts.token, token));

  const nextCount = await questionCount(nextModule.id);
  const out: TrialSubmitResponse = { status: "continue", next_module: moduleInfo(nextModule, nextCount) };
  return c.json(out);
});

/** GET /trial/{token}/results — the blurred summary anyone holding the token may read. */
trialRoutes.get("/:token/results", async (c) => {
  const trial = await getTrial(c.req.param("token"));
  if (trial.status !== "completed") throw badRequest("Trial not yet completed");

  const sd = scoreDataOf(trial.score_data);
  const out: TrialResultsResponse = {
    guest_name: trial.guest_name,
    guest_surname: trial.guest_surname,
    status: "blurred",
    total_questions: scoreNumber(sd, "total_questions", 0),
    // score_data calls it total_correct; the response model calls it correct_count.
    correct_count: scoreNumber(sd, "total_correct", 0),
    accuracy: scoreNumber(sd, "accuracy", 0),
  };
  return c.json(out);
});

/** GET /trial/{token}/review — every question, answer and explanation. Claimed trials only. */
trialRoutes.get("/:token/review", async (c) => {
  const trial = await getTrial(c.req.param("token"));
  if (trial.status !== "completed") throw badRequest("Trial not yet completed");
  // Holding the token is not the same as having signed up — the token lives in sessionStorage
  // and in the results URL. The gate asks only whether the trial has been claimed at all, so
  // it checks the data, not the caller: there is no authentication on this route.
  if (!trial.user_id) throw forbidden("Sign up or log in to see your full review.");

  const modulesDone = modulesDoneOf(trial.modules_done);
  const allAnswers = allAnswersOf(trial.all_answers);

  const modulesOut: TrialReviewModule[] = [];
  let totalCorrect = 0;
  let totalQuestions = 0;

  // Stored order, duplicates included — the summary counts a twice-submitted module twice.
  for (const mid of modulesDone) {
    const module = await db.query.test_modules.findFirst({ where: eq(test_modules.id, mid) });
    if (!module) continue;

    const stored = answerMapOf(answersForModule(allAnswers, mid));
    const qs = await questionsForModule(mid);
    const passages = await passagesForQuestions(qs);

    const questionsOut: TrialReviewQuestion[] = qs.map((q) => {
      const userAns = stored.get(q.id) ?? null;
      // `if user_ans is not None` — no truthiness guard here, unlike every other comparison
      // in this file, so a stored empty answer is really compared against the accepted list
      // and scores correct if "" is one of them.
      const isCorrect = userAns === null ? null : answerMatches(userAns, q.correct_answer);
      totalQuestions += 1;
      if (isCorrect) totalCorrect += 1;
      return {
        id: q.id,
        question_number: q.question_number,
        question_type: dbQuestionTypeToApi[q.question_type as keyof typeof dbQuestionTypeToApi],
        question_text: q.question_text,
        question_image_url: q.question_image_url,
        options: toTrialOptions(q.options),
        correct_answer: correctAnswerList(q.correct_answer),
        explanation: q.explanation,
        user_answer: userAns,
        is_correct: isCorrect,
        domain: q.domain ? dbDomainToApi[q.domain as keyof typeof dbDomainToApi] : null,
        passage: toTrialPassage(q.passage_id === null ? null : passages.get(q.passage_id)),
        section: dbSectionToApi[module.section as keyof typeof dbSectionToApi],
        module_type: dbModuleToApi[module.module as keyof typeof dbModuleToApi],
      };
    });

    modulesOut.push({
      // `mid`, not `module.id` — identical here, but it is what the Python spells.
      module_id: mid,
      section: dbSectionToApi[module.section as keyof typeof dbSectionToApi],
      module_type: dbModuleToApi[module.module as keyof typeof dbModuleToApi],
      // The Python's `else "standard"` is unreachable: difficulty is NOT NULL in the schema.
      difficulty: dbDifficultyToApi[module.difficulty as keyof typeof dbDifficultyToApi],
      questions: questionsOut,
    });
  }

  const sd = scoreDataOf(trial.score_data);
  const out: TrialReviewResponse = {
    guest_name: trial.guest_name,
    guest_surname: trial.guest_surname,
    // `.get` with no default: an unscored row reports null rather than 200/200/400.
    total_score: scoreNumberOrNull(sd, "total_score"),
    rw_score: scoreNumberOrNull(sd, "rw_score"),
    math_score: scoreNumberOrNull(sd, "math_score"),
    modules: modulesOut,
    summary: {
      // Recomputed from this loop, not read out of score_data — so it counts only questions
      // whose module still exists, and it can disagree with /results on the same trial.
      total_correct: totalCorrect,
      total_questions: totalQuestions,
      accuracy: totalQuestions ? pyRound1((totalCorrect / totalQuestions) * 100) : 0.0,
    },
  };
  return c.json(out);
});

/** POST /trial/{token}/claim — attach a finished trial to the signed-in account. */
trialRoutes.post("/:token/claim", activeUser, async (c) => {
  const me = getUser(c);
  const token = c.req.param("token");

  const trial = await getTrial(token);
  if (trial.status !== "completed") throw badRequest("Trial not yet completed");
  // Re-claiming by the same account is allowed and simply rewrites the same user_id.
  if (trial.user_id && trial.user_id !== me.id) {
    throw badRequest("This trial was already claimed by another account");
  }

  await db.update(trial_attempts).set({ user_id: me.id }).where(eq(trial_attempts.token, token));

  // The response is built from the row as it was read BEFORE the update, which is why the
  // fallbacks below (a 200/200/400 floor) can still show up on a completed-but-unscored row.
  const sd = scoreDataOf(trial.score_data);
  const out: TrialClaimResponse = {
    rw_score: scoreNumber(sd, "rw_score", 200),
    math_score: scoreNumber(sd, "math_score", 200),
    total_score: scoreNumber(sd, "total_score", 400),
    accuracy: scoreNumber(sd, "accuracy", 0),
    correct_count: scoreNumber(sd, "total_correct", 0),
    total_questions: scoreNumber(sd, "total_questions", 0),
    message: "Your trial results have been saved to your account!",
  };
  return c.json(out);
});
