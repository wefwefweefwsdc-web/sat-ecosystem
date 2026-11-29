/**
 * Port of backend/app/api/v1/endpoints/analytics.py.
 *
 * Twenty-four routes on one prefix, and three different audiences on it: the student's own
 * dashboard, score history, leaderboard, notifications and AI study plans; a teacher's view
 * of one of their students; and the admin reporting surface (subscriptions, platform totals,
 * score analytics with its CSV/HTML export).
 *
 * None of these routes has a Pydantic response model — every one returns a bare dict, which
 * FastAPI hands to jsonable_encoder. That is why timestamps here go through `pyIsoformat`
 * (`+00:00`) rather than the `Z` spelling Pydantic's serializer produces everywhere else.
 */
import { Hono } from "hono";
import { and, count, desc, eq, gte, ilike, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import {
  AdminTrafficQuery,
  AdminWeeklyQuery,
  AdminTrendsQuery,
  AdminUsersAnalyticsQuery,
  GeneratePlanRequest,
  LeaderboardQuery,
  NotificationListQuery,
  PlatformAnalyticsQuery,
  ScoreAnalyticsExportQuery,
  ScoreAnalyticsQuery,
  ScoreHistoryQuery,
  StudentWeeklyQuery,
  type AdminTrafficOut,
  type DomainPerformanceItem,
  type LeaderboardEntry,
  type NotificationItem,
  type PublicStats,
  type ScoreAnalyticsItem,
  type ScoreHistoryItem,
  type StudyPlanSummary,
  type StudyPlanTaskView,
  type TrafficDayOut,
} from "@sat/contracts";
import { settings } from "../../config";
import { aiReady, chatCompletionsUrl } from "../../lib/ai";
import { db, schema, sql as rawSql } from "../../db/client";
import { dbDomainToApi, dbModuleToApi, dbTestTypeToApi } from "../../lib/enums";
import { ApiError, badRequest, forbidden, notFound } from "../../lib/errors";
import { round0, round1 } from "../../lib/numbers";
import { ALL_OFFICIAL_TOPICS, DOMAIN_TOPICS } from "../../lib/satTopics";
import { iso, pyIsoformat } from "../../lib/serialize";
import { pathInt, validate } from "../../lib/validation";
import { activeUser, adminUser, getUser, staffUser, type AuthEnv } from "../../middleware/auth";
import { REPORT_TZ, reportDay } from "../../middleware/traffic";
import { analyticsRowOf, getStudentDashboardStats, updateStudentAnalytics } from "./service";
import { subscriptionStats } from "./subscriptionStats";
import { groupScope, studentWeekly, weeklyRating } from "./weekly";

const {
  attempt_answers,
  counselor_class_members,
  counselor_classes,
  drill_attempts,
  group_enrollments,
  homework_attempts,
  lesson_completions,
  notifications,
  platform_analytics,
  questions,
  score_history,
  student_analytics,
  study_plan_tasks,
  study_plans,
  teacher_groups,
  test_attempts,
  test_modules,
  tests,
  users,
} = schema;

const DAY_MS = 86_400_000;
const nowIso = () => new Date().toISOString();

/** Postgres hands numerics and bigints back as strings; Python had already turned them into numbers. */
const num = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

/** Midnight UTC of the day `date` falls in — Python's `.replace(hour=0, minute=0, second=0, microsecond=0)`. */
function utcMidnight(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

/** `datetime.date().isoformat()` — the calendar day in UTC. */
const dayKey = (date: Date): string => date.toISOString().slice(0, 10);

export const analyticsRoutes = new Hono<AuthEnv>()

  // =============================================================================================
  // Public stats
  // =============================================================================================

  /** The counters the landing page animates. The only route here without a token. */
  .get("/public/stats", async (c) => {
    const totalUsers = (await db.select({ value: count() }).from(users))[0]?.value ?? 0;

    const testsCompleted =
      (
        await db
          .select({ value: count() })
          .from(test_attempts)
          .where(eq(test_attempts.status, "COMPLETED"))
      )[0]?.value ?? 0;

    const avgRow = (
      await db
        .select({ avg: sql<string | null>`avg(${test_attempts.total_score})` })
        .from(test_attempts)
        .where(and(eq(test_attempts.status, "COMPLETED"), isNotNull(test_attempts.total_score)))
    )[0];
    const avg = num(avgRow?.avg);

    // `if avg_score_result else None` — an average of exactly 0 is falsy in Python, so it
    // reports "no scores yet" rather than zero. Kept as written.
    const body: PublicStats = {
      total_users: totalUsers,
      tests_completed: testsCompleted,
      avg_score: avg ? round0(avg) : null,
    };
    return c.json(body);
  })

  // =============================================================================================
  // Student analytics
  // =============================================================================================

  /** The student dashboard, all of it. */
  .get("/me", activeUser, async (c) => {
    return c.json(await getStudentDashboardStats(c.get("user").id));
  })

  /** The score progression chart: newest first, capped by `limit`. */
  .get("/me/score-history", activeUser, validate("query", ScoreHistoryQuery), async (c) => {
    const { limit } = c.req.valid("query");
    const rows = await db
      .select()
      .from(score_history)
      .where(eq(score_history.user_id, c.get("user").id))
      .orderBy(desc(score_history.recorded_at))
      .limit(limit);

    const scores: ScoreHistoryItem[] = rows.map((s) => ({
      id: s.id,
      test_attempt_id: s.test_attempt_id,
      total_score: s.total_score,
      reading_writing_score: s.reading_writing_score,
      math_score: s.math_score,
      recorded_at: pyIsoformat(s.recorded_at),
    }));
    return c.json({ scores });
  })

  /**
   * Accuracy per domain, counted from the questions this student actually answered — not from
   * the cached `domain_performance` blob, and not counting questions left blank.
   */
  .get("/me/domain-performance", activeUser, async (c) => {
    const rows = await db
      .select({
        domain: questions.domain,
        total: count(attempt_answers.id),
        correct: sql<string | null>`sum(cast(${attempt_answers.is_correct} as integer))`,
      })
      .from(questions)
      .innerJoin(attempt_answers, eq(attempt_answers.question_id, questions.id))
      .innerJoin(test_attempts, eq(test_attempts.id, attempt_answers.attempt_id))
      .where(
        and(
          eq(test_attempts.user_id, c.get("user").id),
          isNotNull(attempt_answers.answer),
          isNotNull(questions.domain),
        ),
      )
      .groupBy(questions.domain);

    const list: DomainPerformanceItem[] = [];
    for (const row of rows) {
      if (!row.domain) continue;
      const total = row.total || 0;
      const correct = Math.trunc(num(row.correct) ?? 0);
      list.push({
        domain: dbDomainToApi[row.domain],
        total,
        correct,
        percentage: total > 0 ? round1((correct / total) * 100) : 0.0,
      });
    }

    list.sort((a, b) => (a.domain < b.domain ? -1 : a.domain > b.domain ? 1 : 0));
    return c.json(list);
  })

  /** Force a recalculation of the cached row. */
  .post("/me/refresh", activeUser, async (c) => {
    const analytics = await updateStudentAnalytics(c.get("user").id);
    return c.json({
      message: "Analytics refreshed",
      last_calculated_at: pyIsoformat(analytics.last_calculated_at),
    });
  })

  // =============================================================================================
  // Leaderboard
  // =============================================================================================

  /**
   * Ranked live off student_analytics rather than from the `leaderboards` table, which the
   * platform never writes. The outer join is what lets a student who has never finished a
   * test still appear, with zeros.
   */
  .get("/leaderboard", activeUser, validate("query", LeaderboardQuery), async (c) => {
    const { sort_by, limit } = c.req.valid("query");

    const order =
      sort_by === "score"
        ? [
            sql`${student_analytics.average_score} desc nulls last`,
            sql`${student_analytics.total_tests_taken} desc nulls last`,
          ]
        : sort_by === "points"
          ? [sql`${users.total_points} desc`]
          : [sql`${student_analytics.current_streak_days} desc nulls last`];

    const rows = await db
      .select({
        id: users.id,
        full_name: users.full_name,
        avatar_url: users.avatar_url,
        level: users.level,
        total_points: users.total_points,
        sa_id: student_analytics.id,
        average_score: student_analytics.average_score,
        total_tests_taken: student_analytics.total_tests_taken,
        current_streak_days: student_analytics.current_streak_days,
      })
      .from(users)
      .leftJoin(student_analytics, eq(student_analytics.user_id, users.id))
      .where(and(eq(users.role, "STUDENT"), eq(users.is_active, true)))
      .orderBy(...order)
      .limit(limit);

    const me = c.get("user").id;
    const leaderboard: LeaderboardEntry[] = [];
    let myRank: number | null = null;

    rows.forEach((row, index) => {
      const rank = index + 1;
      const hasRow = row.sa_id !== null;
      leaderboard.push({
        rank,
        user_id: row.id,
        user_name: row.full_name || "Anonymous",
        avatar_url: row.avatar_url,
        level: row.level,
        total_points: row.total_points,
        average_score: hasRow ? round0(row.average_score || 0) : 0,
        tests_taken: hasRow ? row.total_tests_taken ?? 0 : 0,
        current_streak: hasRow ? row.current_streak_days ?? 0 : 0,
      });
      if (row.id === me) myRank = rank;
    });

    return c.json({ leaderboard, my_rank: myRank, sort_by });
  })

  // =============================================================================================
  // Notifications
  // =============================================================================================

  /**
   * The pupil's weekly rating inside one of their own groups (the first by default), with
   * their own row and the list of groups they can switch between.
   */
  .get("/weekly", activeUser, validate("query", StudentWeeklyQuery), async (c) => {
    const query = c.req.valid("query");
    return c.json(await studentWeekly(getUser(c).id, query.group_id ?? null, query));
  })

  .get("/notifications", activeUser, validate("query", NotificationListQuery), async (c) => {
    const { unread_only, limit } = c.req.valid("query");
    const userId = c.get("user").id;

    const filters = [eq(notifications.user_id, userId)];
    if (unread_only) filters.push(eq(notifications.is_read, false));

    const rows = await db
      .select()
      .from(notifications)
      .where(and(...filters))
      .orderBy(desc(notifications.created_at))
      .limit(limit);

    const unread =
      (
        await db
          .select({ value: count() })
          .from(notifications)
          .where(and(eq(notifications.user_id, userId), eq(notifications.is_read, false)))
      )[0]?.value ?? 0;

    const items: NotificationItem[] = rows.map((n) => ({
      id: n.id,
      title: n.title,
      message: n.message,
      type: n.notification_type,
      action_url: n.action_url,
      is_read: n.is_read,
      created_at: pyIsoformat(n.created_at),
    }));

    return c.json({ notifications: items, unread_count: unread });
  })

  /**
   * `read_at` is rewritten even when the notification was already read, so the row is always
   * touched — and `updated_at` with it, which SQLAlchemy's TimestampMixin did for free.
   */
  .post("/notifications/:notification_id/read", activeUser, async (c) => {
    const notificationId = pathInt(c, "notification_id");
    const row = await db.query.notifications.findFirst({
      where: and(eq(notifications.id, notificationId), eq(notifications.user_id, c.get("user").id)),
    });
    if (!row) throw notFound("Notification not found");

    const now = nowIso();
    await db
      .update(notifications)
      .set({ is_read: true, read_at: now, updated_at: now })
      .where(eq(notifications.id, row.id));

    return c.json({ message: "Marked as read" });
  })

  .post("/notifications/read-all", activeUser, async (c) => {
    const userId = c.get("user").id;
    const now = nowIso();
    const updated = await db
      .update(notifications)
      .set({ is_read: true, read_at: now, updated_at: now })
      .where(and(eq(notifications.user_id, userId), eq(notifications.is_read, false)))
      .returning({ id: notifications.id });

    return c.json({ message: `Marked ${updated.length} notifications as read` });
  })

  // =============================================================================================
  // Study plans
  // =============================================================================================

  .get("/study-plans", activeUser, async (c) => {
    const rows = await db
      .select()
      .from(study_plans)
      .where(eq(study_plans.user_id, c.get("user").id))
      .orderBy(desc(study_plans.created_at));

    const plans: StudyPlanSummary[] = rows.map((p) => ({
      id: p.id,
      title: p.title,
      description: p.description,
      target_score: p.target_score,
      target_date: pyIsoformat(p.target_date),
      total_tasks: p.total_tasks,
      completed_tasks: p.completed_tasks,
      progress_percent: p.total_tasks > 0 ? (p.completed_tasks / p.total_tasks) * 100 : 0,
      is_active: p.is_active,
      is_ai_generated: p.is_ai_generated,
    }));
    return c.json({ plans });
  })

  /**
   * The AI planner. The model writes the plan; this route decides what of it is allowed to reach
   * the database — a task may only name a domain the question bank knows and a topic from the
   * official College Board list, because the frontend maps that topic onto a book chapter.
   */
  .post("/study-plans/generate", activeUser, validate("json", GeneratePlanRequest), async (c) => {
    const body = c.req.valid("json");
    const user = c.get("user");

    if (!aiReady()) throw new ApiError(503, "AI service not configured");

    const examDt = parseExamDate(body.exam_date);
    if (!examDt) throw badRequest("Invalid exam_date, use YYYY-MM-DD");

    const daysUntil = Math.max(0, Math.floor((examDt.getTime() - Date.now()) / DAY_MS));

    const [intensity, qRange, tpd] =
      daysUntil < 21
        ? (["heavy", "12-15", 3] as const)
        : daysUntil <= 60
          ? (["moderate", "8-12", 2] as const)
          : (["light", "5-8", 2] as const);

    const sa = (await analyticsRowOf(user.id)) ?? (await updateStudentAnalytics(user.id));

    const weakDomains = (Array.isArray(sa.weak_domains) ? sa.weak_domains : []) as string[];
    const weakSkills = ((Array.isArray(sa.weak_skills) ? sa.weak_skills : []) as string[]).slice(0, 5);
    const domainPerf = sa.domain_performance ?? {};
    const avgScore = sa.average_score || 0;

    // Only one plan may be active at a time, and the generator itself enforces that — so
    // scalar_one_or_none() here is a genuine "there can be only one". Two active plans is a
    // 500 on FastAPI, and reproduced as one.
    const prevPlans = await db
      .select()
      .from(study_plans)
      .where(and(eq(study_plans.user_id, user.id), eq(study_plans.is_active, true)));
    if (prevPlans.length > 1) {
      throw new Error("Multiple rows were found when one or none was required");
    }
    const prevPlan = prevPlans[0] ?? null;

    let prevContext = "";
    if (prevPlan) {
      const focus = (Array.isArray(prevPlan.focus_domains) ? prevPlan.focus_domains : []) as string[];
      const prevDomains = focus.join(", ") || "general";
      prevContext =
        `Previous 7-day plan covered: ${prevDomains}. ` +
        `Student completed ${prevPlan.completed_tasks || 0}/${prevPlan.total_tasks || 0} tasks. ` +
        "Build on that progress: do not repeat the same topics unless accuracy is still below 50%. " +
        "Introduce new sub-skills and advance difficulty where improvement was shown.";
    }

    const topicDomains = weakDomains.filter((d) => d in DOMAIN_TOPICS);
    const menuDomains = topicDomains.length ? topicDomains : Object.keys(DOMAIN_TOPICS);
    const topicMenu = menuDomains
      .map((domain) => `  ${domain}: ` + (DOMAIN_TOPICS[domain] ?? []).join(" | "))
      .join("\n");

    const allDomains = Object.values(dbDomainToApi);
    const systemMsg =
      "You are a SAT prep coach. Respond with only a valid JSON object, no markdown, no prose.\n" +
      'Schema: {"title": string, "description": string, "tasks": [{"day": 1-7, "title": string, ' +
      '"description": string, "domain": string, "topic": string, "estimated_minutes": number, ' +
      '"question_count": number}]}\n' +
      "Rules: no em-dashes, plain language only, spread tasks across all 7 days, focus on weak areas.\n" +
      'The "domain" field must be one of: ' +
      allDomains.join(", ") +
      ".\n" +
      'The "topic" field must be copied exactly from the topic list given for that domain.';

    const userMsg =
      `SAT exam in ${daysUntil} days. Intensity: ${intensity} (${qRange} questions/task, ${tpd} tasks/day).\n` +
      `Current avg score: ${pyNumber(avgScore)}. Target score: ${body.target_score ?? "not set"}.\n` +
      `Weak domains: ${weakDomains.join(", ") || "none"}.\n` +
      `Weak skills: ${weakSkills.join(", ") || "none"}.\n` +
      `Domain accuracy: ${pyRepr(domainPerf)}.\n` +
      (prevContext ? `${prevContext}\n` : "") +
      `Allowed topics per domain:\n${topicMenu}\n` +
      `Create a 7-day plan with ${tpd} tasks per day, each having ${qRange} questions.`;

    let planJson: Record<string, unknown>;
    const aiUrl = chatCompletionsUrl();
    try {
      const resp = await fetch(aiUrl, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${settings.ai_api_key}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: settings.ai_model,
          messages: [
            { role: "system", content: systemMsg },
            { role: "user", content: userMsg },
          ],
          temperature: 0.7,
          max_tokens: 2000,
        }),
        signal: AbortSignal.timeout(45_000),
      });
      if (!resp.ok) {
        throw new Error(`Client error '${resp.status} ${resp.statusText}' for url '${aiUrl}'`);
      }
      const payload = (await resp.json()) as { choices: { message: { content: string } }[] };
      let raw = (payload.choices[0]?.message.content ?? "").trim();
      // Some models narrate before answering; the reasoning block is not JSON.
      if (raw.includes("<think>")) {
        raw = raw.includes("</think>") ? raw.slice(raw.indexOf("</think>") + 8).trim() : raw;
      }
      if (raw.startsWith("```")) {
        raw = raw.split("```")[1] ?? "";
        if (raw.startsWith("json")) raw = raw.slice(4);
        raw = raw.trim();
      }
      const start = raw.indexOf("{");
      if (start > 0) raw = raw.slice(start);
      planJson = JSON.parse(raw) as Record<string, unknown>;
    } catch (exc) {
      throw new ApiError(502, `AI service error: ${exc instanceof Error ? exc.message : String(exc)}`);
    }

    await db
      .update(study_plans)
      .set({ is_active: false, updated_at: nowIso() })
      .where(and(eq(study_plans.user_id, user.id), eq(study_plans.is_active, true)));

    const tasksData = (Array.isArray(planJson.tasks) ? planJson.tasks : []) as Record<string, unknown>[];

    const inserted = await db
      .insert(study_plans)
      .values({
        user_id: user.id,
        title: (getOr(planJson, "title", "AI Study Plan") as string) ?? null,
        description: (getOr(planJson, "description", "") as string) ?? null,
        target_score: body.target_score,
        target_date: examDt.toISOString(),
        focus_domains: weakDomains,
        focus_skills: weakSkills,
        is_active: true,
        is_ai_generated: true,
        total_tasks: tasksData.length,
        completed_tasks: 0,
      })
      .returning();
    const newPlan = inserted[0]!;

    const validDomains = new Set<string>(allDomains);
    const taskValues = tasksData.map((t, i) => {
      const day = pyInt(getOr(t, "day", (i % 7) + 1));

      // The model writes these fields freely, so keep only values the rest of the system can
      // read. Blank is fine; invented is not, because it would grey out a domain badge or
      // point a student at the wrong book chapter.
      let domain = String(t.domain || "").trim().toLowerCase();
      if (!validDomains.has(domain)) domain = "";
      let topic = String(t.topic || "").trim();
      if (!ALL_OFFICIAL_TOPICS.has(topic) || (domain && !(DOMAIN_TOPICS[domain] ?? []).includes(topic))) {
        topic = "";
      }

      const skills: Record<string, unknown> = { question_count: pyInt(getOr(t, "question_count", 10)) };
      if (topic) skills.topic = topic;

      return {
        study_plan_id: newPlan.id,
        title: getOr(t, "title", `Task ${i + 1}`) as string,
        description: getOr(t, "description", "") as string,
        task_type: "practice",
        day_of_week: Math.max(0, Math.min(6, day - 1)),
        order_index: i,
        estimated_minutes: pyInt(getOr(t, "estimated_minutes", 30)),
        domain,
        skills,
        is_completed: false,
      };
    });

    const taskRows = taskValues.length ? await db.insert(study_plan_tasks).values(taskValues).returning() : [];

    return c.json({
      plan: {
        id: newPlan.id,
        title: newPlan.title,
        description: newPlan.description,
        target_score: newPlan.target_score,
        target_date: pyIsoformat(newPlan.target_date),
        focus_domains: newPlan.focus_domains,
        total_tasks: newPlan.total_tasks,
        completed_tasks: newPlan.completed_tasks,
        is_active: newPlan.is_active,
        is_ai_generated: newPlan.is_ai_generated,
      },
      tasks: taskRows.map((obj) => ({
        id: obj.id,
        title: obj.title,
        description: obj.description,
        day_of_week: obj.day_of_week,
        estimated_minutes: obj.estimated_minutes,
        domain: obj.domain,
        topic: skillValue(obj.skills, "topic", null),
        question_count: skillValue(obj.skills, "question_count", 10),
        is_completed: obj.is_completed,
        order_index: obj.order_index,
      })),
    });
  })

  .get("/study-plans/:plan_id", activeUser, async (c) => {
    const planId = pathInt(c, "plan_id");
    const plan = await db.query.study_plans.findFirst({
      where: and(eq(study_plans.id, planId), eq(study_plans.user_id, c.get("user").id)),
    });
    if (!plan) throw notFound("Study plan not found");

    const rows = await db
      .select()
      .from(study_plan_tasks)
      .where(eq(study_plan_tasks.study_plan_id, planId))
      .orderBy(study_plan_tasks.order_index);

    const tasks: StudyPlanTaskView[] = rows.map((t) => ({
      id: t.id,
      title: t.title,
      description: t.description,
      task_type: t.task_type,
      target_id: t.target_id,
      due_date: pyIsoformat(t.due_date),
      day_of_week: t.day_of_week,
      estimated_minutes: t.estimated_minutes,
      is_completed: t.is_completed,
      completed_at: pyIsoformat(t.completed_at),
      domain: t.domain,
      topic: skillValue(t.skills, "topic", null),
      question_count: skillValue(t.skills, "question_count", 10),
      order_index: t.order_index,
      skills: t.skills,
    }));

    return c.json({
      plan: {
        id: plan.id,
        title: plan.title,
        description: plan.description,
        target_score: plan.target_score,
        target_date: pyIsoformat(plan.target_date),
        focus_domains: plan.focus_domains,
        focus_skills: plan.focus_skills,
        weekly_schedule: plan.weekly_schedule,
        total_tasks: plan.total_tasks,
        completed_tasks: plan.completed_tasks,
        is_active: plan.is_active,
      },
      tasks,
    });
  })

  .post("/study-plans/:plan_id/tasks/:task_id/complete", activeUser, async (c) => {
    const planId = pathInt(c, "plan_id");
    const taskId = pathInt(c, "task_id");

    const plan = await db.query.study_plans.findFirst({
      where: and(eq(study_plans.id, planId), eq(study_plans.user_id, c.get("user").id)),
    });
    if (!plan) throw notFound("Study plan not found");

    const task = await db.query.study_plan_tasks.findFirst({
      where: and(eq(study_plan_tasks.id, taskId), eq(study_plan_tasks.study_plan_id, planId)),
    });
    if (!task) throw notFound("Task not found");

    let completedTasks = plan.completed_tasks;
    if (!task.is_completed) {
      const now = nowIso();
      await db
        .update(study_plan_tasks)
        .set({ is_completed: true, completed_at: now, updated_at: now })
        .where(eq(study_plan_tasks.id, task.id));
      completedTasks += 1;
      await db
        .update(study_plans)
        .set({ completed_tasks: completedTasks, updated_at: now })
        .where(eq(study_plans.id, plan.id));
    }

    return c.json({ message: "Task completed", completed_tasks: completedTasks });
  })

  .delete("/study-plans/:plan_id", activeUser, async (c) => {
    const planId = pathInt(c, "plan_id");
    const plan = await db.query.study_plans.findFirst({
      where: and(eq(study_plans.id, planId), eq(study_plans.user_id, c.get("user").id)),
    });
    if (!plan) throw notFound("Study plan not found");

    await db.delete(study_plan_tasks).where(eq(study_plan_tasks.study_plan_id, planId));
    await db.delete(study_plans).where(eq(study_plans.id, planId));

    return c.json({ message: "Study plan deleted" });
  })

  // =============================================================================================
  // Teacher / admin view of one student
  // =============================================================================================

  /**
   * Same dashboard as `/me`, but for somebody else — staff may only see their own students.
   *
   * The guard reads `!== "ADMIN"` rather than `=== "TEACHER"` so a head counselor is held to
   * the same ownership check a teacher is, instead of walking straight through it. A head
   * counselor owns a student two ways: through a teacher group they created, or through one
   * of their counselor classes, so the group check falls through to the class check before
   * refusing.
   */
  .get("/students/:student_id", staffUser, async (c) => {
    const studentId = pathInt(c, "student_id");
    const viewer = c.get("user");

    if (viewer.role !== "ADMIN") {
      const memberships = await db
        .select({ id: group_enrollments.id })
        .from(group_enrollments)
        .innerJoin(teacher_groups, eq(teacher_groups.id, group_enrollments.group_id))
        .where(
          and(eq(teacher_groups.teacher_id, viewer.id), eq(group_enrollments.student_id, studentId)),
        );
      // scalar_one_or_none() again: a student enrolled in two of the same teacher's groups is
      // a 500 on FastAPI, not a pass. Reproduced rather than quietly fixed.
      if (memberships.length > 1) {
        throw new Error("Multiple rows were found when one or none was required");
      }
      if (memberships.length === 0) {
        const inClass =
          viewer.role === "HEAD_COUNSELOR"
            ? await db
                .select({ id: counselor_class_members.id })
                .from(counselor_class_members)
                .innerJoin(
                  counselor_classes,
                  eq(counselor_classes.id, counselor_class_members.class_id),
                )
                .where(
                  and(
                    eq(counselor_classes.counselor_id, viewer.id),
                    eq(counselor_class_members.student_id, studentId),
                  ),
                )
                .limit(1)
            : [];
        if (inClass.length === 0) throw forbidden("Student is not in your group");
      }
    }

    return c.json(await getStudentDashboardStats(studentId));
  })

  // =============================================================================================
  // Admin: subscriptions
  // =============================================================================================

  /** Payme, the panel and the sheet, each sale once, trials apart, Tashkent months: see ./subscriptionStats.ts. */
  .get("/admin/subscription-stats", adminUser, async (c) => c.json(await subscriptionStats(new Date())))

  // =============================================================================================
  // Admin: platform
  // =============================================================================================

  .get("/platform", adminUser, validate("query", PlatformAnalyticsQuery), async (c) => {
    const { period_type, days } = c.req.valid("query");
    const startDate = new Date(Date.now() - days * DAY_MS).toISOString();

    const history = await db
      .select()
      .from(platform_analytics)
      .where(
        and(
          eq(platform_analytics.period_type, period_type),
          gte(platform_analytics.period_start, startDate),
          isNull(platform_analytics.organization_id),
        ),
      )
      .orderBy(platform_analytics.period_start);

    const totalUsers = (await db.select({ value: count() }).from(users))[0]?.value ?? 0;
    const activeUsers =
      (await db.select({ value: count() }).from(users).where(eq(users.is_active, true)))[0]?.value ?? 0;
    const testsCompleted =
      (
        await db
          .select({ value: count() })
          .from(test_attempts)
          .where(eq(test_attempts.status, "COMPLETED"))
      )[0]?.value ?? 0;

    return c.json({
      current: {
        total_users: totalUsers,
        active_users: activeUsers,
        tests_completed: testsCompleted,
      },
      history: history.map((a) => ({
        period_start: pyIsoformat(a.period_start),
        period_end: pyIsoformat(a.period_end),
        new_users: a.new_users,
        active_users: a.active_users,
        tests_started: a.tests_started,
        tests_completed: a.tests_completed,
        average_score: a.average_score,
        total_study_minutes: a.total_study_minutes,
      })),
    });
  })

  .get("/platform/score-distribution", adminUser, async (c) => {
    const rows = await db
      .select({ total_score: test_attempts.total_score })
      .from(test_attempts)
      .where(and(eq(test_attempts.status, "COMPLETED"), isNotNull(test_attempts.total_score)));
    const scores = rows.map((r) => r.total_score as number);

    if (scores.length === 0) return c.json({ distribution: {}, stats: {} });

    const buckets = {
      "400-600": 0,
      "600-800": 0,
      "800-1000": 0,
      "1000-1200": 0,
      "1200-1400": 0,
      "1400-1600": 0,
    };
    for (const score of scores) {
      if (score < 600) buckets["400-600"] += 1;
      else if (score < 800) buckets["600-800"] += 1;
      else if (score < 1000) buckets["800-1000"] += 1;
      else if (score < 1200) buckets["1000-1200"] += 1;
      else if (score < 1400) buckets["1200-1400"] += 1;
      else buckets["1400-1600"] += 1;
    }

    const sorted = [...scores].sort((a, b) => a - b);
    return c.json({
      distribution: buckets,
      stats: {
        count: scores.length,
        average: scores.reduce((a, b) => a + b, 0) / scores.length,
        min: Math.min(...scores),
        max: Math.max(...scores),
        median: sorted[Math.floor(sorted.length / 2)],
      },
    });
  })

  // =============================================================================================
  // Admin: dashboard, users, tests, trends
  // =============================================================================================

  .get("/admin/dashboard", adminUser, async (c) => {
    const now = new Date();
    const today = utcMidnight(now);
    const weekAgo = new Date(today.getTime() - 7 * DAY_MS).toISOString();
    const monthAgo = new Date(today.getTime() - 30 * DAY_MS).toISOString();

    const totalUsers = (await db.select({ value: count() }).from(users))[0]?.value ?? 0;
    const activeUsers =
      (await db.select({ value: count() }).from(users).where(eq(users.is_active, true)))[0]?.value ?? 0;
    const newUsersWeek =
      (await db.select({ value: count() }).from(users).where(gte(users.created_at, weekAgo)))[0]?.value ?? 0;
    const newUsersMonth =
      (await db.select({ value: count() }).from(users).where(gte(users.created_at, monthAgo)))[0]?.value ?? 0;

    const totalTests = (await db.select({ value: count() }).from(tests))[0]?.value ?? 0;
    const publishedTests =
      (await db.select({ value: count() }).from(tests).where(eq(tests.is_published, true)))[0]?.value ?? 0;

    const totalAttempts = (await db.select({ value: count() }).from(test_attempts))[0]?.value ?? 0;
    const completedAttempts =
      (
        await db
          .select({ value: count() })
          .from(test_attempts)
          .where(eq(test_attempts.status, "COMPLETED"))
      )[0]?.value ?? 0;
    const attemptsThisWeek =
      (
        await db
          .select({ value: count() })
          .from(test_attempts)
          .where(gte(test_attempts.started_at, weekAgo))
      )[0]?.value ?? 0;

    // Note: no status filter here, unlike /public/stats — an abandoned attempt that scored
    // still counts toward this average.
    const avgScore = num(
      (
        await db
          .select({ avg: sql<string | null>`avg(${test_attempts.total_score})` })
          .from(test_attempts)
          .where(isNotNull(test_attempts.total_score))
      )[0]?.avg,
    );

    const completionRate = totalAttempts > 0 ? (completedAttempts / totalAttempts) * 100 : 0;

    const recent = await db
      .select({
        full_name: users.full_name,
        email: users.email,
        title: tests.title,
        total_score: test_attempts.total_score,
        completed_at: test_attempts.completed_at,
      })
      .from(test_attempts)
      .innerJoin(users, eq(users.id, test_attempts.user_id))
      .innerJoin(tests, eq(tests.id, test_attempts.test_id))
      .where(eq(test_attempts.status, "COMPLETED"))
      .orderBy(desc(test_attempts.completed_at))
      .limit(10);

    const topPerformers = await db
      .select({
        user_id: users.id,
        full_name: users.full_name,
        email: users.email,
        best_score: sql<number | null>`max(${test_attempts.total_score})`,
      })
      .from(users)
      .innerJoin(test_attempts, eq(test_attempts.user_id, users.id))
      .where(
        and(
          eq(test_attempts.status, "COMPLETED"),
          gte(test_attempts.completed_at, monthAgo),
        ),
      )
      .groupBy(users.id)
      .orderBy(sql`max(${test_attempts.total_score}) desc`)
      .limit(10);

    return c.json({
      users: {
        total: totalUsers,
        active: activeUsers,
        new_this_week: newUsersWeek,
        new_this_month: newUsersMonth,
      },
      tests: { total: totalTests, published: publishedTests },
      attempts: {
        total: totalAttempts,
        completed: completedAttempts,
        this_week: attemptsThisWeek,
        completion_rate: round1(completionRate),
      },
      scores: { average: avgScore ? round0(avgScore) : null },
      recent_activity: recent.map((row) => ({
        user_name: row.full_name || row.email,
        test_title: row.title,
        score: row.total_score,
        completed_at: pyIsoformat(row.completed_at),
      })),
      top_performers: topPerformers.map((row) => ({
        user_id: row.user_id,
        user_name: row.full_name || row.email,
        best_score: num(row.best_score),
      })),
    });
  })

  .get("/admin/users", adminUser, validate("query", AdminUsersAnalyticsQuery), async (c) => {
    const { days } = c.req.valid("query");
    const now = new Date();
    // Deliberately not midnight: the running total below starts from `now - days`, while the
    // first bucket starts at the midnight after it. Signups in that gap are counted nowhere.
    const startDate = new Date(now.getTime() - days * DAY_MS).toISOString();

    const dayStarts: Date[] = [];
    for (let i = 0; i < days; i += 1) {
      dayStarts.push(utcMidnight(new Date(now.getTime() - (days - 1 - i) * DAY_MS)));
    }

    const dailyUsers = await Promise.all(
      dayStarts.map(async (dayStart) => {
        const dayEnd = new Date(dayStart.getTime() + DAY_MS);
        const value =
          (
            await db
              .select({ value: count() })
              .from(users)
              .where(
                and(
                  gte(users.created_at, dayStart.toISOString()),
                  sql`${users.created_at} < ${dayEnd.toISOString()}`,
                ),
              )
          )[0]?.value ?? 0;
        return { date: dayKey(dayStart), count: value };
      }),
    );

    const roleCounts: Record<string, number> = {};
    for (const role of ["student", "teacher", "admin"] as const) {
      const label = role.toUpperCase() as "STUDENT" | "TEACHER" | "ADMIN";
      roleCounts[role] =
        (await db.select({ value: count() }).from(users).where(eq(users.role, label)))[0]?.value ?? 0;
    }

    let runningTotal =
      (
        await db
          .select({ value: count() })
          .from(users)
          .where(sql`${users.created_at} < ${startDate}`)
      )[0]?.value ?? 0;

    const cumulative = dailyUsers.map((day) => {
      runningTotal += day.count;
      return { date: day.date, total: runningTotal };
    });

    return c.json({
      daily_signups: dailyUsers,
      cumulative_growth: cumulative,
      role_distribution: roleCounts,
    });
  })

  .get("/admin/tests", adminUser, async (c) => {
    const attemptCounts = db
      .select({
        test_id: test_attempts.test_id,
        attempt_count: count(test_attempts.id).as("attempt_count"),
      })
      .from(test_attempts)
      .groupBy(test_attempts.test_id)
      .as("anon_1");

    const popular = await db
      .select({
        test_id: tests.id,
        title: tests.title,
        test_type: tests.test_type,
        attempt_count: attemptCounts.attempt_count,
      })
      .from(tests)
      .innerJoin(attemptCounts, eq(attemptCounts.test_id, tests.id))
      .orderBy(desc(attemptCounts.attempt_count))
      .limit(10);

    const published = await db
      .select({ id: tests.id, title: tests.title })
      .from(tests)
      .where(eq(tests.is_published, true))
      .limit(20);

    const completionRates: {
      test_id: number;
      title: string;
      total_attempts: number;
      completed: number;
      rate: number;
    }[] = [];
    for (const test of published) {
      const total =
        (
          await db
            .select({ value: count() })
            .from(test_attempts)
            .where(eq(test_attempts.test_id, test.id))
        )[0]?.value ?? 0;
      const completed =
        (
          await db
            .select({ value: count() })
            .from(test_attempts)
            .where(and(eq(test_attempts.test_id, test.id), eq(test_attempts.status, "COMPLETED")))
        )[0]?.value ?? 0;
      if (total > 0) {
        completionRates.push({
          test_id: test.id,
          title: test.title,
          total_attempts: total,
          completed,
          rate: round1((completed / total) * 100),
        });
      }
    }

    const hardest = await db
      .select({
        question_id: questions.id,
        question_number: questions.question_number,
        domain: questions.domain,
        times_answered: questions.times_answered,
        times_correct: questions.times_correct,
        test_id: tests.id,
        test_title: tests.title,
        module: test_modules.module,
      })
      .from(questions)
      .innerJoin(test_modules, eq(questions.module_id, test_modules.id))
      .innerJoin(tests, eq(test_modules.test_id, tests.id))
      .where(gte(questions.times_answered, 5))
      .orderBy(sql`${questions.times_correct} * 1.0 / ${questions.times_answered}`)
      .limit(10);

    return c.json({
      popular_tests: popular.map((row) => ({
        test_id: row.test_id,
        title: row.title,
        test_type: dbTestTypeToApi[row.test_type],
        attempt_count: row.attempt_count,
      })),
      completion_rates: completionRates,
      difficult_questions: hardest.map((q) => ({
        question_id: q.question_id,
        question_number: q.question_number,
        domain: q.domain ? dbDomainToApi[q.domain] : null,
        times_answered: q.times_answered,
        accuracy: round1(q.times_answered > 0 ? (q.times_correct / q.times_answered) * 100 : 0),
        test_id: q.test_id,
        test_title: q.test_title,
        module: q.module ? dbModuleToApi[q.module] : null,
      })),
    });
  })

  .get("/admin/trends", adminUser, validate("query", AdminTrendsQuery), async (c) => {
    const { days } = c.req.valid("query");
    const now = new Date();
    const periodStart = utcMidnight(new Date(now.getTime() - (days - 1) * DAY_MS));
    const periodStartIso = periodStart.toISOString();

    // One query for daily active users across four activity tables. UNION (not UNION ALL)
    // collapses a (day, user_id) pair seen in more than one table, so the count is people.
    const activeRows = await rawSql<{ day: string; cnt: string }[]>`
      SELECT day::text AS day, COUNT(*) AS cnt FROM (
        SELECT date(completed_at) AS day, user_id FROM test_attempts
          WHERE completed_at >= ${periodStartIso} AND status = 'COMPLETED'
        UNION
        SELECT date(completed_at) AS day, user_id FROM drill_attempts
          WHERE completed_at >= ${periodStartIso}
        UNION
        SELECT date(completed_at) AS day, user_id FROM homework_attempts
          WHERE completed_at IS NOT NULL AND completed_at >= ${periodStartIso}
        UNION
        SELECT date(completed_at) AS day, user_id FROM lesson_completions
          WHERE completed_at >= ${periodStartIso}
      ) AS anon_1
      GROUP BY day
    `;
    const activeByDay = new Map(activeRows.map((r) => [r.day, Number(r.cnt)]));

    const daily = await Promise.all(
      Array.from({ length: days }, (_, i) => i).map(async (i) => {
        const dayStart = utcMidnight(new Date(now.getTime() - (days - 1 - i) * DAY_MS));
        const startIso = dayStart.toISOString();
        const endIso = new Date(dayStart.getTime() + DAY_MS).toISOString();
        const inDay = and(
          gte(test_attempts.completed_at, startIso),
          sql`${test_attempts.completed_at} < ${endIso}`,
          eq(test_attempts.status, "COMPLETED"),
        );

        const testsCompleted =
          (await db.select({ value: count() }).from(test_attempts).where(inDay))[0]?.value ?? 0;

        const avgScore = num(
          (
            await db
              .select({ avg: sql<string | null>`avg(${test_attempts.total_score})` })
              .from(test_attempts)
              .where(inDay)
          )[0]?.avg,
        );

        const newUsers =
          (
            await db
              .select({ value: count() })
              .from(users)
              .where(and(gte(users.created_at, startIso), sql`${users.created_at} < ${endIso}`))
          )[0]?.value ?? 0;

        const key = dayKey(dayStart);
        return {
          date: key,
          tests_completed: testsCompleted,
          average_score: avgScore ? round0(avgScore) : null,
          new_users: newUsers,
          active_users: activeByDay.get(key) ?? 0,
        };
      }),
    );

    return c.json({ daily, period_days: days });
  })

  /** The school-wide rating: every active student who did something in the period. */
  .get("/admin/weekly", adminUser, validate("query", AdminWeeklyQuery), async (c) => {
    const query = c.req.valid("query");
    const { group_id, page, page_size } = query;
    const scope =
      group_id !== undefined
        ? await groupScope(group_id)
        : { kind: "all" as const, id: null, name: null, memberIds: null };
    return c.json(await weeklyRating(scope, query, { page, pageSize: page_size }));
  })

  /**
   * Who came to the site, signed in or not.
   *
   * Three sources, and the page is careful to keep them apart:
   *
   *  - `site_visits`, written by middleware/traffic.ts, is the only thing that can see an
   *    *anonymous* visitor. It starts on the day that middleware was deployed; every earlier day
   *    reports `null`, not `0`.
   *  - `refresh_tokens` answers "which accounts opened the site", retroactively, because a token
   *    is issued at login and rotated on every refresh.
   *  - the four activity tables answer "which students actually did something", retroactively,
   *    with the same UNION /admin/trends uses.
   *
   * Days are Asia/Tashkent days, not UTC ones. /admin/trends buckets by UTC and is left alone:
   * it is a different page measuring a different thing, and its numbers are parity-verified.
   *
   * Every figure counts accounts that still exist. `refresh_tokens.user_id` and the activity
   * tables all cascade on delete, so deleting a student quietly lowers the days they were part
   * of — the page says so rather than pretending otherwise.
   */
  .get("/admin/traffic", adminUser, validate("query", AdminTrafficQuery), async (c) => {
    const { days } = c.req.valid("query");

    const today = reportDay();
    const anchor = Date.parse(today + "T00:00:00Z");
    const dayList = Array.from({ length: days }, (_, i) =>
      new Date(anchor - (days - 1 - i) * DAY_MS).toISOString().slice(0, 10),
    );
    const first = dayList[0]!;

    // A sargable guard on the raw timestamp, so an index can still narrow the scan. One day
    // wider than the window, to cover the shift the grouping expression applies afterwards.
    const guard = new Date(anchor - days * DAY_MS).toISOString();

    const [countedRows, sinceRow, loginRows, activeRows, totalStudents, rollup] = await Promise.all([
      rawSql<
        {
          day: string;
          visitors: string;
          signed_in: string;
          page_views: string;
          bots: string;
          web: string;
          mobile: string;
        }[]
      >`
        SELECT day::text AS day,
               COUNT(*) FILTER (WHERE NOT is_bot)                         AS visitors,
               COUNT(*) FILTER (WHERE NOT is_bot AND user_id IS NOT NULL) AS signed_in,
               COALESCE(SUM(hits) FILTER (WHERE NOT is_bot), 0)           AS page_views,
               COUNT(*) FILTER (WHERE is_bot)                             AS bots,
               COALESCE(SUM(hits) FILTER (WHERE NOT is_bot AND client = 'web'), 0)    AS web,
               COALESCE(SUM(hits) FILTER (WHERE NOT is_bot AND client = 'mobile'), 0) AS mobile
        FROM site_visits
        WHERE day >= ${first}::date AND day <= ${today}::date
        GROUP BY day
      `,
      rawSql<{ since: string | null }[]>`SELECT MIN(day)::text AS since FROM site_visits`,
      rawSql<{ day: string; cnt: string }[]>`
        SELECT date(created_at AT TIME ZONE ${REPORT_TZ})::text AS day,
               COUNT(DISTINCT user_id) AS cnt
        FROM refresh_tokens
        WHERE created_at >= ${guard}
        GROUP BY 1
      `,
      rawSql<{ day: string; cnt: string }[]>`
        SELECT a.day::text AS day, COUNT(DISTINCT a.user_id) AS cnt
        FROM (
          SELECT date(completed_at AT TIME ZONE ${REPORT_TZ}) AS day, user_id FROM test_attempts
            WHERE completed_at >= ${guard} AND status = 'COMPLETED'
          UNION
          SELECT date(completed_at AT TIME ZONE ${REPORT_TZ}) AS day, user_id FROM drill_attempts
            WHERE completed_at >= ${guard}
          UNION
          SELECT date(completed_at AT TIME ZONE ${REPORT_TZ}) AS day, user_id FROM homework_attempts
            WHERE completed_at IS NOT NULL AND completed_at >= ${guard}
          UNION
          SELECT date(completed_at AT TIME ZONE ${REPORT_TZ}) AS day, user_id FROM lesson_completions
            WHERE completed_at >= ${guard}
        ) AS a
        JOIN users u ON u.id = a.user_id AND u.role = 'STUDENT' AND u.is_active = true
        GROUP BY a.day
      `,
      db
        .select({ value: count() })
        .from(users)
        .where(and(eq(users.role, "STUDENT"), eq(users.is_active, true))),
      // Its own query rather than a slice of the series above: the rollup always looks back the
      // same 30 days, whatever window the chart happens to be drawn over.
      rawSql<{ d1: string; d7: string; d30: string }[]>`
        SELECT
          COUNT(DISTINCT a.user_id) FILTER (WHERE a.day = (now() AT TIME ZONE ${REPORT_TZ})::date) AS d1,
          COUNT(DISTINCT a.user_id) FILTER (WHERE a.day > (now() AT TIME ZONE ${REPORT_TZ})::date - interval '7 days') AS d7,
          COUNT(DISTINCT a.user_id) AS d30
        FROM (
          SELECT date(completed_at AT TIME ZONE ${REPORT_TZ}) AS day, user_id FROM test_attempts
            WHERE completed_at >= now() - interval '31 days' AND status = 'COMPLETED'
          UNION
          SELECT date(completed_at AT TIME ZONE ${REPORT_TZ}) AS day, user_id FROM drill_attempts
            WHERE completed_at >= now() - interval '31 days'
          UNION
          SELECT date(completed_at AT TIME ZONE ${REPORT_TZ}) AS day, user_id FROM homework_attempts
            WHERE completed_at IS NOT NULL AND completed_at >= now() - interval '31 days'
          UNION
          SELECT date(completed_at AT TIME ZONE ${REPORT_TZ}) AS day, user_id FROM lesson_completions
            WHERE completed_at >= now() - interval '31 days'
        ) AS a
        JOIN users u ON u.id = a.user_id AND u.role = 'STUDENT' AND u.is_active = true
        WHERE a.day > (now() AT TIME ZONE ${REPORT_TZ})::date - interval '30 days'
      `,
    ]);

    const counted = new Map(countedRows.map((r) => [r.day, r]));
    const logins = new Map(loginRows.map((r) => [r.day, Number(r.cnt)]));
    const active = new Map(activeRows.map((r) => [r.day, Number(r.cnt)]));
    const countingSince = sinceRow[0]?.since ?? null;

    const daily: TrafficDayOut[] = dayList.map((day) => {
      const row = counted.get(day);
      // A day at or after the counter started with no row really is zero — nobody came, or the
      // container was down. A day before it is `null`: we were not looking.
      const seen = countingSince !== null && day >= countingSince;
      return {
        date: day,
        visitors: row ? Number(row.visitors) : seen ? 0 : null,
        signed_in: row ? Number(row.signed_in) : seen ? 0 : null,
        anonymous: row ? Number(row.visitors) - Number(row.signed_in) : seen ? 0 : null,
        page_views: row ? Number(row.page_views) : seen ? 0 : null,
        logged_in_users: logins.get(day) ?? 0,
        active_students: active.get(day) ?? 0,
      };
    });

    const countedDays = daily.filter((d) => d.visitors !== null);
    const visitorTotal = countedDays.reduce((sum, d) => sum + (d.visitors ?? 0), 0);
    const signedInTotal = countedDays.reduce((sum, d) => sum + (d.signed_in ?? 0), 0);
    const peakDay = countedDays.reduce<TrafficDayOut | null>(
      (best, d) => (best === null || (d.visitors ?? 0) > (best.visitors ?? 0) ? d : best),
      null,
    );
    const sumOf = (key: "bots" | "web" | "mobile") =>
      countedRows.reduce((sum, r) => sum + Number(r[key]), 0);

    const total = totalStudents[0]?.value ?? 0;
    const active30 = Number(rollup[0]?.d30 ?? 0);
    const haveCounts = countedDays.length > 0;

    const out: AdminTrafficOut = {
      period_days: days,
      timezone: REPORT_TZ,
      counting_since: countingSince,
      daily,
      visitors: {
        today: daily[daily.length - 1]?.visitors ?? null,
        yesterday: daily.length > 1 ? (daily[daily.length - 2]?.visitors ?? null) : null,
        avg_daily: haveCounts ? round1(visitorTotal / countedDays.length) : null,
        peak: peakDay?.visitors ?? null,
        peak_date: peakDay?.date ?? null,
        signed_in_share: visitorTotal > 0 ? round1((signedInTotal / visitorTotal) * 100) : null,
        bots_excluded: haveCounts ? sumOf("bots") : null,
      },
      students: {
        total,
        active_today: Number(rollup[0]?.d1 ?? 0),
        active_7d: Number(rollup[0]?.d7 ?? 0),
        active_30d: active30,
        dormant_30d: Math.max(0, total - active30),
      },
      clients: haveCounts ? { web: sumOf("web"), mobile: sumOf("mobile") } : { web: null, mobile: null },
    };

    return c.json(out);
  })

  // =============================================================================================
  // Admin: score analytics + export
  // =============================================================================================

  .get("/admin/score-analytics", adminUser, validate("query", ScoreAnalyticsQuery), async (c) => {
    const q = c.req.valid("query");
    const where = and(eq(test_attempts.status, "COMPLETED"), ...scoreFilters(q));

    const total =
      (
        await db
          .select({ value: count() })
          .from(test_attempts)
          .innerJoin(users, eq(users.id, test_attempts.user_id))
          .innerJoin(tests, eq(tests.id, test_attempts.test_id))
          .where(where)
      )[0]?.value ?? 0;

    const orderCol =
      q.sort_by === "completed_at"
        ? test_attempts.completed_at
        : q.sort_by === "total_score"
          ? test_attempts.total_score
          : users.full_name;
    const ordering =
      q.sort_order === "desc" ? sql`${orderCol} desc nulls last` : sql`${orderCol} asc nulls last`;

    const rows = await db
      .select({
        user_id: users.id,
        full_name: users.full_name,
        email: users.email,
        test_id: tests.id,
        test_title: tests.title,
        total_score: test_attempts.total_score,
        rw: test_attempts.reading_writing_scaled_score,
        math: test_attempts.math_scaled_score,
        started_at: test_attempts.started_at,
        completed_at: test_attempts.completed_at,
      })
      .from(test_attempts)
      .innerJoin(users, eq(users.id, test_attempts.user_id))
      .innerJoin(tests, eq(tests.id, test_attempts.test_id))
      .where(where)
      .orderBy(ordering)
      .offset((q.page - 1) * q.page_size)
      .limit(q.page_size);

    const items: ScoreAnalyticsItem[] = rows.map((row) => ({
      user_id: row.user_id,
      user_name: row.full_name || row.email,
      user_email: row.email,
      test_id: row.test_id,
      test_title: row.test_title,
      total_score: row.total_score,
      reading_writing_score: row.rw,
      math_score: row.math,
      started_at: pyIsoformat(row.started_at),
      completed_at: pyIsoformat(row.completed_at),
      time_taken_minutes: minutesBetween(row.started_at, row.completed_at),
    }));

    // The summary is computed over the filtered set *before* sorting and pagination, so it
    // describes the whole selection rather than the page being shown.
    const summaryRow = (
      await db
        .select({
          total: count(test_attempts.id),
          avg: sql<string | null>`avg(${test_attempts.total_score})`,
          max: sql<number | null>`max(${test_attempts.total_score})`,
          min: sql<number | null>`min(${test_attempts.total_score})`,
          unique_users: sql<string>`count(distinct ${test_attempts.user_id})`,
        })
        .from(test_attempts)
        .innerJoin(users, eq(users.id, test_attempts.user_id))
        .innerJoin(tests, eq(tests.id, test_attempts.test_id))
        .where(where)
    )[0];
    const avg = num(summaryRow?.avg);

    return c.json({
      items,
      total,
      page: q.page,
      page_size: q.page_size,
      total_pages: Math.floor((total + q.page_size - 1) / q.page_size),
      summary: {
        total_attempts: summaryRow?.total ?? 0,
        average_score: avg ? round0(avg) : null,
        highest_score: num(summaryRow?.max),
        lowest_score: num(summaryRow?.min),
        unique_users: Number(summaryRow?.unique_users ?? 0),
      },
    });
  })

  .get(
    "/admin/score-analytics/export",
    adminUser,
    validate("query", ScoreAnalyticsExportQuery),
    async (c) => {
      const q = c.req.valid("query");
      const rows = await db
        .select({
          full_name: users.full_name,
          email: users.email,
          test_title: tests.title,
          total_score: test_attempts.total_score,
          rw: test_attempts.reading_writing_scaled_score,
          math: test_attempts.math_scaled_score,
          started_at: test_attempts.started_at,
          completed_at: test_attempts.completed_at,
        })
        .from(test_attempts)
        .innerJoin(users, eq(users.id, test_attempts.user_id))
        .innerJoin(tests, eq(tests.id, test_attempts.test_id))
        .where(and(eq(test_attempts.status, "COMPLETED"), ...scoreFilters(q)))
        .orderBy(desc(test_attempts.completed_at));

      if (q.format === "csv") {
        let out = csvRow([
          "Student Name",
          "Email",
          "Test",
          "Total Score",
          "Reading/Writing",
          "Math",
          "Date",
          "Time Taken (min)",
        ]);
        for (const row of rows) {
          const minutes = minutesBetween(row.started_at, row.completed_at);
          out += csvRow([
            row.full_name || row.email,
            row.email,
            row.test_title,
            row.total_score,
            row.rw,
            row.math,
            row.completed_at ? stamp(row.completed_at, true) : "",
            minutes || "",
          ]);
        }
        return c.body(out, 200, {
          "content-type": "text/csv; charset=utf-8",
          "content-disposition": "attachment; filename=score_analytics.csv",
        });
      }

      // "pdf" is printable HTML; the browser's own print dialog makes the PDF.
      let htmlRows = "";
      for (const row of rows) {
        const minutes = minutesBetween(row.started_at, row.completed_at);
        const taken = minutes === null ? "" : `${minutes} min`;
        htmlRows +=
          "<tr>\n" +
          `            <td>${escapeHtml(row.full_name || row.email)}</td>\n` +
          `            <td>${escapeHtml(row.test_title)}</td>\n` +
          `            <td><strong>${row.total_score === null ? "None" : row.total_score}</strong></td>\n` +
          `            <td>${row.rw || "-"}</td>\n` +
          `            <td>${row.math || "-"}</td>\n` +
          `            <td>${row.completed_at ? stamp(row.completed_at, false) : ""}</td>\n` +
          `            <td>${taken}</td>\n` +
          "        </tr>";
      }

      const html =
        "<!DOCTYPE html><html><head><title>Score Analytics Report</title>\n" +
        "    <style>body{font-family:Arial;margin:20px}table{border-collapse:collapse;width:100%}\n" +
        "    th,td{border:1px solid #ddd;padding:8px;text-align:left}th{background:#f5f5f5}\n" +
        "    h1{color:#333}</style></head><body>\n" +
        "    <h1>SAT Score Analytics Report</h1>\n" +
        `    <p>Total results: ${rows.length}</p>\n` +
        "    <table><tr><th>Student</th><th>Test</th><th>Total</th><th>R&amp;W</th><th>Math</th><th>Date</th><th>Time</th></tr>\n" +
        `    ${htmlRows}</table></body></html>`;

      return c.body(html, 200, { "content-type": "text/html; charset=utf-8" });
    },
  );

// ===============================================================================================
// Helpers
// ===============================================================================================

/** `dict.get(key, default)` — a key that is present but null yields null, not the default. */
function getOr(obj: Record<string, unknown>, key: string, fallback: unknown): unknown {
  return key in obj ? obj[key] : fallback;
}

/** The topic/question_count the generator tucked inside `skills`. */
function skillValue(skills: unknown, key: string, fallback: unknown): unknown {
  if (!skills || typeof skills !== "object" || Array.isArray(skills)) return null;
  const value = (skills as Record<string, unknown>)[key];
  return value === undefined ? fallback : value;
}

/**
 * Python's `int()`. Anything it would refuse raises here too, which is a 500 on both servers —
 * the model's JSON is not validated before this point.
 */
function pyInt(value: unknown): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("cannot convert float infinity to integer");
    return Math.trunc(value);
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (!/^[+-]?\d+$/.test(text)) {
      throw new Error(`invalid literal for int() with base 10: '${value}'`);
    }
    return Number(text);
  }
  const kind = value === null ? "NoneType" : Array.isArray(value) ? "list" : typeof value;
  throw new Error(`int() argument must be a string, a bytes-like object or a real number, not '${kind}'`);
}

/** `str(float)` the way Python prints it inside an f-string: 91.0, not 91. */
function pyNumber(value: number): string {
  return Number.isInteger(value) ? `${value}.0` : String(value);
}

/** `str(dict)` for the prompt — Python's repr, with single quotes. */
function pyRepr(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "number") return pyNumber(value);
  if (typeof value === "string") return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
  if (Array.isArray(value)) return `[${value.map(pyRepr).join(", ")}]`;
  const entries = Object.entries(value as Record<string, unknown>);
  return `{${entries.map(([k, v]) => `${pyRepr(k)}: ${pyRepr(v)}`).join(", ")}}`;
}

/**
 * `datetime.strptime(value, "%Y-%m-%d")` — four-digit year, one-or-two-digit month and day,
 * nothing else in the string, and the date has to exist.
 */
function parseExamDate(value: string): Date | null {
  const m = /^(\d{4})-(1[0-2]|0[1-9]|[1-9])-(3[01]|[12]\d|0[1-9]|[1-9])$/.exec(value);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return date;
}

/** `int((completed_at - started_at).total_seconds() / 60)` — truncated, not rounded. */
function minutesBetween(started: string | null, completed: string | null): number | null {
  if (!started || !completed) return null;
  const a = Date.parse(iso(started) ?? "");
  const b = Date.parse(iso(completed) ?? "");
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.trunc((b - a) / 60_000);
}

/** `strftime("%Y-%m-%d %H:%M")` / `strftime("%Y-%m-%d")` in UTC. */
function stamp(value: string, withTime: boolean): string {
  const text = iso(value);
  if (!text) return "";
  return withTime ? `${text.slice(0, 10)} ${text.slice(11, 16)}` : text.slice(0, 10);
}

/** Python's `html.escape(s)` — quote=True, so both quote characters go too. */
function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#x27;");
}

/** csv.writer's default dialect: QUOTE_MINIMAL, doubled quotes, CRLF line terminator. */
function csvRow(values: unknown[]): string {
  return values.map(csvField).join(",") + "\r\n";
}

function csvField(value: unknown): string {
  if (value === null || value === undefined) return "";
  const text = typeof value === "string" ? value : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * The filter set shared by /admin/score-analytics and its export. A date or time the parser
 * cannot read is *skipped*, not rejected — the original swallows the ValueError.
 */
function scoreFilters(q: {
  start_date?: string;
  end_date?: string;
  start_time?: string;
  end_time?: string;
  min_score?: number;
  max_score?: number;
  test_id?: number;
  user_id?: number;
  user_search?: string;
}) {
  const filters = [];

  if (q.start_date) {
    const start = parseExamDate(q.start_date);
    if (start) filters.push(gte(test_attempts.completed_at, start.toISOString()));
  }
  if (q.end_date) {
    const end = parseExamDate(q.end_date);
    if (end) {
      const endOfDay = new Date(end.getTime() + 23 * 3600_000 + 59 * 60_000 + 59_000);
      filters.push(lte(test_attempts.completed_at, endOfDay.toISOString()));
    }
  }
  if (q.start_time) {
    const minutes = parseClock(q.start_time);
    if (minutes !== null) {
      filters.push(
        sql`extract(hour from ${test_attempts.completed_at}) * 60 + extract(minute from ${test_attempts.completed_at}) >= ${minutes}`,
      );
    }
  }
  if (q.end_time) {
    const minutes = parseClock(q.end_time);
    if (minutes !== null) {
      filters.push(
        sql`extract(hour from ${test_attempts.completed_at}) * 60 + extract(minute from ${test_attempts.completed_at}) <= ${minutes}`,
      );
    }
  }
  if (q.min_score !== undefined) filters.push(gte(test_attempts.total_score, q.min_score));
  if (q.max_score !== undefined) filters.push(lte(test_attempts.total_score, q.max_score));
  if (q.test_id) filters.push(eq(test_attempts.test_id, q.test_id));
  if (q.user_id) filters.push(eq(test_attempts.user_id, q.user_id));
  if (q.user_search) {
    const pattern = `%${q.user_search}%`;
    filters.push(or(ilike(users.full_name, pattern), ilike(users.email, pattern))!);
  }

  return filters;
}

/** `map(int, value.split(":"))` — exactly two parts, both integers, or the filter is dropped. */
function parseClock(value: string): number | null {
  const parts = value.split(":");
  if (parts.length !== 2) return null;
  try {
    const [h, m] = [pyInt(parts[0]), pyInt(parts[1])];
    return h * 60 + m;
  } catch {
    return null;
  }
}
