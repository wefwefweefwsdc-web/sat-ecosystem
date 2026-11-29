/**
 * The schemas backend/app/api/v1/endpoints/analytics.py declares inline — the dashboard, the
 * leaderboard, notifications, AI study plans, and the admin reporting surface.
 *
 * Almost nothing here is a Pydantic *response* model: the Python routes return bare dicts, so
 * the response shapes below are TypeScript interfaces (produced, never parsed) and the Zod
 * schemas cover only what a client sends.
 */
import { z } from "zod";
import { pyDate } from "./datetime";
import { queryBool, queryInt, queryIntDefault, queryPattern } from "./query";

// === Requests ===

/** POST /analytics/study-plans/generate. `exam_date` is a plain str; the route parses it. */
export const GeneratePlanRequest = z.object({
  exam_date: z.string(),
  target_score: z.number().int().nullable().default(null),
});
export type GeneratePlanRequest = z.infer<typeof GeneratePlanRequest>;

export const ScoreHistoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type ScoreHistoryQuery = z.infer<typeof ScoreHistoryQuery>;

export const LeaderboardQuery = z.object({
  sort_by: queryPattern("^(score|points|streak)$", "score"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type LeaderboardQuery = z.infer<typeof LeaderboardQuery>;

export const NotificationListQuery = z.object({
  /** Plain `bool = False`, so an absent value is False rather than "unset". */
  unread_only: queryBool.transform((v) => v ?? false),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type NotificationListQuery = z.infer<typeof NotificationListQuery>;

export const PlatformAnalyticsQuery = z.object({
  period_type: queryPattern("^(daily|weekly|monthly)$", "daily"),
  days: z.coerce.number().int().min(1).max(365).default(30),
});
export type PlatformAnalyticsQuery = z.infer<typeof PlatformAnalyticsQuery>;

export const AdminUsersAnalyticsQuery = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
});
export type AdminUsersAnalyticsQuery = z.infer<typeof AdminUsersAnalyticsQuery>;

/** `days` starts at 7 here, not 1 — the trend chart needs a week to draw anything. */
export const AdminTrendsQuery = z.object({
  days: z.coerce.number().int().min(7).max(365).default(30),
});
export type AdminTrendsQuery = z.infer<typeof AdminTrendsQuery>;

/**
 * /analytics/admin/traffic — who came to the site, signed in or not.
 *
 * `queryIntDefault` rather than `z.coerce.number()`: `?days=abc` must be a 422, and coercion
 * would quietly make it NaN.
 */
export const AdminTrafficQuery = z.object({
  days: queryIntDefault(30, { ge: 7, le: 365 }),
});
export type AdminTrafficQuery = z.infer<typeof AdminTrafficQuery>;

/**
 * One row per calendar day, newest last.
 *
 * The first four are *counted* by middleware/traffic.ts and are `null` for any day before that
 * middleware was deployed — a null is "we were not looking", which is not the same statement as
 * a zero. The last two are *derived* from tables the platform has always written, so they are
 * populated for the whole window.
 */
export interface TrafficDayOut {
  date: string;
  /** Distinct visitors. Hashes are salted per day, so these cannot be summed into a unique
   *  visitor count across days — a total over the window would be visits, not people. */
  visitors: number | null;
  signed_in: number | null;
  anonymous: number | null;
  page_views: number | null;
  /** Distinct accounts that obtained or rotated a token that day: "opened the site". */
  logged_in_users: number;
  /** Distinct students who finished a test, drill, homework or lesson: "actually used it". */
  active_students: number;
}

export interface AdminTrafficOut {
  period_days: number;
  /** The calendar `date` is expressed in — Asia/Tashkent, not UTC. */
  timezone: string;
  /** First day with counted data, or null if the counter has never run. */
  counting_since: string | null;
  daily: TrafficDayOut[];
  visitors: {
    today: number | null;
    yesterday: number | null;
    /** Mean over the counted days only, so the first partial week does not drag it down. */
    avg_daily: number | null;
    peak: number | null;
    peak_date: string | null;
    /** Percent of counted visitors who were signed in, over the whole window. */
    signed_in_share: number | null;
    bots_excluded: number | null;
  };
  students: {
    /** role=STUDENT and is_active — the denominator every share below is out of. */
    total: number;
    active_today: number;
    active_7d: number;
    active_30d: number;
    /** total − active_30d: registered, not deleted, and did nothing this month. */
    dormant_30d: number;
  };
  clients: { web: number | null; mobile: number | null };
}

/**
 * The filter set shared by /admin/score-analytics and its export. Dates are `YYYY-MM-DD` and
 * times `HH:mm`, both declared `str | None` in Python: an unparseable value is *ignored*, not
 * rejected, so the filter simply does not apply.
 */
const scoreAnalyticsFilters = {
  start_date: z.string().optional(),
  end_date: z.string().optional(),
  start_time: z.string().optional(),
  end_time: z.string().optional(),
  min_score: z.coerce.number().int().optional(),
  max_score: z.coerce.number().int().optional(),
  test_id: z.coerce.number().int().optional(),
  user_id: z.coerce.number().int().optional(),
  user_search: z.string().optional(),
};

export const ScoreAnalyticsQuery = z.object({
  ...scoreAnalyticsFilters,
  sort_by: queryPattern(
    "^(completed_at|total_score|user_name)$",
    "completed_at",
  ),
  sort_order: queryPattern("^(asc|desc)$", "desc"),
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
});
export type ScoreAnalyticsQuery = z.infer<typeof ScoreAnalyticsQuery>;

export const ScoreAnalyticsExportQuery = z.object({
  format: queryPattern("^(csv|pdf)$", "csv"),
  ...scoreAnalyticsFilters,
});
export type ScoreAnalyticsExportQuery = z.infer<
  typeof ScoreAnalyticsExportQuery
>;

// === Response shapes (types only — these are produced, never parsed) ===

export interface PublicStats {
  total_users: number;
  tests_completed: number;
  avg_score: number | null;
}

/**
 * The `analytics` key of the dashboard is the StudentAnalytics row itself, handed to
 * jsonable_encoder — so every column appears, timestamps as `isoformat()` strings.
 */
export interface StudentAnalyticsRow {
  id: number;
  user_id: number;
  total_tests_taken: number;
  total_questions_answered: number;
  total_study_time_minutes: number;
  first_score: number | null;
  highest_score: number | null;
  latest_score: number | null;
  average_score: number | null;
  score_improvement: number | null;
  reading_writing_avg: number | null;
  math_avg: number | null;
  domain_performance: unknown;
  skill_performance: unknown;
  weak_domains: unknown;
  weak_skills: unknown;
  strong_domains: unknown;
  strong_skills: unknown;
  avg_time_per_question_seconds: number | null;
  avg_time_per_test_minutes: number | null;
  current_streak_days: number;
  longest_streak_days: number;
  last_activity_date: string | null;
  predicted_score: number | null;
  last_calculated_at: string;
  created_at: string;
  updated_at: string;
}

export interface DashboardScorePoint {
  date: string;
  total: number | null;
  rw: number | null;
  math: number | null;
}

export interface DashboardStats {
  tests_completed: number;
  average_score: number | null;
  best_score: number | null;
  total_questions_answered: number;
  accuracy_rate: number | null;
  study_streak: number;
  drill_sessions: number;
  analytics: StudentAnalyticsRow | null;
  score_history: DashboardScorePoint[];
  weekly_summary: {
    study_time_minutes: number;
    sessions_count: number;
    questions_answered: number;
    questions_correct: number;
  };
}

export interface ScoreHistoryItem {
  id: number;
  test_attempt_id: number;
  total_score: number | null;
  reading_writing_score: number | null;
  math_score: number | null;
  recorded_at: string;
}

export interface DomainPerformanceItem {
  domain: string;
  total: number;
  correct: number;
  percentage: number;
}

export interface LeaderboardEntry {
  rank: number;
  user_id: number;
  user_name: string;
  avatar_url: string | null;
  level: number;
  total_points: number;
  average_score: number;
  tests_taken: number;
  current_streak: number;
}

export interface NotificationItem {
  id: number;
  title: string;
  message: string;
  type: string;
  action_url: string | null;
  is_read: boolean;
  created_at: string;
}

export interface StudyPlanSummary {
  id: number;
  title: string;
  description: string | null;
  target_score: number | null;
  target_date: string | null;
  total_tasks: number;
  completed_tasks: number;
  progress_percent: number;
  is_active: boolean;
  is_ai_generated: boolean;
}

export interface StudyPlanTaskView {
  id: number;
  title: string;
  description: string | null;
  task_type?: string;
  target_id?: number | null;
  due_date?: string | null;
  day_of_week: number | null;
  estimated_minutes: number | null;
  is_completed: boolean;
  completed_at?: string | null;
  domain: string | null;
  topic?: unknown;
  question_count?: unknown;
  order_index: number;
  skills?: unknown;
}

export interface ScoreAnalyticsItem {
  user_id: number;
  user_name: string;
  user_email: string;
  test_id: number;
  test_title: string;
  total_score: number | null;
  reading_writing_score: number | null;
  math_score: number | null;
  started_at: string | null;
  completed_at: string | null;
  time_taken_minutes: number | null;
}

// ---------------------------------------------------------------------------------------------
// Weekly monitoring: homeworks done and vocabulary quizzes passed, per pupil per week
// ---------------------------------------------------------------------------------------------

/** The points a week's work earns on the rating. Ties break on the average homework score. */
export const WEEKLY_HOMEWORK_POINTS = 10;
export const WEEKLY_VOCAB_POINTS = 5;

/** The span a rating covers: a Monday-to-Sunday week, a calendar month, or any run of days. */
export type RatingPeriod = "week" | "month" | "range";
/** The longest custom range, in days. */
export const RATING_MAX_RANGE_DAYS = 366;

/**
 * Which span to rate, Asia/Tashkent days throughout. `period` defaults to `week`. For a week or
 * a month, `date` is any day inside it (`week` is its older name); absent means the current
 * one. A `range` takes `from` and `to`, both inclusive. Every route answers with the span it
 * settled on, so the client never does calendar arithmetic of its own.
 */
const ratingPeriodFields = {
  week: pyDate(),
  period: queryPattern<RatingPeriod>("^(week|month|range)$", "week"),
  date: pyDate(),
  from: pyDate(),
  to: pyDate(),
};

export const WeeklyQuery = z.object(ratingPeriodFields);
export type WeeklyQuery = z.infer<typeof WeeklyQuery>;

/** A pupil's own view: which of their groups to rank against. Absent → their first group. */
export const StudentWeeklyQuery = z.object({
  ...ratingPeriodFields,
  group_id: queryInt({ ge: 1 }),
});
export type StudentWeeklyQuery = z.infer<typeof StudentWeeklyQuery>;

/** The admin's view: one group, or every pupil who did anything in the period, paginated. */
export const AdminWeeklyQuery = z.object({
  ...ratingPeriodFields,
  group_id: queryInt({ ge: 1 }),
  page: queryIntDefault(1, { ge: 1 }),
  page_size: queryIntDefault(50, { ge: 1, le: 200 }),
});
export type AdminWeeklyQuery = z.infer<typeof AdminWeeklyQuery>;

export interface WeeklyRatingEntry {
  /** Competition rank (1, 2, 2, 4). Null for a pupil who scored nothing in the period. */
  rank: number | null;
  previous_rank: number | null;
  /** previous_rank − rank: positive means the pupil climbed. Null unless both exist. */
  rank_change: number | null;
  student_id: number;
  full_name: string | null;
  avatar_url: string | null;
  /** Distinct homeworks with a submitted attempt this week. */
  homeworks_done: number;
  /** Of those, how many reached the pass mark (70%) on their best attempt. */
  homeworks_passed: number;
  avg_homework_pct: number | null;
  math_vocab_passed: number;
  rw_vocab_passed: number;
  vocab_passed: number;
  score: number;
  /** Tashkent days in the period with a homework submitted or a vocabulary quiz taken. */
  active_days: number;
}

export interface RatingSpan {
  from: string;
  to: string;
}

export interface WeeklyRatingResponse {
  period: RatingPeriod;
  /** The first and last day of the period, inclusive. */
  start: string;
  end: string;
  /** The span before, compared against for `rank_change`. */
  prev: RatingSpan;
  /** The span after; null while it has not started. */
  next: RatingSpan | null;
  /** Days in the period, and how many of them have begun (today counts). */
  days: number;
  elapsed_days: number;
  /** The older names of `start`, `end`, `prev.from` and `next.from`. */
  week_start: string;
  week_end: string;
  prev_week: string;
  next_week: string | null;
  scope: { kind: "group" | "class" | "all"; id: number | null; name: string | null };
  summary: {
    members: number;
    active: number;
    homeworks_done: number;
    vocab_passed: number;
    avg_homework_pct: number | null;
  };
  entries: WeeklyRatingEntry[];
  total: number;
  page: number;
  page_size: number;
  /** The pupil's own groups (student view only), for the group picker. */
  groups?: { id: number; name: string }[];
  /** The caller's own row (student view only), even when it is off the page. */
  me?: WeeklyRatingEntry | null;
}
