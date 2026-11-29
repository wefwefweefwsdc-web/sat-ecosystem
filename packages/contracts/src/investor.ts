/**
 * The investor dashboard - GET /analytics/investor/{overview,funnel,cohorts} - and the share links
 * an admin mints for it (/analytics/investor/links).
 *
 * Unlike the rest of analytics, the dashboard's responses are Zod schemas as well as types: the
 * spec names `InvestorDashboardResponseSchema`, and the tests parse a live response with it, so the
 * shape is checked rather than only described. The API itself never parses its own output. Fields
 * are snake_case like every other response here; money is whole so'm (UZS), never tiyin; days and
 * months are Tashkent days and months, as on the traffic and subscription pages.
 *
 * Every number says what it is and what it is not, because an investor reads these more literally
 * than anyone on the team does.
 */
import { z } from "zod";
import { queryPattern } from "./query";

// === Requests ===

/**
 * 30d / 90d: the days ending today. ytd: since 1 January. 12m: the twelve months ending with the
 * current one. all: since the first account or sale.
 */
export const INVESTOR_PERIODS = ["30d", "90d", "ytd", "12m", "all"] as const;
export type InvestorPeriod = (typeof INVESTOR_PERIODS)[number];

export const InvestorQuery = z.object({
  period: queryPattern<InvestorPeriod>("^(30d|90d|ytd|12m|all)$", "12m"),
});
export type InvestorQuery = z.infer<typeof InvestorQuery>;

/** POST /analytics/investor/links - admin only. */
export const InvestorLinkCreate = z.object({
  label: z.string().trim().min(1).max(120),
  expires_in_days: z.number().int().min(1).max(90).default(14),
});
export type InvestorLinkCreate = z.infer<typeof InvestorLinkCreate>;

// === Responses ===

const count = () => z.number().int().nonnegative();
/** Whole so'm. */
const som = () => z.number().int();
/** A percentage to one decimal; null when what it divides by is zero. */
const percent = () => z.number().nullable();

/** day for 30d, week (Monday-first) for 90d, month for the rest. */
export const InvestorGranularity = z.enum(["day", "week", "month"]);
export type InvestorGranularity = z.infer<typeof InvestorGranularity>;

export const InvestorSummarySchema = z.object({
  /** Student accounts: no staff, no testers, and no generated school seat nobody has signed into. */
  total_users: count(),
  /** Generated school seats never signed into - issued, not used, and not in total_users. */
  seats_unused: count(),
  /**
   * People with live paid access today: Payme, a panel sale, or a sheet sale that has not ended.
   * Never the free week, never access an admin granted without a sale (see disclosures.free_grants).
   */
  active_subscribers: count(),
  /** active_subscribers / total_users. */
  paying_user_pct: percent(),
  /** Monthly recurring revenue today: every live paid access at its price spread over the months it covers. */
  mrr: som(),
  /** mrr × 12. */
  arr: som(),
  /** MRR against the same moment one month earlier. */
  mrr_mom_pct: percent(),
  /** Money received in the period (cash basis), every source. */
  gross_revenue: som(),
  /** Average daily active students over the last 30 days - not the period. */
  dau: z.number(),
  /** Distinct active students over the last 30 days - not the period. */
  mau: count(),
  /** dau / mau. */
  stickiness_pct: percent(),
  /** Mean of (latest − first) full-test score, over students with two or more whose latest is in the period. */
  avg_score_improvement: z.number().nullable(),
  median_score_improvement: z.number().nullable(),
  /** How many students those two are over. */
  score_sample: count(),
});
export type InvestorSummary = z.infer<typeof InvestorSummarySchema>;

export const InvestorGrowthPointSchema = z.object({
  /** The bucket's first day, YYYY-MM-DD. */
  date: z.string(),
  /** Students who registered in the bucket, counted as total_users is. */
  new_users: count(),
  /** Average daily active students over the bucket's days so far. */
  dau: z.number(),
  /** Distinct active students in the 30 days ending on the bucket's last day (today, for the current one). */
  mau: count(),
});
export type InvestorGrowthPoint = z.infer<typeof InvestorGrowthPointSchema>;

export const InvestorMethodSplitSchema = z.object({
  payme: som(),
  cash: som(),
  card: som(),
  bank: som(),
  other: som(),
});
export const InvestorSourceSplitSchema = z.object({
  payme: som(),
  admin_panel: som(),
  sheet: som(),
});

export const InvestorRevenuePointSchema = z.object({
  /** YYYY-MM. Whole months that overlap the period; the current month is month-to-date. */
  month: z.string(),
  revenue: som(),
  /** Distinct people who paid that month. */
  paying_users: count(),
  /** revenue / paying_users: revenue per PAYING user (ARPPU), not per registered one. Null when nobody paid. */
  arpu: z.number().nullable(),
  by_method: InvestorMethodSplitSchema,
  by_source: InvestorSourceSplitSchema,
});
export type InvestorRevenuePoint = z.infer<typeof InvestorRevenuePointSchema>;

export const InvestorMrrPointSchema = z.object({
  /** YYYY-MM: MRR at the month's end, rebuilt from payment records; the current month's is today's `mrr`. */
  month: z.string(),
  mrr: som(),
});
export type InvestorMrrPoint = z.infer<typeof InvestorMrrPointSchema>;

export const InvestorFunnelSchema = z.object({
  /**
   * Visitor-days in the period: one per browser per day, bots excluded - not unique people. Null
   * when no visits had been counted yet in the period.
   */
  visitors: count().nullable(),
  /** Students who registered in the period; each later stage counts within this group. */
  registered: count(),
  /** ...of whom finished a full-length test or sat a proctored mock. */
  attempted_mock: count(),
  /** ...of whom started the free week. */
  activated_trial: count(),
  /** ...of whom have paid at least once, by any route. */
  paid_customer: count(),
  /** paid_customer / registered. */
  conversion_rate: percent(),
});
export type InvestorFunnel = z.infer<typeof InvestorFunnelSchema>;

export const InvestorScoreBinSchema = z.object({
  /** Inclusive lower bound in points; null for the open-ended bottom bin. */
  from: z.number().int().nullable(),
  /** Exclusive upper bound; null for the open-ended top bin. */
  to: z.number().int().nullable(),
  label: z.string(),
  count: count(),
});
export type InvestorScoreBin = z.infer<typeof InvestorScoreBinSchema>;

export const InvestorAcademicImpactSchema = z.object({
  avg_initial_score: z.number().nullable(),
  avg_current_score: z.number().nullable(),
  mean_improvement: z.number().nullable(),
  median_improvement: z.number().nullable(),
  students: count(),
  /** Always the same ten bins, 50 points wide, from "under −100" to "300+". */
  score_growth_distribution: z.array(InvestorScoreBinSchema),
});
export type InvestorAcademicImpact = z.infer<typeof InvestorAcademicImpactSchema>;

export const InvestorEngagementSchema = z.object({
  /** Tests finished in the period, any length. */
  completed_exams: count(),
  /** ...of which full-length, with a total score. */
  completed_full_exams: count(),
  /** Average minutes spent in the modules of a finished full-length test - the honest stand-in for a session length. */
  avg_full_exam_minutes: z.number().nullable(),
  drills: count(),
  book_lessons: count(),
  homework: count(),
  vocab: count(),
});
export type InvestorEngagement = z.infer<typeof InvestorEngagementSchema>;

export const InvestorDisclosuresSchema = z.object({
  /** Imported sheet sales with no date: in all-time revenue, in no month, and in no shorter period. */
  undated_revenue: z.object({ count: count(), sum: som() }),
  /** Live ledger sales with no start date, whose months are estimated from the plan's monthly price. */
  unwindowed_ledger: z.object({ count: count(), sum: som() }),
  /** Live access an admin granted without a recorded sale: not paying, not in MRR. */
  free_grants: count(),
  /** The first day visits were counted, YYYY-MM-DD, or null. */
  visits_counting_since: z.string().nullable(),
});
export type InvestorDisclosures = z.infer<typeof InvestorDisclosuresSchema>;

/** GET /analytics/investor/overview */
export const InvestorDashboardResponseSchema = z.object({
  period: z.enum(INVESTOR_PERIODS),
  granularity: InvestorGranularity,
  /** First and last Tashkent day of the window, YYYY-MM-DD. */
  from: z.string(),
  to: z.string(),
  /** When these numbers were computed; they are cached for up to 15 minutes. */
  generated_at: z.string(),
  currency: z.literal("UZS"),
  summary: InvestorSummarySchema,
  growth_series: z.array(InvestorGrowthPointSchema),
  revenue_series: z.array(InvestorRevenuePointSchema),
  mrr_series: z.array(InvestorMrrPointSchema),
  funnel: InvestorFunnelSchema,
  academic_impact: InvestorAcademicImpactSchema,
  engagement: InvestorEngagementSchema,
  disclosures: InvestorDisclosuresSchema,
});
export type InvestorDashboardResponse = z.infer<typeof InvestorDashboardResponseSchema>;

/** GET /analytics/investor/funnel */
export const InvestorFunnelResponseSchema = InvestorFunnelSchema.extend({
  period: z.enum(INVESTOR_PERIODS),
  from: z.string(),
  to: z.string(),
  generated_at: z.string(),
});
export type InvestorFunnelResponse = z.infer<typeof InvestorFunnelResponseSchema>;

export const InvestorCohortSchema = z.object({
  /** Signup month, YYYY-MM. */
  month: z.string(),
  size: count(),
  /**
   * Always twelve entries: [k] is the share of the cohort active in month k after signing up
   * (0 = the signup month itself). Null for months not reached yet.
   */
  retention: z.array(z.number().nullable()),
});
export type InvestorCohort = z.infer<typeof InvestorCohortSchema>;

/** GET /analytics/investor/cohorts - the signup months in the period, the latest twelve at most. */
export const InvestorCohortsResponseSchema = z.object({
  period: z.enum(INVESTOR_PERIODS),
  generated_at: z.string(),
  cohorts: z.array(InvestorCohortSchema),
});
export type InvestorCohortsResponse = z.infer<typeof InvestorCohortsResponseSchema>;

export type InvestorLinkStatus = "active" | "expired" | "revoked";

/** A share link as the admin sees it afterwards: never the token, never its hash. */
export interface InvestorLinkOut {
  id: number;
  label: string;
  created_by_name: string | null;
  created_at: string;
  expires_at: string;
  revoked_at: string | null;
  last_opened_at: string | null;
  open_count: number;
  status: InvestorLinkStatus;
}

/** POST /analytics/investor/links - the only response that ever carries the token. */
export interface InvestorLinkCreated extends InvestorLinkOut {
  token: string;
  /** `<site>/investor#t=<token>`: the token rides in the fragment, which no server log and no Referer ever sees. */
  url: string;
}
