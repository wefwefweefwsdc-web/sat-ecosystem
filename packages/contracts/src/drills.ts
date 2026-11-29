/**
 * The schemas backend/app/api/v1/endpoints/drills.py declares inline — practice mode.
 *
 * `section`, `domains`, `difficulty` and `source` are plain strings here, exactly as they are
 * in Python. The route turns them into enums itself and answers a bad `section` or
 * `difficulty` with a 400 (not the 422 a Literal would have produced), while a bad *domain* is
 * silently dropped — see modules/drills/routes.ts.
 */
import { z } from "zod";
import { PyBool } from "./common";

export const DrillConfig = z.object({
  section: z.string().nullable().default(null),
  domains: z.array(z.string()).nullable().default(null),
  /** Real skill tags, or `__domain__<name>` sentinels for questions that carry no tags. */
  skill_tags: z.array(z.string()).nullable().default(null),
  difficulty: z.string().nullable().default(null),
  /** Several difficulties at once (the Question Bank's Easy / Medium / Hard chips); ANDed with `difficulty`. */
  difficulties: z.array(z.string()).nullable().default(null),
  question_count: z.number().int().min(5).max(50).default(10),
  source: z.string().nullable().default(null),
});
export type DrillConfig = z.infer<typeof DrillConfig>;

/** `answer` carries no default in Python, so leaving it out is a 422, not a null answer. */
export const DrillAnswer = z.object({
  question_id: z.number().int(),
  answer: z.string().nullable(),
});
export type DrillAnswer = z.infer<typeof DrillAnswer>;

export const DrillSubmitRequest = z.object({
  answers: z.array(DrillAnswer),
  /** The HMAC from /drills/create. Without it the result comes back with the answers stripped. */
  session_token: z.string().nullable().default(null),
  is_daily: PyBool.default(false),
});
export type DrillSubmitRequest = z.infer<typeof DrillSubmitRequest>;

export const WeakAreaDrillQuery = z.object({
  question_count: z.coerce.number().int().min(5).max(30).default(10),
});
export type WeakAreaDrillQuery = z.infer<typeof WeakAreaDrillQuery>;

export const DrillHistoryQuery = z.object({
  limit: z.coerce.number().int().min(1).max(100).default(20),
});
export type DrillHistoryQuery = z.infer<typeof DrillHistoryQuery>;

export const SkillListQuery = z.object({
  source: z.string().optional(),
});
export type SkillListQuery = z.infer<typeof SkillListQuery>;

// === Response shapes (types only — these are produced, never parsed) ===

export interface DrillPassageView {
  id: number;
  content: string;
  title: string | null;
  source: string | null;
}

export interface DrillQuestionView {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  question_image_url: string | null;
  options: Record<string, unknown>[] | null;
  passage: DrillPassageView | null;
  domain: string | null;
  difficulty: string | null;
}

export interface DrillSession {
  drill_id: string;
  session_token: string;
  question_count: number;
  questions: DrillQuestionView[];
  section: string | null;
  domains: string[] | null;
  difficulty: string | null;
}

export interface DailyDrillResponse {
  done: boolean;
  streak: number;
  drill_id: string | null;
  session_token: string | null;
  questions: DrillQuestionView[] | null;
}

export interface DrillQuestionResult {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  question_image_url: string | null;
  options: Record<string, unknown>[] | null;
  correct_answer: string[];
  explanation: string | null;
  user_answer: string | null;
  is_correct: boolean;
  domain: string | null;
  difficulty: string | null;
  passage: DrillPassageView | null;
}

export interface DrillDomainBreakdown {
  domain: string;
  correct: number;
  total: number;
  accuracy: number;
}

export interface DrillResult {
  total_questions: number;
  correct_count: number;
  accuracy: number;
  domain_breakdown: DrillDomainBreakdown[];
  questions: DrillQuestionResult[];
  streak: number | null;
}

export interface DrillAttemptSummary {
  id: number;
  total_questions: number;
  correct_count: number;
  accuracy: number;
  section: string | null;
  difficulty: string | null;
  domain_breakdown: Record<string, unknown>[] | null;
  completed_at: string;
}

export interface DrillHistoryResponse {
  attempts: DrillAttemptSummary[];
  total_drills: number;
  total_questions: number;
  total_correct: number;
  overall_accuracy: number;
  best_accuracy: number | null;
  domain_totals: Record<
    string,
    { correct: number; total: number; accuracy: number }
  >;
}
