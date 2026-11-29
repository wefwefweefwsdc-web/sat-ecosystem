/**
 * Hand-copied from packages/contracts/src/investor.ts - web/ never imports @sat/contracts, so keep
 * the two in step. snake_case like the API; money in whole so'm (UZS); days and months in Tashkent
 * time.
 */
export const INVESTOR_PERIODS = ['30d', '90d', 'ytd', '12m', 'all'] as const;
export type InvestorPeriod = (typeof INVESTOR_PERIODS)[number];
export const DEFAULT_INVESTOR_PERIOD: InvestorPeriod = '12m';

export const INVESTOR_PERIOD_LABELS: Record<InvestorPeriod, string> = {
  '30d': '30 days',
  '90d': '90 days',
  ytd: 'Year to date',
  '12m': '12 months',
  all: 'All time',
};

export const INVESTOR_PERIOD_SHORT: Record<InvestorPeriod, string> = {
  '30d': '30D',
  '90d': '90D',
  ytd: 'YTD',
  '12m': '12M',
  all: 'All',
};

export type InvestorGranularity = 'day' | 'week' | 'month';

export interface InvestorSummary {
  total_users: number;
  seats_unused: number;
  active_subscribers: number;
  paying_user_pct: number | null;
  mrr: number;
  arr: number;
  mrr_mom_pct: number | null;
  gross_revenue: number;
  dau: number;
  mau: number;
  stickiness_pct: number | null;
  avg_score_improvement: number | null;
  median_score_improvement: number | null;
  score_sample: number;
}

export interface InvestorGrowthPoint {
  date: string;
  new_users: number;
  dau: number;
  mau: number;
}

export interface InvestorMethodSplit {
  payme: number;
  cash: number;
  card: number;
  bank: number;
  other: number;
}

export interface InvestorSourceSplit {
  payme: number;
  admin_panel: number;
  sheet: number;
}

export interface InvestorRevenuePoint {
  month: string;
  revenue: number;
  paying_users: number;
  arpu: number | null;
  by_method: InvestorMethodSplit;
  by_source: InvestorSourceSplit;
}

export interface InvestorMrrPoint {
  month: string;
  mrr: number;
}

export interface InvestorFunnel {
  visitors: number | null;
  registered: number;
  attempted_mock: number;
  activated_trial: number;
  paid_customer: number;
  conversion_rate: number | null;
}

export interface InvestorScoreBin {
  from: number | null;
  to: number | null;
  label: string;
  count: number;
}

export interface InvestorAcademicImpact {
  avg_initial_score: number | null;
  avg_current_score: number | null;
  mean_improvement: number | null;
  median_improvement: number | null;
  students: number;
  score_growth_distribution: InvestorScoreBin[];
}

export interface InvestorEngagement {
  completed_exams: number;
  completed_full_exams: number;
  avg_full_exam_minutes: number | null;
  drills: number;
  book_lessons: number;
  homework: number;
  vocab: number;
}

export interface InvestorDisclosures {
  undated_revenue: { count: number; sum: number };
  unwindowed_ledger: { count: number; sum: number };
  free_grants: number;
  visits_counting_since: string | null;
}

export interface InvestorDashboardResponse {
  period: InvestorPeriod;
  granularity: InvestorGranularity;
  from: string;
  to: string;
  generated_at: string;
  currency: 'UZS';
  summary: InvestorSummary;
  growth_series: InvestorGrowthPoint[];
  revenue_series: InvestorRevenuePoint[];
  mrr_series: InvestorMrrPoint[];
  funnel: InvestorFunnel;
  academic_impact: InvestorAcademicImpact;
  engagement: InvestorEngagement;
  disclosures: InvestorDisclosures;
}

export interface InvestorFunnelResponse extends InvestorFunnel {
  period: InvestorPeriod;
  from: string;
  to: string;
  generated_at: string;
}

export interface InvestorCohort {
  month: string;
  size: number;
  retention: (number | null)[];
}

export interface InvestorCohortsResponse {
  period: InvestorPeriod;
  generated_at: string;
  cohorts: InvestorCohort[];
}

export type InvestorLinkStatus = 'active' | 'expired' | 'revoked';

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

export interface InvestorLinkCreated extends InvestorLinkOut {
  token: string;
  url: string;
}

export interface InvestorLinkCreate {
  label: string;
  expires_in_days: number;
}

export const INVESTOR_LINK_EXPIRY_DAYS = [7, 14, 30, 60, 90] as const;
export const DEFAULT_INVESTOR_LINK_DAYS = 14;
