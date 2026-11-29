/**
 * The schemas backend/app/api/v1/endpoints/questions.py declares inline — the question bank.
 *
 * Every filter on the two read routes is declared `str | None` in Python, not an enum, so
 * FastAPI hands the raw string to SQLAlchemy and a nonsense value blows up in the driver
 * rather than in validation. That is a 500, not a 422, and the port reproduces it by leaving
 * these fields as plain strings here too — see modules/questions/routes.ts.
 */
import { z } from "zod";
import { queryBool } from "./query";
import { QuestionUpdate, type QuestionAdminView } from "./tests";

export const QuestionListQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  page_size: z.coerce.number().int().min(1).max(100).default(20),
  search: z.string().optional(),
  section: z.string().optional(),
  domain: z.string().optional(),
  difficulty: z.string().optional(),
  question_type: z.string().optional(),
  test_id: z.coerce.number().int().optional(),
  course_import_only: queryBool,
  source: z.string().optional(),
});
export type QuestionListQuery = z.infer<typeof QuestionListQuery>;

export const QuestionExportQuery = z.object({
  section: z.string().optional(),
  domain: z.string().optional(),
  difficulty: z.string().optional(),
  search: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type QuestionExportQuery = z.infer<typeof QuestionExportQuery>;

export interface QuestionBankItem {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  domain: string | null;
  difficulty: string | null;
  times_answered: number;
  times_correct: number;
  accuracy: number | null;
  module_id: number;
  module_section: string;
  test_id: number;
  test_title: string;
  is_official: boolean;
  /**
   * Where a text search found the row (the stem wins a tie); null without a search, for a
   * `#123` lookup, and for every caller but an admin. The three fields below are appended, never
   * reordered, and the last two are an admin's only: the list also answers pupils.
   */
  matched_in: "text" | "option" | "explanation" | "passage" | null;
  /** Each option's id and plain text, cut at 120 characters. */
  options: { id: string; text: string }[] | null;
  correct_answer: string[] | null;
}

export interface QuestionBankResponse {
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  items: QuestionBankItem[];
}

export interface QuestionExportItem {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  options: unknown[] | null;
  correct_answer: string[] | null;
  explanation: string | null;
  explanation_video_url: string | null;
  domain: string | null;
  difficulty: string | null;
  module_section: string;
  test_title: string;
  passage_text: string | null;
}

/**
 * The bulk-import body, unlike the query filters, *is* typed with enums in Python, so a bad
 * question_type here is an ordinary 422. `options` is `list[dict] | None`: any object shape
 * passes, and the quality gate — not validation — decides whether it is usable.
 */
export const BulkQuestionCreate = z.object({
  question_text: z.string(),
  question_type: z.enum([
    "multiple_choice",
    "multiple_choice_math",
    "student_produced_response",
  ]),
  options: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  correct_answer: z.array(z.string()),
  explanation: z.string().nullable().optional(),
  domain: z
    .enum([
      "craft_and_structure",
      "information_and_ideas",
      "standard_english_conventions",
      "expression_of_ideas",
      "algebra",
      "advanced_math",
      "problem_solving_data_analysis",
      "geometry_trigonometry",
    ])
    .nullable()
    .optional(),
  difficulty: z.enum(["easy", "medium", "hard"]).nullable().optional(),
  question_image_url: z.string().nullable().optional(),
});
export type BulkQuestionCreate = z.infer<typeof BulkQuestionCreate>;

export const BulkImportRequest = z.object({
  module_id: z.number().int(),
  questions: z.array(BulkQuestionCreate),
});
export type BulkImportRequest = z.infer<typeof BulkImportRequest>;

export interface BulkImportResponse {
  imported: number;
  errors: string[];
}

/**
 * One row that carries a question: the question itself, or one of its copies. A copy is a
 * separate row holding the same question (an import or a create-test loop duplicated it); a mock,
 * a homework pool or a book unit that merely *references* a row is not a copy - it reads the row
 * live and follows every edit already. `section`, `module` and the test fields are null only for
 * a row whose module has gone.
 */
export interface QuestionPlace {
  id: number;
  question_number: number;
  test_id: number | null;
  test_title: string | null;
  module_id: number;
  section: string | null;
  module: string | null;
  is_official: boolean;
  /** Each correct option's text (or the grid-in answers), so an admin can see a stale key. */
  correct_answer_text: string;
  /** Whether this row's key names the same options as the question's, compared by content. */
  same_answer: boolean;
  usage: {
    homework_pools: number;
    book_units: number;
    /** `times_answered`: how many submitted answers the row has collected. */
    answered: number;
    /** IN_PROGRESS attempts on the row's test. */
    in_progress: number;
  };
}

export interface QuestionCopies {
  /** False for an image-only question or a short stem with no passage; `reason` says which. */
  fingerprintable: boolean;
  reason: string | null;
  primary: QuestionPlace;
  copies: QuestionPlace[];
}

/**
 * One edit, carried to the copies the admin kept ticked. `changes` is the PATCH body of
 * /tests/questions/:id. `passage`, when sent, rewrites the question's passage in place (or gives
 * it one), and the copies' passages with it; `changes.passage_id` is then ignored.
 */
export const QuestionApplyEdit = z.object({
  expected_version: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  changes: QuestionUpdate,
  passage: z
    .object({
      title: z.string().nullable().optional(),
      content: z.string(),
      source: z.string().nullable().optional(),
      author: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
  copy_ids: z.array(z.number().int()).max(200).default([]),
});
export type QuestionApplyEdit = z.infer<typeof QuestionApplyEdit>;

export interface QuestionApplyEditResult {
  question: QuestionAdminView;
  /** The copies the edit reached, as they stand now. */
  applied: QuestionPlace[];
  /** The copies it left alone, and why. */
  skipped: { id: number; test_title: string | null; reason: string }[];
}

/**
 * GET /questions/held-back: the questions the Question Bank does not hand to pupils, and why.
 * `problems` are the names in api/src/modules/questions/serving.ts (SERVING_PROBLEMS).
 */
export type QuestionServingProblem = "stem" | "options" | "answer_key" | "explanation" | "missing_picture";

export interface QuestionHeldBackItem {
  id: number;
  problems: QuestionServingProblem[];
  /** The stem as plain text, cut to 140 characters. */
  text: string;
  section: string;
  domain: string | null;
  question_type: string;
  test_id: number | null;
  test_title: string | null;
}

export interface QuestionHeldBackResponse {
  /** Every question looked at: the whole bank. */
  checked: number;
  held_back: number;
  by_problem: Record<QuestionServingProblem, number>;
  /** The first `limit` held-back questions, newest first; `held_back` counts them all. */
  items: QuestionHeldBackItem[];
}
