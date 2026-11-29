/**
 * Port of the Pydantic models at the top of backend/app/api/v1/endpoints/trial.py — the
 * logged-out exam. A guest starts a mock test with nothing but a name, is handed a 32-hex
 * token, and that token is the whole session: no cookie, no header, no expiry.
 *
 * Two of the nine routes are declared `-> dict` / `-> dict[str, Any]` with no
 * `response_model` (`/trial/mocks`, `/trial/hero`), so the dict literal itself is what
 * reaches the wire and the key order below is the order the Python spells it — note that
 * `/hero` names its test `test_id` where its two siblings name it `id`. Everything else
 * goes through a real response_model, including the questions route, whose
 * `-> list[TrialQuestion]` annotation FastAPI infers as one.
 *
 * No trial route emits a datetime in any shape, so the `Z` vs `+00:00` split never applies
 * here — and nothing in the port should introduce one.
 */
import { z } from "zod";

// === Requests ===

/**
 * `TrialStartRequest` — every field has a default, so `{}` is a valid body, but the
 * parameter itself has no Python default, so *no* body at all is a 422. "Mehmon" is Uzbek
 * for "guest" and is part of the contract: it is what an unnamed player is called on the
 * results page.
 */
export const TrialStartRequest = z.object({
  name: z.string().default("Mehmon"),
  surname: z.string().default(""),
  test_id: z.number().int().nullable().default(null),
});
export type TrialStartRequest = z.infer<typeof TrialStartRequest>;

export const TrialAnswerIn = z.object({
  question_id: z.number().int(),
  answer: z.string().nullable().default(null),
});
export type TrialAnswerIn = z.infer<typeof TrialAnswerIn>;

/** `answers` is required and unbounded; `[]` is accepted and scores the module as all-wrong. */
export const TrialSubmitRequest = z.object({
  answers: z.array(TrialAnswerIn),
});
export type TrialSubmitRequest = z.infer<typeof TrialSubmitRequest>;

// === Response shapes (types only — these are produced, never parsed) ===

export interface TrialModuleInfo {
  id: number;
  section: string;
  module: string;
  /** Passed in by the caller as `len(module.questions)`, not read off the module row. */
  question_count: number;
  time_limit_minutes: number;
}

export interface TrialStartResponse {
  /** 32 lowercase hex characters — `uuid4()` with the dashes stripped. */
  token: string;
  test_id: number;
  test_title: string;
  first_module: TrialModuleInfo;
}

/**
 * `TrialReviewOption` is a byte-identical second declaration of this model in the Python,
 * one per response; a single type serves both here.
 */
export interface TrialQuestionOption {
  id: string;
  text: string;
  image_url: string | null;
}

/** `passage: dict | None` — a bare pass-through, so it keeps its literal key order. */
export interface TrialPassage {
  id: number;
  content: string;
  title: string | null;
}

/** The guest's view of a question: no correct answer, no explanation, no domain. */
export interface TrialQuestion {
  id: number;
  question_number: number;
  question_type: string;
  question_text: string;
  question_image_url: string | null;
  /** A stored empty list collapses to `null` — the Python guard is `if q.options`. */
  options: TrialQuestionOption[] | null;
  passage: TrialPassage | null;
}

/** `status` is a free string; only "continue" and "done" are ever written. */
export interface TrialSubmitResponse {
  status: string;
  next_module: TrialModuleInfo | null;
}

/**
 * The blurred results page. `status` is hardcoded to "blurred" and never changes, even
 * after the trial is claimed, and score_data's `total_correct` is renamed `correct_count`.
 * The scaled 200-800 numbers are the only thing withheld.
 */
export interface TrialResultsResponse {
  guest_name: string;
  guest_surname: string;
  status: string;
  total_questions: number;
  correct_count: number;
  accuracy: number;
}

export interface TrialClaimResponse {
  rw_score: number;
  math_score: number;
  total_score: number;
  accuracy: number;
  correct_count: number;
  total_questions: number;
  message: string;
}

export interface TrialReviewQuestion {
  id: number;
  question_number: number;
  question_type: string;
  question_text: string;
  question_image_url: string | null;
  options: TrialQuestionOption[] | null;
  /** Never null — `q.correct_answer or []`. */
  correct_answer: string[];
  explanation: string | null;
  user_answer: string | null;
  /** `null` when the question has no stored answer entry *or* the entry's answer is null. */
  is_correct: boolean | null;
  domain: string | null;
  passage: TrialPassage | null;
  section: string;
  module_type: string;
}

export interface TrialReviewModule {
  module_id: number;
  section: string;
  module_type: string;
  difficulty: string;
  questions: TrialReviewQuestion[];
}

/** `summary: dict` — a bare pass-through, recomputed from the review loop, not from score_data. */
export interface TrialReviewSummary {
  total_correct: number;
  total_questions: number;
  accuracy: number;
}

export interface TrialReviewResponse {
  guest_name: string;
  guest_surname: string;
  /** The three scores come from `score_data.get(...)` with no default, so they can be null. */
  total_score: number | null;
  rw_score: number | null;
  math_score: number | null;
  modules: TrialReviewModule[];
  summary: TrialReviewSummary;
}

export interface TrialCatalogItem {
  id: number;
  title: string;
  description: string | null;
  module_count: number;
  question_count: number;
  time_limit_minutes: number | null;
  /** Purely positional: `index < free_count`. The hero exemption lives only in /trial/start. */
  is_accessible: boolean;
}

export interface TrialCatalogResponse {
  items: TrialCatalogItem[];
  /** Hardcoded to 5 — not derived from how many items are actually accessible. */
  free_count: number;
}

/** `GET /trial/mocks` — a bare dict, so these keys are exactly what the Python literal spells. */
export interface TrialMockItem {
  id: number;
  title: string;
  question_count: number;
  time_limit_minutes: number;
}

export interface TrialMocksResponse {
  mocks: TrialMockItem[];
}

/** `GET /trial/hero` — a bare dict too, and the only place the id is called `test_id`. */
export interface TrialHeroTest {
  test_id: number;
  title: string;
  description: string | null;
  module_count: number;
  question_count: number;
}

/** No hero test is a 200 with `{"hero_test": null}`, not a 404. */
export interface TrialHeroResponse {
  hero_test: TrialHeroTest | null;
}
