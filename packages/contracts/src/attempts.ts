/**
 * Port of the attempt-related schemas in backend/app/schemas/test.py and the inline
 * request models at the top of backend/app/api/v1/endpoints/attempts.py.
 */
import { z } from "zod";
import { PyBool } from "./common";
// The question / module / passage shapes are declared once, with the rest of schemas/test.py, in ./tests.
import type { QuestionStudentView, TestModuleWithQuestions } from "./tests";

export const SAT_SECTIONS = ["reading_writing", "math"] as const;
export const SAT_MODULES = ["module_1", "module_2"] as const;
export const MODULE_DIFFICULTIES = ["standard", "easier", "harder"] as const;
export const ATTEMPT_STATUSES = [
  "in_progress",
  "completed",
  "abandoned",
  "timed_out",
] as const;
export const TEST_SCOPES = [
  "full",
  "rw_only",
  "math_only",
  "single_module",
] as const;

// === Starting an attempt ===

/** `time_multiplier` is 1, 1.5 or 2 (extended time); FastAPI does not constrain it further. */
export const TestConfigRequest = z.object({
  time_multiplier: z.number().default(1.0),
  scope: z.string().default("full"),
  selected_module_id: z.number().int().nullable().default(null),
});
export type TestConfigRequest = z.infer<typeof TestConfigRequest>;

export const StartTestWithConfigRequest = z.object({
  test_id: z.number().int(),
  config: TestConfigRequest.nullable().default(null),
});
export type StartTestWithConfigRequest = z.infer<
  typeof StartTestWithConfigRequest
>;

// === Submitting a module ===

export const SubmitAnswerRequest = z.object({
  question_id: z.number().int(),
  answer: z.string().nullable().default(null),
  time_spent_seconds: z.number().int().nullable().default(null),
  is_flagged: PyBool.default(false),
});
export type SubmitAnswerRequest = z.infer<typeof SubmitAnswerRequest>;

export const SubmitModuleRequest = z.object({
  module_id: z.number().int(),
  answers: z.array(SubmitAnswerRequest),
  time_spent_seconds: z.number().int(),
});
export type SubmitModuleRequest = z.infer<typeof SubmitModuleRequest>;

// === Listing ===

export const AttemptListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  status_filter: z.enum(ATTEMPT_STATUSES).optional(),
});
export type AttemptListQuery = z.infer<typeof AttemptListQuery>;

// === Response shapes (types only — these are produced, never parsed) ===

export interface DomainBreakdown {
  domain: string;
  correct: number;
  total: number;
  percentage: number;
}

export interface ModuleResultResponse {
  module_id: number;
  section: string;
  module_type: string;
  correct_count: number;
  total_count: number;
  time_spent_seconds: number | null;
  next_module_difficulty: string | null;
}

export interface TestAttemptResponse {
  id: number;
  test_id: number;
  test_title: string;
  status: string;
  started_at: string | null;
  completed_at: string | null;
  current_module_id: number | null;
  current_question_number: number | null;
  total_score?: number | null;
  time_spent_seconds?: number | null;
  scope?: string;
}

/**
 * The free-trial code a pupil earns by sitting a real mock. Present on the attempt that
 * earned it and on no other, null everywhere else — an ordinary practice test never has one.
 *
 * `expires_at` is the deadline to *activate*, not the end of the access: activating starts
 * `duration_days` running from that moment. `activated_at` is non-null once it has been
 * spent, which is what turns the banner from an offer into a receipt.
 */
export interface TrialPromoView {
  code: string;
  expires_at: string;
  duration_days: number;
  activated_at: string | null;
}

export interface TestAttemptDetailResponse extends TestAttemptResponse {
  reading_writing_raw_score: number | null;
  math_raw_score: number | null;
  reading_writing_scaled_score: number | null;
  math_scaled_score: number | null;
  percentile: number | null;
  domain_breakdown: DomainBreakdown[] | null;
  module_results: ModuleResultResponse[];
  /** Null unless this attempt was a mock sitting that earned a trial code. */
  trial_promo?: TrialPromoView | null;
  /**
   * The link a pupil sends their parents, or null when there is nothing to share: a practice
   * test, an unfinished paper, or a link the pupil switched off.
   *
   * The server decides, not the client. The results page used to work out for itself whether a
   * sitting was a mock, and its error arm set that to false - so a rate-limited request made a
   * genuine sitting look like practice and the Share button silently disappeared.
   */
  share_url?: string | null;
  /** True when the pupil switched the link off, which is what distinguishes "off" from "never had one". */
  share_revoked?: boolean;
}

export interface QuestionReviewView extends QuestionStudentView {
  correct_answer: string[];
  explanation: string | null;
}

export interface SubmitModuleResponse {
  status: string;
  module_score: { correct: number; total: number };
  section: string;
  module_type: string;
  domain_breakdown: {
    domain: string;
    correct: number;
    total: number;
    accuracy: number;
  }[];
  question_results: {
    id: number;
    question_number: number;
    is_correct: boolean;
    user_answer: string | null;
    domain: string | null;
  }[];
  next_module_id: number | null;
  test_completed: boolean;
  total_score: number | null;
}

/** The body of POST /attempts/{id}/report/email. `email` is accepted but deliberately ignored. */
export const EmailReportRequest = z.object({
  email: z.string().nullish().default(null),
});
export type EmailReportRequest = z.infer<typeof EmailReportRequest>;
