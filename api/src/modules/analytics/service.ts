/**
 * Port of backend/app/services/analytics_service.py.
 *
 * Everything here is a *derived* cache: student_analytics holds numbers that could always be
 * recomputed from attempts and answers. It exists because the dashboard would otherwise run
 * half a dozen aggregates on every page load. Recalculation is triggered by the events that
 * can change the numbers — finishing a test, finishing a drill — not on a schedule.
 */
import { and, count, countDistinct, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import type { DashboardScorePoint, DashboardStats, StudentAnalyticsRow } from "@sat/contracts";
import { db, schema } from "../../db/client";
import { dbDomainToApi } from "../../lib/enums";
import { pyIsoformat } from "../../lib/serialize";

const {
  attempt_answers,
  drill_attempts,
  questions,
  score_history,
  student_analytics,
  study_sessions,
  test_attempts,
} = schema;

const nowIso = () => new Date().toISOString();

export interface DomainStat {
  count: number;
  correct: number;
  accuracy: number;
}

/** A completed attempt counts toward the aggregates only if it was a full-length test. */
function isFullScope(domain_breakdown: unknown): boolean {
  if (!domain_breakdown || typeof domain_breakdown !== "object") return true;
  const config = (domain_breakdown as Record<string, unknown>)._config;
  if (!config || typeof config !== "object") return true;
  return ((config as Record<string, unknown>).scope ?? "full") === "full";
}

/** Fold the domain_breakdown blobs of the 50 most recent drills into `stats`, in place. */
async function mergeDrillDomains(userId: number, stats: Record<string, DomainStat>): Promise<void> {
  const drills = await db
    .select({ domain_breakdown: drill_attempts.domain_breakdown })
    .from(drill_attempts)
    .where(eq(drill_attempts.user_id, userId))
    .orderBy(desc(drill_attempts.completed_at))
    .limit(50);

  for (const drill of drills) {
    const rows = Array.isArray(drill.domain_breakdown) ? drill.domain_breakdown : [];
    for (const row of rows as Record<string, unknown>[]) {
      const domain = typeof row.domain === "string" ? row.domain : "";
      if (!domain) continue;
      const entry = (stats[domain] ??= { count: 0, correct: 0, accuracy: 0 });
      entry.count += Number(row.total ?? 0);
      entry.correct += Number(row.correct ?? 0);
    }
  }
}

/** accuracy is a ratio in 0..1 here, not a percentage — the UI multiplies. */
function recomputeAccuracy(stats: Record<string, DomainStat>): void {
  for (const entry of Object.values(stats)) {
    if (entry.count > 0) entry.accuracy = entry.correct / entry.count;
  }
}

/** Domains sorted worst-accuracy-first, which is how weak/strong lists are sliced off. */
function byAccuracy<T extends { accuracy?: number }>(stats: Record<string, T>): [string, T][] {
  return Object.entries(stats).sort((a, b) => (a[1].accuracy ?? 0) - (b[1].accuracy ?? 0));
}

async function domainPerformance(userId: number, attemptIds: number[]): Promise<Record<string, DomainStat>> {
  if (attemptIds.length === 0) return {};
  const rows = await db
    .select({
      domain: questions.domain,
      total: count(attempt_answers.id),
      correct: sql<number>`sum(case when ${attempt_answers.is_correct} then 1 else 0 end)`,
    })
    .from(questions)
    .innerJoin(attempt_answers, eq(attempt_answers.question_id, questions.id))
    .innerJoin(test_attempts, eq(test_attempts.id, attempt_answers.attempt_id))
    .where(
      and(
        eq(test_attempts.user_id, userId),
        isNotNull(questions.domain),
        inArray(test_attempts.id, attemptIds),
      ),
    )
    .groupBy(questions.domain);

  const stats: Record<string, DomainStat> = {};
  for (const row of rows) {
    if (!row.domain) continue;
    const key = dbDomainToApi[row.domain as keyof typeof dbDomainToApi];
    const correct = Number(row.correct ?? 0);
    stats[key] = { count: row.total, correct, accuracy: row.total > 0 ? correct / row.total : 0 };
  }
  return stats;
}

async function skillPerformance(userId: number, attemptIds: number[]): Promise<Record<string, DomainStat>> {
  if (attemptIds.length === 0) return {};
  const rows = await db
    .select({ skill_tags: questions.skill_tags, is_correct: attempt_answers.is_correct })
    .from(questions)
    .innerJoin(attempt_answers, eq(attempt_answers.question_id, questions.id))
    .innerJoin(test_attempts, eq(test_attempts.id, attempt_answers.attempt_id))
    .where(
      and(
        eq(test_attempts.user_id, userId),
        isNotNull(questions.skill_tags),
        inArray(test_attempts.id, attemptIds),
      ),
    );

  const stats: Record<string, DomainStat> = {};
  for (const row of rows) {
    const tags = Array.isArray(row.skill_tags) ? (row.skill_tags as string[]) : [];
    for (const skill of tags) {
      const entry = (stats[skill] ??= { count: 0, correct: 0, accuracy: 0 });
      entry.count += 1;
      if (row.is_correct) entry.correct += 1;
    }
  }
  recomputeAccuracy(stats);
  return stats;
}

/**
 * Consecutive days with a study session, counting back from today. Yesterday still counts
 * (you have not lost the streak until a whole day passes without studying), anything older
 * breaks it.
 */
async function currentStreak(userId: number): Promise<number> {
  const rows = await db
    .selectDistinct({ day: sql<string>`date(${study_sessions.started_at})` })
    .from(study_sessions)
    .where(eq(study_sessions.user_id, userId))
    .orderBy(sql`date(${study_sessions.started_at}) desc`);

  const days = rows.map((r) => r.day);
  if (days.length === 0) return 0;

  const DAY = 86_400_000;
  const asUtc = (day: string) => Date.parse(`${day}T00:00:00Z`);
  const today = asUtc(new Date().toISOString().slice(0, 10));
  if (asUtc(days[0]!) < today - DAY) return 0;

  let streak = 1;
  for (let i = 0; i < days.length - 1; i += 1) {
    if (asUtc(days[i]!) - asUtc(days[i + 1]!) !== DAY) break;
    streak += 1;
  }
  return streak;
}

/** Write the score of a finished attempt into the trend table the dashboard chart reads. */
export async function recordScoreHistory(attempt: {
  id: number;
  user_id: number;
  total_score: number | null;
  reading_writing_scaled_score: number | null;
  math_scaled_score: number | null;
}): Promise<void> {
  await db.insert(score_history).values({
    user_id: attempt.user_id,
    test_attempt_id: attempt.id,
    total_score: attempt.total_score,
    reading_writing_score: attempt.reading_writing_scaled_score,
    math_score: attempt.math_scaled_score,
    recorded_at: nowIso(),
  });
}

/**
 * Recompute the whole student_analytics row. Called after a test completes; safe to call
 * again at any time because it derives everything from scratch rather than incrementing.
 */
export async function updateStudentAnalytics(
  userId: number,
): Promise<typeof student_analytics.$inferSelect> {
  const existing = await db.query.student_analytics.findFirst({
    where: eq(student_analytics.user_id, userId),
  });

  // The Python returns the ORM object it just mutated, and two routes read fields off it, so
  // every exit path here has to produce the row as it now stands in the database.
  let current = existing ?? null;

  const upsert = async (values: Partial<typeof student_analytics.$inferInsert>) => {
    if (existing) {
      const rows = await db
        .update(student_analytics)
        .set({ ...values, updated_at: nowIso() })
        .where(eq(student_analytics.id, existing.id))
        .returning();
      current = rows[0] ?? existing;
    } else {
      const rows = await db
        .insert(student_analytics)
        .values({
          user_id: userId,
          total_tests_taken: 0,
          total_questions_answered: 0,
          total_study_time_minutes: 0,
          current_streak_days: 0,
          longest_streak_days: 0,
          last_calculated_at: nowIso(),
          ...values,
        })
        .returning();
      current = rows[0]!;
    }
  };

  const completed = await db
    .select()
    .from(test_attempts)
    .where(and(eq(test_attempts.user_id, userId), eq(test_attempts.status, "COMPLETED")))
    .orderBy(test_attempts.completed_at);
  const attempts = completed.filter((a) => isFullScope(a.domain_breakdown));

  // Someone who has only ever drilled still deserves weak-domain tracking, so the drill
  // breakdowns alone populate the row.
  if (attempts.length === 0) {
    const stats: Record<string, DomainStat> = {};
    await mergeDrillDomains(userId, stats);
    recomputeAccuracy(stats);
    if (Object.keys(stats).length > 0) {
      const sorted = byAccuracy(stats);
      await upsert({
        domain_performance: stats,
        weak_domains: sorted.slice(0, 3).filter(([, s]) => s.count >= 3).map(([d]) => d),
      });
    } else if (!existing) {
      await upsert({});
    }
    return current!;
  }

  const attemptIds = attempts.map((a) => a.id);

  const scores = attempts.map((a) => a.total_score).filter((s): s is number => !!s);
  const rwScores = attempts.map((a) => a.reading_writing_scaled_score).filter((s): s is number => !!s);
  const mathScores = attempts.map((a) => a.math_scaled_score).filter((s): s is number => !!s);
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

  const domainStats = await domainPerformance(userId, attemptIds);
  await mergeDrillDomains(userId, domainStats);
  recomputeAccuracy(domainStats);
  const sortedDomains = byAccuracy(domainStats);

  const skillStats = await skillPerformance(userId, attemptIds);
  const sortedSkills = byAccuracy(skillStats);

  const answeredRows = await db
    .select({ value: count() })
    .from(attempt_answers)
    .where(inArray(attempt_answers.attempt_id, attemptIds));
  const answered = answeredRows[0]?.value ?? 0;

  const studyRows = await db
    .select({ value: sql<number>`coalesce(sum(${study_sessions.duration_minutes}), 0)` })
    .from(study_sessions)
    .where(eq(study_sessions.user_id, userId));
  const studyMinutes = studyRows[0]?.value ?? 0;

  const streak = await currentStreak(userId);

  // Predicted score is a crude extrapolation: average the gaps between the last five totals
  // and project two more tests forward. It needs three scores before it says anything.
  let predicted: number | null = existing?.predicted_score ?? null;
  if (scores.length >= 3) {
    const recent = scores.slice(-5);
    let deltas = 0;
    for (let i = 0; i < recent.length - 1; i += 1) deltas += recent[i + 1]! - recent[i]!;
    const avgImprovement = deltas / (recent.length - 1);
    predicted = Math.min(1600, Math.max(400, Math.trunc(scores[scores.length - 1]! + avgImprovement * 2)));
  }

  await upsert({
    // A test sat twice is one test taken: the leaderboard, the counselor views and the CRM
    // card all read this as "how many tests", not "how many sittings". The scores below
    // still average every sitting.
    total_tests_taken: new Set(attempts.map((a) => a.test_id)).size,
    first_score: scores.length ? scores[0] : existing?.first_score ?? null,
    latest_score: scores.length ? scores[scores.length - 1] : existing?.latest_score ?? null,
    highest_score: scores.length ? Math.max(...scores) : existing?.highest_score ?? null,
    average_score: scores.length ? mean(scores) : existing?.average_score ?? null,
    score_improvement: scores.length ? scores[scores.length - 1]! - scores[0]! : existing?.score_improvement ?? null,
    reading_writing_avg: rwScores.length ? mean(rwScores) : existing?.reading_writing_avg ?? null,
    math_avg: mathScores.length ? mean(mathScores) : existing?.math_avg ?? null,
    domain_performance: domainStats,
    weak_domains: sortedDomains.slice(0, 3).filter(([, s]) => s.count >= 5).map(([d]) => d),
    strong_domains: sortedDomains.slice(-3).filter(([, s]) => s.count >= 5).map(([d]) => d),
    skill_performance: skillStats,
    weak_skills: sortedSkills.slice(0, 5).filter(([, s]) => s.count >= 3).map(([s]) => s),
    strong_skills: sortedSkills.slice(-5).filter(([, s]) => s.count >= 3).map(([s]) => s),
    total_questions_answered: answered,
    total_study_time_minutes: Number(studyMinutes ?? 0),
    current_streak_days: streak,
    longest_streak_days: Math.max(existing?.longest_streak_days ?? 0, streak),
    last_activity_date: attempts[attempts.length - 1]!.completed_at,
    predicted_score: predicted,
    last_calculated_at: nowIso(),
  });

  return current!;
}
/**
 * The StudentAnalytics row as FastAPI puts it on the wire. The Python route returns the ORM
 * object inside a plain dict, so jsonable_encoder walks `vars(obj)` — every column, with the
 * datetimes spelled Python's way.
 */
export function toAnalyticsRow(row: typeof student_analytics.$inferSelect): StudentAnalyticsRow {
  return {
    id: row.id,
    user_id: row.user_id,
    total_tests_taken: row.total_tests_taken,
    total_questions_answered: row.total_questions_answered,
    total_study_time_minutes: row.total_study_time_minutes,
    first_score: row.first_score,
    highest_score: row.highest_score,
    latest_score: row.latest_score,
    average_score: row.average_score,
    score_improvement: row.score_improvement,
    reading_writing_avg: row.reading_writing_avg,
    math_avg: row.math_avg,
    domain_performance: row.domain_performance ?? null,
    skill_performance: row.skill_performance ?? null,
    weak_domains: row.weak_domains ?? null,
    weak_skills: row.weak_skills ?? null,
    strong_domains: row.strong_domains ?? null,
    strong_skills: row.strong_skills ?? null,
    avg_time_per_question_seconds: row.avg_time_per_question_seconds,
    avg_time_per_test_minutes: row.avg_time_per_test_minutes,
    current_streak_days: row.current_streak_days,
    longest_streak_days: row.longest_streak_days,
    last_activity_date: pyIsoformat(row.last_activity_date),
    predicted_score: row.predicted_score,
    last_calculated_at: pyIsoformat(row.last_calculated_at),
    created_at: pyIsoformat(row.created_at),
    updated_at: pyIsoformat(row.updated_at),
  };
}

export function analyticsRowOf(userId: number) {
  return db.query.student_analytics.findFirst({ where: eq(student_analytics.user_id, userId) });
}

/**
 * Port of AnalyticsService.get_student_dashboard_stats — the whole of GET /analytics/me and
 * GET /analytics/students/{id}.
 *
 * The counts here are deliberately *not* read from the cached row: tests taken, best and
 * average score and drill count are counted straight off the attempt tables, because the
 * cache is only as fresh as the last recalculation. Accuracy and the streak still come from
 * the cache, since recomputing them would mean scanning every answer the student ever gave.
 * Tests taken counts each test once, however many times it was sat; the scores still use
 * every sitting.
 */
export async function getStudentDashboardStats(userId: number): Promise<DashboardStats> {
  const analytics = (await analyticsRowOf(userId)) ?? null;

  const completedRows = await db
    .select({ value: countDistinct(test_attempts.test_id) })
    .from(test_attempts)
    .where(and(eq(test_attempts.user_id, userId), eq(test_attempts.status, "COMPLETED")));
  const testsCompleted = completedRows[0]?.value ?? 0;

  const scoreRows = await db
    .select({ total_score: test_attempts.total_score })
    .from(test_attempts)
    .where(
      and(
        eq(test_attempts.user_id, userId),
        eq(test_attempts.status, "COMPLETED"),
        isNotNull(test_attempts.total_score),
      ),
    );
  const scores = scoreRows.map((r) => r.total_score as number);
  const bestScore = scores.length ? Math.max(...scores) : null;
  const averageScore = scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null;

  const drillRows = await db
    .select({ value: count() })
    .from(drill_attempts)
    .where(eq(drill_attempts.user_id, userId));
  const drillCount = drillRows[0]?.value ?? 0;

  // `accuracy_rate` is a ratio in 0..1, folded over every domain in the cached breakdown.
  let accuracyRate: number | null = null;
  const performance = analytics?.domain_performance;
  if (performance && typeof performance === "object") {
    let totalCorrect = 0;
    let totalCount = 0;
    for (const value of Object.values(performance as Record<string, unknown>)) {
      const entry = (value ?? {}) as Record<string, unknown>;
      totalCorrect += Number(entry.correct ?? 0);
      totalCount += Number(entry.count ?? 0);
    }
    if (totalCount > 0) accuracyRate = totalCorrect / totalCount;
  }

  // Newest ten, then reversed, so the chart reads left to right in time order.
  const recentScores = await db
    .select()
    .from(score_history)
    .where(eq(score_history.user_id, userId))
    .orderBy(desc(score_history.recorded_at))
    .limit(10);

  const weekAgo = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const recentSessions = await db
    .select()
    .from(study_sessions)
    .where(and(eq(study_sessions.user_id, userId), gte(study_sessions.started_at, weekAgo)));

  const scoreHistory: DashboardScorePoint[] = [...recentScores].reverse().map((s) => ({
    date: pyIsoformat(s.recorded_at),
    total: s.total_score,
    rw: s.reading_writing_score,
    math: s.math_score,
  }));

  const sum = (pick: (s: (typeof recentSessions)[number]) => number) =>
    recentSessions.reduce((acc, s) => acc + pick(s), 0);

  return {
    // Flat fields for mobile (its DashboardStats interface) — counted directly.
    tests_completed: testsCompleted,
    average_score: averageScore,
    best_score: bestScore,
    total_questions_answered: analytics ? analytics.total_questions_answered : 0,
    accuracy_rate: accuracyRate,
    study_streak: analytics ? analytics.current_streak_days : 0,
    drill_sessions: drillCount,
    // Nested format kept for web frontend backward compat.
    analytics: analytics ? toAnalyticsRow(analytics) : null,
    score_history: scoreHistory,
    weekly_summary: {
      study_time_minutes: sum((s) => s.duration_minutes ?? 0),
      sessions_count: recentSessions.length,
      questions_answered: sum((s) => s.questions_answered),
      questions_correct: sum((s) => s.questions_correct),
    },
  };
}
