/**
 * Port of backend/app/api/v1/endpoints/attempts.py.
 * Route order matters: the literal "" list route is registered before "/:attempt_id".
 */
import { Hono } from "hono";
import { and, count, desc, eq, inArray, ne, sql } from "drizzle-orm";
import {
  AttemptListQuery,
  EmailReportRequest,
  StartTestWithConfigRequest,
  SubmitModuleRequest,
} from "@sat/contracts";
import { db, schema } from "../../db/client";
import { round1 } from "../../lib/numbers";
import {
  dbAttemptStatusToApi,
  dbDifficultyToApi,
  dbDomainToApi,
  dbModuleToApi,
  dbQuestionDifficultyToApi,
  dbSectionToApi,
} from "../../lib/enums";
import { badRequest, forbidden, notFound, serverError } from "../../lib/errors";
import { sendScoreReportHtmlEmail } from "../../lib/scoreReportEmail";
import { iso } from "../../lib/serialize";
import { optionalJsonBody, pathInt, validate } from "../../lib/validation";
import { activeUser, type AuthEnv } from "../../middleware/auth";
import { recordScoreHistory, updateStudentAnalytics } from "../analytics/service";
import { drawUnitQuestions, unitTestAttemptConfig } from "../courses/unitTests";
import { bindAttempt, writeBackScores } from "../mockSessions/service";
import { mockTrialAllowed } from "../promoCodes/rules";
import {
  awardCompletionCoins,
  configOf,
  domainBreakdown,
  domainStats,
  finalScores,
  findAttempt,
  findActiveAttempt,
  findNextModule,
  isAnswerCorrect,
  issueShareToken,
  issueTrialPromo,
  nextDifficultyFor,
  passagesByIds,
  questionsForModule,
  servedQuestions,
  scopeEndsTest,
  scopeOf,
  shareUrl,
  sortModules,
  studentQuestionsForModule,
  trialPromoForAttempt,
  TRIAL_CLAIM_DAYS,
  wasMockSitting,
  toAttemptResponse,
  toStudentQuestion,
} from "./service";

const {
  attempt_answers,
  module_results,
  mock_sessions,
  mock_session_participants,
  test_attempts,
  test_modules,
  tests,
  questions,
} = schema;
const nowIso = () => new Date().toISOString();

/** Python's strftime("%B %d, %Y") — "September 12, 2026", with the day zero-padded. */
function longDate(value: string): string {
  const d = new Date(value);
  const month = d.toLocaleString("en-US", { month: "long", timeZone: "UTC" });
  return `${month} ${String(d.getUTCDate()).padStart(2, "0")}, ${d.getUTCFullYear()}`;
}

export const attemptsRoutes = new Hono<AuthEnv>()

  /**
   * Start an attempt. `test_id` arrives either as a query param (the original contract) or
   * inside the body alongside the config, and an already-running attempt is returned rather
   * than duplicated — that is what lets the exam page resume after a refresh.
   */
  .post("/", activeUser, async (c) => {
    const user = c.get("user");
    const body = await optionalJsonBody(c, StartTestWithConfigRequest);
    const queryId = c.req.query("test_id");
    const testId = body?.test_id ?? (queryId ? Number(queryId) : undefined);
    let config = body?.config ?? null;

    if (!testId || Number.isNaN(testId)) {
      throw badRequest("test_id is required (either as query param or in request body)");
    }

    const test = await db.query.tests.findFirst({
      where: and(eq(tests.id, testId), eq(tests.is_published, true)),
    });
    if (!test) throw notFound("Test not found");

    // A course unit test (courses/unitTests.ts) opens with the lesson it follows and always runs
    // as one module at standard time, whatever the client asked for — so its score is a
    // percentage on the result page and never an SAT score in anyone's aggregates. Set before
    // the resume check below, so a refresh resumes the sitting it started.
    if (test.unit_course_id !== null) config = await unitTestAttemptConfig(user, test);

    // A sitting code is spent once the pupil has handed the paper in. This sits above the resume
    // branch on purpose — otherwise a leftover IN_PROGRESS row from some earlier, differently
    // configured start would hand them straight back into the exam they already sat.
    //
    // Scoped to this pupil's roster rows for this test, never "one attempt per test": an
    // ordinary practice test has no roster rows at all, so `seats` comes back empty and nothing
    // here fires. `live` is the deliberate escape hatch — a pupil who has joined or started but
    // not yet submitted must *always* get back in, because a crash, a refresh or a swapped
    // machine mid-module is not a re-sit.
    //
    // A backfilled legacy sitting never spends. Those are the single `tests.mock_code` values a
    // teacher printed months ago and a class re-uses every revision week; the migration turned
    // each into a sitting, so without this a standing class code would silently become one-shot
    // per pupil. `code = tests.mock_code` is the durable way to tell them apart — mintCode()
    // checks that column precisely so a minted sitting code can never collide with it.
    const seats = await db
      .select({ status: mock_session_participants.status, code: mock_sessions.code })
      .from(mock_session_participants)
      .innerJoin(mock_sessions, eq(mock_sessions.id, mock_session_participants.session_id))
      .where(
        and(eq(mock_session_participants.user_id, user.id), eq(mock_sessions.test_id, testId)),
      );
    const live = seats.some((s) => s.status === "joined" || s.status === "started");
    const spent = seats.some((s) => s.status === "submitted" && s.code !== test.mock_code);
    if (!live && spent) {
      throw forbidden(
        "You have already completed this sitting — open your score report to see your result",
      );
    }

    // Resume only the *same* exam. This used to return any IN_PROGRESS attempt on this test
    // regardless of what was just asked for, so a student who once abandoned a Full Test and
    // later chose "Math Only" was handed the old full attempt and started on Reading & Writing
    // — and one who chose an extended-time accommodation silently sat the exam at 1x.
    // `orderBy` matters too: there is no unique constraint on (user, test, IN_PROGRESS), so an
    // unordered findFirst could hand back a different row for an identical click once an
    // UPDATE had moved one.
    const requestedScope = (config?.scope ?? "full").toLowerCase();
    const requestedMultiplier = config?.time_multiplier ?? 1;
    const requestedModuleId = config?.selected_module_id ?? null;

    const existing = await db.query.test_attempts.findFirst({
      where: and(
        eq(test_attempts.user_id, user.id),
        eq(test_attempts.test_id, testId),
        eq(test_attempts.status, "IN_PROGRESS"),
      ),
      orderBy: desc(test_attempts.started_at),
    });

    if (existing) {
      const prev = configOf(existing);
      // A legacy query-param attempt has domain_breakdown NULL, so configOf returns {} and the
      // defaults below read it as a 1x full test — which is exactly what it is. That keeps the
      // plain start / refresh / resume path, and mobile's always-send-{1.0, full} default,
      // resuming byte for byte.
      const sameExam =
        (prev.scope ?? "full").toLowerCase() === requestedScope &&
        (prev.time_multiplier ?? 1) === requestedMultiplier &&
        (requestedScope !== "single_module" ||
          (prev.selected_module_id ?? null) === requestedModuleId);
      if (sameExam) {
        // Bind here as well as after the insert below. A pupil who joins a sitting, presses
        // Start, then refreshes before answering anything takes this branch every time — bind
        // only in the insert block and that pupil silently never lands on their school's sheet.
        await bindAttempt(user.id, testId, existing.id);
        return c.json(toAttemptResponse(existing, test.title), 201);
      }
      // A mismatch falls through and starts a fresh attempt *beside* the old one. The old row
      // is deliberately left IN_PROGRESS rather than abandoned: it may be live on another
      // device, and findActiveAttempt() (service.ts) looks it up by id and status, so retiring
      // it here would answer that student's next submit with 404 and no way back in.
    }

    // The mock-sitting gate. Off for every test until an admin turns it on, and deliberately
    // placed *below* the resume branch: a pupil whose sitting is closed by a proctor while they
    // are halfway through Module 2 can still refresh and carry on, which is the difference
    // between a controlled exam and a ruined one.
    //
    // Only a seat that is still being sat counts. A `submitted` one never reaches here — the
    // spent-code check above answers it first — and reviewing your own paper does not come
    // through this handler at all; that is GET /attempts/:id/review.
    if (test.requires_mock_session) {
      const [seat] = await db
        .select({ id: mock_session_participants.id })
        .from(mock_session_participants)
        .innerJoin(mock_sessions, eq(mock_sessions.id, mock_session_participants.session_id))
        .where(
          and(
            eq(mock_session_participants.user_id, user.id),
            eq(mock_sessions.test_id, testId),
            inArray(mock_session_participants.status, ["joined", "started"]),
          ),
        )
        .limit(1);
      if (!seat) {
        throw forbidden("This test is only open to a mock sitting — enter your sitting code first");
      }
    }

    const allModules = await db.select().from(test_modules).where(eq(test_modules.test_id, testId));

    let available = allModules;
    if (config) {
      const scope = (config.scope ?? "full").toLowerCase();
      if (scope === "rw_only") available = allModules.filter((m) => m.section === "READING_WRITING");
      else if (scope === "math_only") available = allModules.filter((m) => m.section === "MATH");
      // The id test is inside the branch, not in its guard: `single_module` with a null id used
      // to fall through with every module still available and start on Reading & Writing.
      else if (scope === "single_module") {
        if (!config.selected_module_id) throw badRequest("Selected module not found in this test");
        available = allModules.filter((m) => m.id === config.selected_module_id);
        if (available.length === 0) throw badRequest("Selected module not found in this test");
      }
    }
    if (available.length === 0) throw badRequest("No modules available for the selected scope");

    const sorted = sortModules(available);
    const first = sorted[0]!;
    // A unit test that serves part of its pool draws this sitting's questions now, once: the
    // ids ride in _config, so current-module, submit and review all see the same paper.
    const questionIds = test.unit_course_id !== null ? await drawUnitQuestions(test, first.id) : null;

    const [attempt] = await db
      .insert(test_attempts)
      .values({
        user_id: user.id,
        test_id: testId,
        status: "IN_PROGRESS",
        started_at: nowIso(),
        current_module_id: first.id,
        current_question_number: 1,
        domain_breakdown: config
          ? {
              _config: {
                time_multiplier: config.time_multiplier,
                scope: config.scope,
                selected_module_id: config.selected_module_id,
                filtered_module_ids: sorted.map((m) => m.id),
                ...(questionIds ? { question_ids: questionIds } : {}),
              },
            }
          : null,
      })
      .returning();

    await bindAttempt(user.id, testId, attempt!.id);
    return c.json(toAttemptResponse(attempt!, test.title), 201);
  })

  .get("/", activeUser, validate("query", AttemptListQuery), async (c) => {
    const user = c.get("user");
    const { page, page_size, status_filter } = c.req.valid("query");
    const where = status_filter
      ? and(eq(test_attempts.user_id, user.id), eq(test_attempts.status, status_filter.toUpperCase() as never))
      : eq(test_attempts.user_id, user.id);

    const totalRows = await db.select({ value: count() }).from(test_attempts).where(where);
    const total = totalRows[0]?.value ?? 0;

    const rows = await db
      .select({ attempt: test_attempts, title: tests.title })
      .from(test_attempts)
      .innerJoin(tests, eq(tests.id, test_attempts.test_id))
      .where(where)
      .orderBy(desc(test_attempts.started_at))
      .offset((page - 1) * page_size)
      .limit(page_size);

    const ids = rows.map((r) => r.attempt.id);
    const results = ids.length
      ? await db.select().from(module_results).where(inArray(module_results.attempt_id, ids))
      : [];

    const items = rows.map(({ attempt, title }) =>
      toAttemptResponse(attempt, title, {
        total_score: attempt.total_score,
        time_spent_seconds: results
          .filter((r) => r.attempt_id === attempt.id)
          .reduce((sum, r) => sum + (r.time_spent_seconds ?? 0), 0),
        scope: scopeOf(attempt),
      }),
    );

    return c.json({
      items,
      total,
      page,
      page_size,
      total_pages: Math.floor((total + page_size - 1) / page_size),
    });
  })

  .get("/:attempt_id", activeUser, async (c) => {
    const user = c.get("user");
    const attempt = await findAttempt(pathInt(c, "attempt_id"), user.id);
    if (!attempt) throw notFound("Attempt not found");

    const test = await db.query.tests.findFirst({ where: eq(tests.id, attempt.test_id) });
    // Ordered, because the breakdown below is a dict keyed by domain and a dict remembers the
    // order its keys first appeared. FastAPI walks TestAttempt.answers, which has no order_by,
    // so its breakdown follows Postgres' physical row order — and an UPDATE (re-submitting a
    // module) can move a row. The order is therefore not contract; insertion order is the one
    // reproducible choice, and the parity harness sorts the list before comparing.
    const answers = await db
      .select()
      .from(attempt_answers)
      .where(eq(attempt_answers.attempt_id, attempt.id))
      .orderBy(attempt_answers.id);

    // The domain breakdown is only meaningful once the whole test has been scored. The
    // arithmetic lives in the service because the parent's page (modules/attempts/shared.ts)
    // runs the same sums over the same rows, and the two tables must never disagree.
    const breakdown = attempt.status === "COMPLETED" ? await domainBreakdown(answers) : null;

    const results = await db
      .select()
      .from(module_results)
      .where(eq(module_results.attempt_id, attempt.id))
      .orderBy(module_results.id); // TestAttempt.module_results has no order_by either
    const modules = results.length
      ? await db.select().from(test_modules).where(inArray(test_modules.id, results.map((r) => r.module_id)))
      : [];
    const moduleById = new Map(modules.map((m) => [m.id, m]));

    /**
     * The free trial a real mock sitting earns, minted here on the first read rather than at
     * submit time. Nothing about a promotion belongs on the exam path: three hundred pupils
     * hand in their last module inside the same half-minute, and an INSERT that none of their
     * scores depend on is not something they should be waiting behind. The results page is the
     * only surface that shows the code, so the first read of the result is also the earliest
     * moment anybody needs it to exist.
     *
     * Three conditions before minting, and the last two are the interesting ones. The recency
     * window stops this from retroactively handing a code to every sitting in the platform's
     * history the first time somebody reopens an old score report — it can only mint for a
     * result that is still inside the claim window anyway. And `wasMockSitting` is the rule the
     * user asked for: a paper sat under a code a school handed out, not merely a test carrying
     * the is_mock flag, which any pupil can start from the dashboard whenever they like.
     */
    /**
     * Gated on preview mode, and gated *before the mint*, not just before the render. A pupil
     * outside the preview must not have a code created for them at all: a code that exists but
     * is never shown is a row that will surprise somebody later, and minting on read means the
     * first person to open the report decides. So the whole block is skipped, and the day the
     * feature is released by adding "trial-promo" to PREVIEW_OPEN, their next read mints it.
     */
    /**
     * Was this a paper sat under a code a school handed out? Asked once, because two features
     * below need the answer and it is a round trip.
     *
     * Deliberately not the client's own isMockTest signal and deliberately not tests.is_mock:
     * the first is set to false by an error arm, so a rate-limited request would make a genuine
     * sitting look like practice and the Share button would vanish; the second is an admin
     * label anyone can start from the dashboard. wasMockSitting is the definition the user
     * asked for - "after code".
     */
    const isSitting = attempt.status === "COMPLETED" && (await wasMockSitting(attempt.id));

    /**
     * The link the pupil sends home, minted on this read rather than at submit time - see
     * issueShareToken. It has its own `if` rather than riding inside the trial block below,
     * because that block is gated on the admin's free-week rule and on the pupil not having
     * spent their free week: folded in there, this would mint nothing while the rule is Off and
     * nothing at all for a pupil who had already taken their trial.
     */
    let shareToken = attempt.share_token;
    if (isSitting && !shareToken) {
      try {
        shareToken = await issueShareToken(attempt.id);
      } catch (error) {
        // A pupil reading their score is not the person who should find out the mint failed.
        // No Share button this time; the next read tries again.
        console.error("share token mint failed for attempt", attempt.id, error);
      }
    }
    const shareLive = !!shareToken && !attempt.share_revoked_at;

    /**
     * The free week for a finished mock — Rule 1 on /admin/promo-codes. A code already minted is
     * always read back, whatever the rule says now: switching the rule Off stops new codes, it
     * does not take away the ones pupils were already shown. Minting a new one asks the rule,
     * which the testers pass whatever the switch says (promoCodes/rules.ts). The rule is read
     * last, so a pupil who could never be minted a code costs no settings read.
     */
    let trialPromo = await trialPromoForAttempt(user.id, attempt.id);
    if (
      !trialPromo &&
      // The free week is once per pupil (promoCodes/routes.ts, /activate-trial), so a pupil who
      // has taken theirs gets no further codes minted. A banner offering something the server is
      // bound to refuse is worse than no banner. `user` is the row auth.ts already read.
      !user.trial_redeemed_at &&
      attempt.completed_at &&
      Date.now() - new Date(attempt.completed_at).getTime() < TRIAL_CLAIM_DAYS * 86_400_000 &&
      isSitting &&
      (await mockTrialAllowed(c))
    ) {
      try {
        trialPromo = await issueTrialPromo(user.id, attempt.id, new Date().toISOString());
      } catch (error) {
        // A pupil reading their score is not the person who should find out the promo table is
        // unhappy. The banner is absent, the report is intact, and the next read tries again.
        console.error("trial promo issue failed for attempt", attempt.id, error);
      }
    }

    /**
     * And hide the codes minted before the week was taken.
     *
     * The gate above stops new ones; it cannot un-mint the twelve a tester already holds from
     * earlier sittings. Those sit unspent and unexpired, and every old results page would go on
     * showing an Activate button that /activate-trial now answers with a 400. `trial_promo` is
     * nullable on the wire (contracts/attempts.ts), so this needs no contract change and mobile —
     * which reads neither the field nor the route — is untouched.
     *
     * The code they actually spent still shows, with its activated_at set, because that one is a
     * record of what happened rather than an offer.
     */
    if (trialPromo && user.trial_redeemed_at && !trialPromo.activated_at) trialPromo = null;

    return c.json({
      ...toAttemptResponse(attempt, test?.title ?? ""),
      reading_writing_raw_score: attempt.reading_writing_raw_score,
      math_raw_score: attempt.math_raw_score,
      reading_writing_scaled_score: attempt.reading_writing_scaled_score,
      math_scaled_score: attempt.math_scaled_score,
      total_score: attempt.total_score,
      percentile: attempt.percentile,
      domain_breakdown: breakdown,
      module_results: results.flatMap((r) => {
        const module = moduleById.get(r.module_id);
        if (!module) return [];
        return [{
          module_id: r.module_id,
          section: dbSectionToApi[module.section as keyof typeof dbSectionToApi],
          module_type: dbModuleToApi[module.module as keyof typeof dbModuleToApi],
          correct_count: r.correct_count,
          total_count: r.total_count,
          time_spent_seconds: r.time_spent_seconds,
          next_module_difficulty: r.next_module_difficulty
            ? dbDifficultyToApi[r.next_module_difficulty as keyof typeof dbDifficultyToApi]
            : null,
        }];
      }),
      scope: scopeOf(attempt),
      trial_promo: trialPromo,
      /**
       * Null on a practice test, on an unfinished paper, and on a link the pupil switched off.
       * The client shows its Share card on exactly this field being non-null, so the server is
       * the single thing that decides whether a sitting is shareable.
       */
      share_url: shareLive ? shareUrl(shareToken!) : null,
      share_revoked: !!attempt.share_revoked_at,
    });
  })

  /**
   * Switch the parent's link off. The row keeps its token so the /s lookup keeps finding it
   * and keeps refusing it - deleting the token would free it to be minted for somebody else.
   */
  .post("/:attempt_id/share/revoke", activeUser, async (c) => {
    const user = c.get("user");
    const attempt = await findAttempt(pathInt(c, "attempt_id"), user.id);
    if (!attempt) throw notFound("Attempt not found");
    await db
      .update(test_attempts)
      .set({ share_revoked_at: new Date().toISOString() })
      .where(eq(test_attempts.id, attempt.id));
    return c.json({ share_url: null, share_revoked: true });
  })

  /**
   * Switch it back on - with a *new* token, which is the whole point. Re-enabling must not
   * resurrect the link already sitting in somebody's SMS inbox; a pupil who turned sharing off
   * because the wrong person had the link would otherwise be handing it back to them.
   */
  .post("/:attempt_id/share/enable", activeUser, async (c) => {
    const user = c.get("user");
    const attempt = await findAttempt(pathInt(c, "attempt_id"), user.id);
    if (!attempt) throw notFound("Attempt not found");
    if (attempt.status !== "COMPLETED" || !(await wasMockSitting(attempt.id))) {
      throw badRequest("This attempt has no shareable result");
    }
    // Clearing the token first is what makes issueShareToken mint a fresh one: its conditional
    // UPDATE only fires on a row whose share_token IS NULL.
    await db
      .update(test_attempts)
      .set({ share_token: null, share_revoked_at: null })
      .where(eq(test_attempts.id, attempt.id));
    const token = await issueShareToken(attempt.id);
    return c.json({ share_url: shareUrl(token), share_revoked: false });
  })

  .get("/:attempt_id/current-module", activeUser, async (c) => {
    const user = c.get("user");
    const attempt = await findActiveAttempt(pathInt(c, "attempt_id"), user.id);
    if (!attempt) throw notFound("Active attempt not found");
    if (!attempt.current_module_id) throw badRequest("No current module set");

    const module = await db.query.test_modules.findFirst({
      where: eq(test_modules.id, attempt.current_module_id),
    });
    if (!module) throw notFound("Module not found");

    const qs = servedQuestions(attempt, await studentQuestionsForModule(module.id));
    const passageMap = await passagesByIds(qs.map((q) => q.passage_id).filter((id): id is number => id !== null));

    // A time multiplier is how the extended-time accommodation is expressed; Python truncates
    // toward zero with int(), so 32 × 1.5 is 48 and 32 × 1.49 is 47.
    const multiplier = configOf(attempt).time_multiplier ?? 1.0;

    return c.json({
      id: module.id,
      test_id: module.test_id,
      section: dbSectionToApi[module.section as keyof typeof dbSectionToApi],
      module: dbModuleToApi[module.module as keyof typeof dbModuleToApi],
      difficulty: dbDifficultyToApi[module.difficulty as keyof typeof dbDifficultyToApi],
      time_limit_minutes: Math.trunc(module.time_limit_minutes * multiplier),
      order_index: module.order_index,
      explanation_video_url: module.explanation_video_url,
      created_at: iso(module.created_at),
      updated_at: iso(module.updated_at),
      question_count: qs.length,
      questions: qs.map((q) => toStudentQuestion(q, q.passage_id ? passageMap.get(q.passage_id) ?? null : null)),
    });
  })

  /**
   * Submit a module: score it, record it, and decide where the student goes next. This is the
   * one endpoint that must never half-succeed, so the whole thing runs in a transaction — a
   * module scored but not advanced would strand the attempt on a module it already answered.
   */
  .post("/:attempt_id/submit-module", activeUser, validate("json", SubmitModuleRequest), async (c) => {
    const user = c.get("user");
    const attemptId = pathInt(c, "attempt_id");
    const data = c.req.valid("json");

    const attempt = await findActiveAttempt(attemptId, user.id);
    if (!attempt) throw notFound("Active attempt not found");

    // Idempotency: the exam page retries on a flaky connection, and a second submit must not
    // double-count answers. An existing module_result means the first one landed.
    const existing = await db.query.module_results.findFirst({
      where: and(eq(module_results.attempt_id, attemptId), eq(module_results.module_id, data.module_id)),
    });
    if (existing) {
      const info = await db.query.test_modules.findFirst({ where: eq(test_modules.id, data.module_id) });
      return c.json({
        status: dbAttemptStatusToApi[attempt.status as keyof typeof dbAttemptStatusToApi],
        module_score: { correct: existing.correct_count, total: existing.total_count },
        section: info ? dbSectionToApi[info.section as keyof typeof dbSectionToApi] : "",
        module_type: info ? dbModuleToApi[info.module as keyof typeof dbModuleToApi] : "",
        domain_breakdown: [],
        question_results: [],
        next_module_id: attempt.current_module_id,
        test_completed: attempt.status === "COMPLETED",
        total_score: attempt.total_score,
      });
    }

    if (data.module_id !== attempt.current_module_id) {
      throw badRequest("Module does not match current module");
    }

    const module = await db.query.test_modules.findFirst({ where: eq(test_modules.id, data.module_id) });
    if (!module) throw notFound("Module not found");

    const moduleQuestions = servedQuestions(attempt, await questionsForModule(module.id));
    const questionMap = new Map(moduleQuestions.map((q) => [q.id, q]));
    const totalCount = moduleQuestions.length;

    const scored = data.answers.flatMap((a) => {
      const question = questionMap.get(a.question_id);
      return question ? [{ ...a, question, correct: isAnswerCorrect(question, a.answer) }] : [];
    });
    const correctCount = scored.filter((a) => a.correct).length;

    const scope = scopeOf(attempt);
    // Only Module 1 chooses a difficulty; Module 2 has nothing after it to adapt.
    const nextDifficulty = module.module === "MODULE_1" ? nextDifficultyFor(correctCount, totalCount) : null;

    const now = nowIso();

    const result = await db.transaction(async (tx) => {
      // One statement, not one per answer. These rows are unique to this pupil, so there is no
      // contention to win here — it is purely the round trips, and a module is 27 of them.
      if (scored.length > 0) {
        await tx.insert(attempt_answers).values(
          scored.map((a) => ({
            attempt_id: attemptId,
            question_id: a.question_id,
            answer: a.answer ?? null,
            is_correct: a.correct,
            time_spent_seconds: a.time_spent_seconds ?? null,
            is_flagged: a.is_flagged,
            created_at: now,
            updated_at: now,
          })),
        );
      }

      await tx.insert(module_results).values({
        attempt_id: attemptId,
        module_id: data.module_id,
        correct_count: correctCount,
        total_count: totalCount,
        time_spent_seconds: data.time_spent_seconds,
        next_module_difficulty: nextDifficulty,
        completed_at: now,
        created_at: now,
        updated_at: now,
      });

      const nextModule = scopeEndsTest(scope, module)
        ? null
        : await findNextModule(tx, attempt.test_id, module, nextDifficulty ?? "STANDARD");

      if (nextModule) {
        await tx
          .update(test_attempts)
          .set({ current_module_id: nextModule.id, current_question_number: 1, updated_at: now })
          .where(eq(test_attempts.id, attemptId));
        return { completed: false, total_score: attempt.total_score, next_module_id: nextModule.id };
      }

      const allResults = await tx.select().from(module_results).where(eq(module_results.attempt_id, attemptId));
      const allModules = await tx.select().from(test_modules).where(eq(test_modules.test_id, attempt.test_id));
      const scores = finalScores(allResults, allModules, scope);

      await tx
        .update(test_attempts)
        .set({
          status: "COMPLETED",
          completed_at: now,
          current_module_id: null,
          updated_at: now,
          ...scores,
        })
        .where(eq(test_attempts.id, attemptId));

      await awardCompletionCoins(tx, user.id);

      // Copy the finished scores onto the mock-sitting roster, inside this transaction, so a
      // printed report can never disagree with the score the pupil was shown — and so the
      // report survives that pupil later deleting their own attempt. It matches zero rows for
      // the overwhelming majority of attempts, which are not sittings at all; that is what
      // ix_mock_session_participants_attempt_id is for.
      //
      // Bind again first. The binding made when they pressed Start can have drifted — a second
      // start with a different config moves it — and the write-back below is keyed on
      // attempt_id, so a drifted row would print this pupil as a blank no-show however well they
      // did. Binding at the finish makes it first-finish-wins: whichever attempt they actually
      // hand in claims the seat, and a `submitted` row is never re-bindable, so a filed score
      // cannot be stolen by a later one.
      await bindAttempt(user.id, attempt.test_id, attemptId, tx);
      const bound = await writeBackScores(
        tx,
        attemptId,
        {
          rw: scores.reading_writing_scaled_score,
          math: scores.math_scaled_score,
          total: scores.total_score,
        },
        now,
      );

      // The code is now spent, so the pupil's other half-finished attempts on this paper must
      // not survive as a back door: /exam/:id resumes by attempt id alone and never consults the
      // roster, so a leftover IN_PROGRESS row would reappear under "Continue where you left off"
      // and hand them the paper they just sat. Guarded on `bound`, so an ordinary practice test
      // — which owns no roster row — never has a paused attempt retired out from under it.
      if (bound > 0) {
        await tx
          .update(test_attempts)
          .set({ status: "ABANDONED", completed_at: now, updated_at: now })
          .where(
            and(
              eq(test_attempts.user_id, user.id),
              eq(test_attempts.test_id, attempt.test_id),
              eq(test_attempts.status, "IN_PROGRESS"),
              ne(test_attempts.id, attemptId),
            ),
          );
      }
      return { completed: true, total_score: scores.total_score, next_module_id: null, scores };
    });

    /**
     * The question counters are bumped here, after the commit, rather than inside it.
     *
     * They are the only cross-pupil write anywhere on the exam path. Every pupil in a sitting
     * answers the same ~27 question rows, so incrementing them inside the transaction took a
     * row-exclusive lock on shared rows and held it until commit: three hundred submits did not
     * run slowly, they ran one after another. Worse, a transaction reserves a pool connection
     * for its whole life, so a handful of submits waiting on each other exhausted the pool and
     * every other query in the process — including the per-request user lookup — queued behind
     * them.
     *
     * Nothing reads these two columns but the admin analytics "hardest questions" list and the
     * admin question list. They are a global popularity statistic: not part of scoring, absent
     * from every school report, and meaningless for a single pupil. So the trade is that a
     * process killed between the commit and this statement under-counts a few of them, and that
     * is a price worth paying for not serialising an exam hall.
     *
     * One statement, deliberately. Splitting it by correctness into two updates deadlocks: a
     * pupil right on {1,3} and wrong on {2,4} locks 1 and 3 and then waits for 2 and 4, while a
     * pupil with the opposite paper holds 2 and 4 and waits for 1 and 3. With three hundred
     * papers in a room that is not a corner case. One statement makes one pass, in one order,
     * and cannot cycle. The ids are bound as scalars rather than as an array because postgres.js
     * types a bound array from its first element — see middleware/traffic.ts:249-252.
     */
    if (scored.length > 0) {
      const correctIds = scored.filter((a) => a.correct).map((a) => a.question_id);
      try {
        await db
          .update(questions)
          .set({
            times_answered: sql`${questions.times_answered} + 1`,
            times_correct: correctIds.length
              ? sql`${questions.times_correct} + CASE WHEN ${inArray(questions.id, correctIds)} THEN 1 ELSE 0 END`
              : questions.times_correct,
            updated_at: now,
          })
          .where(
            inArray(
              questions.id,
              scored.map((a) => a.question_id),
            ),
          );
      } catch (error) {
        // Outside the transaction it can fail on its own now, and a statistic must never fail a
        // submission that has already committed — the same reasoning, and the same handling, as
        // the analytics block below.
        console.error("question counter update failed after attempt", attemptId, error);
      }
    }

    if (result.completed) {
      // Analytics is a derived cache, so a failure here must not fail the submission the
      // student just made — Python swallows it the same way.
      try {
        // A unit test is not an SAT score: it stays out of the score history and its chart.
        const owner = await db.query.tests.findFirst({
          where: eq(tests.id, attempt.test_id),
          columns: { unit_course_id: true },
        });
        if (owner?.unit_course_id == null) {
          await recordScoreHistory({
            id: attemptId,
            user_id: user.id,
            total_score: result.total_score,
            reading_writing_scaled_score: result.scores!.reading_writing_scaled_score,
            math_scaled_score: result.scores!.math_scaled_score,
          });
        }
        await updateStudentAnalytics(user.id);
      } catch (error) {
        console.error("analytics update failed after attempt", attemptId, error);
      }
    }

    const { breakdown, questionResults } = domainStats(data.answers, questionMap);

    return c.json({
      status: result.completed ? "completed" : "in_progress",
      module_score: { correct: correctCount, total: totalCount },
      section: dbSectionToApi[module.section as keyof typeof dbSectionToApi],
      module_type: dbModuleToApi[module.module as keyof typeof dbModuleToApi],
      domain_breakdown: breakdown,
      question_results: questionResults,
      next_module_id: result.next_module_id,
      test_completed: result.completed,
      total_score: result.total_score,
    });
  })

  .post("/:attempt_id/abandon", activeUser, async (c) => {
    const user = c.get("user");
    const attemptId = pathInt(c, "attempt_id");
    const attempt = await findActiveAttempt(attemptId, user.id);
    if (!attempt) throw notFound("Active attempt not found");

    const now = nowIso();
    await db
      .update(test_attempts)
      .set({ status: "ABANDONED", completed_at: now, updated_at: now })
      .where(eq(test_attempts.id, attemptId));

    return c.json({ message: "Attempt abandoned" });
  })

  /**
   * The full post-mortem: every question of every module the student actually sat, with the
   * correct answer and explanation attached. Only modules that produced a module_result are
   * included — the adaptive branch not taken was never seen and must not appear here.
   */
  .get("/:attempt_id/review", activeUser, async (c) => {
    const user = c.get("user");
    const attempt = await findAttempt(pathInt(c, "attempt_id"), user.id);
    if (!attempt) throw notFound("Attempt not found");
    if (attempt.status !== "COMPLETED" && attempt.status !== "ABANDONED") {
      throw badRequest("Can only review completed or abandoned attempts");
    }

    const test = await db.query.tests.findFirst({ where: eq(tests.id, attempt.test_id) });
    const answers = await db.select().from(attempt_answers).where(eq(attempt_answers.attempt_id, attempt.id));
    const answerByQuestion = new Map(answers.map((a) => [a.question_id, a]));

    const results = await db.select().from(module_results).where(eq(module_results.attempt_id, attempt.id));
    const usedIds = results.map((r) => r.module_id);
    const used = usedIds.length
      ? sortModules(await db.select().from(test_modules).where(inArray(test_modules.id, usedIds)))
      : [];

    let totalCorrect = 0;
    let totalQuestions = 0;
    const stats = new Map<string, { correct: number; total: number }>();
    const modules = [];

    for (const module of used) {
      const qs = servedQuestions(attempt, await questionsForModule(module.id));
      const passageMap = await passagesByIds(qs.map((q) => q.passage_id).filter((id): id is number => id !== null));
      const review = qs.map((q) => {
        const answer = answerByQuestion.get(q.id);
        // null, not false: a question the student never reached is unanswered, not wrong.
        const isCorrect = answer ? answer.is_correct : null;
        totalQuestions += 1;
        if (isCorrect) totalCorrect += 1;

        if (q.domain) {
          const key = dbDomainToApi[q.domain as keyof typeof dbDomainToApi];
          const entry = stats.get(key) ?? { correct: 0, total: 0 };
          entry.total += 1;
          if (isCorrect) entry.correct += 1;
          stats.set(key, entry);
        }

        return {
          ...toStudentQuestion(q, q.passage_id ? passageMap.get(q.passage_id) ?? null : null),
          correct_answer: q.correct_answer,
          explanation: q.explanation,
          explanation_image_url: q.explanation_image_url,
          explanation_video_url: q.explanation_video_url,
          explanation_video_start_seconds: q.explanation_video_start_seconds,
          user_answer: answer?.answer ?? null,
          is_correct: isCorrect,
          domain: q.domain ? dbDomainToApi[q.domain as keyof typeof dbDomainToApi] : null,
          difficulty: q.difficulty ? dbQuestionDifficultyToApi[q.difficulty as keyof typeof dbQuestionDifficultyToApi] : null,
          time_spent_seconds: answer?.time_spent_seconds ?? null,
        };
      });

      modules.push({
        module_id: module.id,
        section: dbSectionToApi[module.section as keyof typeof dbSectionToApi],
        module_type: dbModuleToApi[module.module as keyof typeof dbModuleToApi],
        difficulty: dbDifficultyToApi[module.difficulty as keyof typeof dbDifficultyToApi],
        explanation_video_url: module.explanation_video_url,
        questions: review,
      });
    }

    const byDomain: Record<string, { correct: number; total: number; accuracy: number }> = {};
    for (const [domain, s] of stats) {
      byDomain[domain] = {
        correct: s.correct,
        total: s.total,
        accuracy: round1(s.total > 0 ? (s.correct / s.total) * 100 : 0),
      };
    }

    return c.json({
      attempt_id: attempt.id,
      test_id: attempt.test_id,
      test_title: test?.title ?? "",
      status: dbAttemptStatusToApi[attempt.status as keyof typeof dbAttemptStatusToApi],
      started_at: iso(attempt.started_at),
      completed_at: iso(attempt.completed_at),
      total_score: attempt.total_score,
      reading_writing_scaled_score: attempt.reading_writing_scaled_score,
      math_scaled_score: attempt.math_scaled_score,
      modules,
      summary: {
        total_correct: totalCorrect,
        total_questions: totalQuestions,
        accuracy: round1(totalQuestions > 0 ? (totalCorrect / totalQuestions) * 100 : 0),
        by_domain: byDomain,
      },
    });
  })

  /**
   * The frontend builds its own practice run from the returned ids; nothing is created here
   * despite the POST. Kept as-is so the existing React and mobile clients keep working.
   */
  .post("/:attempt_id/practice-wrong", activeUser, async (c) => {
    const user = c.get("user");
    const attemptId = pathInt(c, "attempt_id");
    const attempt = await findAttempt(attemptId, user.id);
    if (!attempt || attempt.status !== "COMPLETED") throw notFound("Completed attempt not found");

    const wrong = await db
      .select({ question_id: attempt_answers.question_id })
      .from(attempt_answers)
      .where(and(eq(attempt_answers.attempt_id, attemptId), eq(attempt_answers.is_correct, false)))
      // TestAttempt.answers has no order_by, so FastAPI's order is whatever Postgres returns.
      // Insertion order is the order the student met the questions — the only sane contract.
      .orderBy(attempt_answers.id);
    if (wrong.length === 0) throw badRequest("No wrong answers to practice");

    const ids = wrong.map((w) => w.question_id);
    return c.json({
      original_attempt_id: attemptId,
      wrong_question_ids: ids,
      question_count: ids.length,
      message: `Found ${ids.length} questions to practice`,
    });
  })

  .delete("/:attempt_id", activeUser, async (c) => {
    const user = c.get("user");
    const attemptId = pathInt(c, "attempt_id");
    const attempt = await findAttempt(attemptId, user.id);
    if (!attempt) throw notFound("Attempt not found");

    // answers, module_results and score_history all cascade from the FK.
    await db.delete(test_attempts).where(eq(test_attempts.id, attemptId));
    return c.json({ message: "Attempt deleted successfully" });
  })

  /**
   * Mail the score report. The address is always the account's own — the request body may
   * carry an `email` override, but honouring it would turn the endpoint into an open relay.
   */
  .post("/:attempt_id/report/email", activeUser, validate("json", EmailReportRequest), async (c) => {
    const user = c.get("user");
    const attemptId = pathInt(c, "attempt_id");
    const attempt = await findAttempt(attemptId, user.id);
    if (!attempt || attempt.status !== "COMPLETED") throw notFound("Completed attempt not found");

    const test = await db.query.tests.findFirst({ where: eq(tests.id, attempt.test_id) });
    const breakdown = attempt.domain_breakdown as Record<string, { correct?: number; total?: number }> | null;
    const domain_breakdown = breakdown
      ? Object.entries(breakdown).map(([domain, s]) => ({
          domain,
          correct: s?.correct ?? 0,
          total: s?.total ?? 0,
        }))
      : [];

    try {
      await sendScoreReportHtmlEmail({
        to: user.email,
        student_name: user.full_name || user.email,
        test_title: test?.title ?? `Test #${attempt.test_id}`,
        completed_at: attempt.completed_at ? longDate(attempt.completed_at) : "",
        total_score: attempt.total_score,
        rw_score: attempt.reading_writing_scaled_score,
        math_score: attempt.math_scaled_score,
        percentile: attempt.percentile,
        domain_breakdown,
      });
    } catch (error) {
      throw serverError(`Failed to send email: ${error instanceof Error ? error.message : String(error)}`);
    }

    return c.json({ message: `Report sent to ${user.email}` });
  });
