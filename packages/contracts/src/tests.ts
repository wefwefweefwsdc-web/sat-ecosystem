/**
 * Port of the test-catalogue schemas in backend/app/schemas/test.py and the inline request
 * models in backend/app/api/v1/endpoints/tests.py.
 *
 * Two halves live here: the student catalogue, and the Test Builder — the admin CRUD over
 * tests, their modules and their questions.
 *
 * Every response interface below is written in Pydantic's own field order, which is the order
 * that reaches the wire. `class X(Base, TimestampSchema)` walks the MRO in reverse, so
 * `created_at` and `updated_at` come first, then Base's fields, then X's own — which is why
 * `id` sits near the end of a test, a module and a question rather than at the front.
 */
import { z } from "zod";
import { SAT_MODULES, SAT_SECTIONS, MODULE_DIFFICULTIES } from "./attempts";
import { PyBool } from "./common";
import { queryBool, queryInt, queryIntDefault } from "./query";

export const TEST_TYPES = [
  "full_test",
  "section_test",
  "module_test",
  "mini_test",
] as const;

export const QUESTION_TYPES = [
  "multiple_choice",
  "multiple_choice_math",
  "student_produced_response",
] as const;

export const QUESTION_DIFFICULTIES = ["easy", "medium", "hard"] as const;

export const QUESTION_DOMAINS = [
  "craft_and_structure",
  "information_and_ideas",
  "standard_english_conventions",
  "expression_of_ideas",
  "algebra",
  "advanced_math",
  "problem_solving_data_analysis",
  "geometry_trigonometry",
] as const;

const TestTypeEnum = z.enum(TEST_TYPES);
const SectionEnum = z.enum(SAT_SECTIONS);
const ModuleEnum = z.enum(SAT_MODULES);
const ModuleDifficultyEnum = z.enum(MODULE_DIFFICULTIES);
const QuestionTypeEnum = z.enum(QUESTION_TYPES);
const QuestionDifficultyEnum = z.enum(QUESTION_DIFFICULTIES);
const DomainEnum = z.enum(QUESTION_DOMAINS);

/** GET /tests — page_size defaults to 100 and tops out at 2000 so a dashboard loads in one shot. */
export const TestListQuery = z.object({
  page: queryIntDefault(1, { ge: 1 }),
  page_size: queryIntDefault(100, { ge: 1, le: 2000 }),
  test_type: TestTypeEnum.optional(),
  section: SectionEnum.optional(),
  is_premium: queryBool,
});
export type TestListQuery = z.infer<typeof TestListQuery>;

/**
 * GET /tests/mock-course. `course_id` narrows the list to one mock folder; without it every
 * folder comes back and each item's `mock_course_id` says which one it is in.
 */
export const MockCourseQuery = z.object({
  course_id: queryInt({ ge: 1 }),
});
export type MockCourseQuery = z.infer<typeof MockCourseQuery>;

/** GET /tests/admin and /tests/admin/all — the same handler, a smaller page and no publish filter. */
export const AdminTestListQuery = z.object({
  page: queryIntDefault(1, { ge: 1 }),
  page_size: queryIntDefault(20, { ge: 1, le: 500 }),
  test_type: TestTypeEnum.optional(),
  is_published: queryBool,
});
export type AdminTestListQuery = z.infer<typeof AdminTestListQuery>;

/** GET /tests/results/export and /tests/results/list — `bool = Query(False)`, so absent is false. */
export const TestResultsQuery = z.object({
  mock_only: queryBool.transform((value) => value ?? false),
});
export type TestResultsQuery = z.infer<typeof TestResultsQuery>;

/** POST /tests/access-by-code */
export const AccessByCodeRequest = z.object({
  code: z.string(),
});
export type AccessByCodeRequest = z.infer<typeof AccessByCodeRequest>;

/**
 * PATCH /tests/{id}/mock-status. Declared on a plain `BaseModel`, not `BaseSchema`, so it is
 * the one body in this file without `populate_by_name` — not that it has an alias to populate.
 * The membership check lives in the route, not the schema, so a bad value is a 400 not a 422.
 */
export const MockStatusRequest = z.object({
  status: z.string(),
});
export type MockStatusRequest = z.infer<typeof MockStatusRequest>;

// ---------------------------------------------------------------------------------------------
// Test Builder request bodies
// ---------------------------------------------------------------------------------------------

/**
 * `QuestionOption`. `id` and `text` are required; the two image fields default to null, and
 * because `model_dump()` runs over the validated model before the row is written, a stored
 * option always carries all four keys even when the client sent two.
 */
export const QuestionOptionInput = z.object({
  id: z.string(),
  text: z.string(),
  image_url: z.string().nullable().default(null),
  image_alt: z.string().nullable().default(null),
  /**
   * The size picked in the question editor (`25%`, `120px`). Optional and only stored when
   * valid, so an option saved without one keeps exactly the four keys above; anything else is
   * dropped rather than refused, since the value ends up inlined into CSS.
   */
  image_width: z
    .string()
    .nullable()
    .optional()
    .transform((v) => (v && /^(\d{1,3}%|\d{1,4}px)$/.test(v) ? v : undefined)),
});
export type QuestionOptionInput = z.infer<typeof QuestionOptionInput>;

/**
 * `AnswerConstraints`. The two bounds are declared `min_value` / `max_value` with the aliases
 * `min` / `max`, and `BaseSchema` sets `populate_by_name=True` — so a client may send either
 * spelling. What is *stored* is always `model_dump()`'s output, which uses the field NAMES;
 * what is *served* is `by_alias=True`, which uses the aliases. The transform below lands on
 * the stored shape, so a route can hand the result straight to the JSON column.
 */
export const AnswerConstraintsInput = z
  .object({
    min: z.number().nullable().optional(),
    min_value: z.number().nullable().optional(),
    max: z.number().nullable().optional(),
    max_value: z.number().nullable().optional(),
    allow_fraction: PyBool.default(true),
    allow_decimal: PyBool.default(true),
    allow_negative: PyBool.default(true),
  })
  .transform((v) => ({
    min_value: (v.min !== undefined ? v.min : v.min_value) ?? null,
    max_value: (v.max !== undefined ? v.max : v.max_value) ?? null,
    allow_fraction: v.allow_fraction,
    allow_decimal: v.allow_decimal,
    allow_negative: v.allow_negative,
  }));
export type AnswerConstraintsInput = z.infer<typeof AnswerConstraintsInput>;

/**
 * `QuestionCreate` = `QuestionBase` + `module_id` + `passage_id`. The route overwrites
 * `module_id` with the one in the path, so sending it here changes nothing.
 */
export const QuestionCreate = z.object({
  question_number: z.number().int(),
  question_text: z.string(),
  question_type: QuestionTypeEnum,
  question_image_url: z.string().nullable().default(null),
  question_image_alt: z.string().nullable().default(null),
  options: z.array(QuestionOptionInput).nullable().default(null),
  correct_answer: z.array(z.string()),
  explanation: z.string().nullable().default(null),
  explanation_image_url: z.string().nullable().default(null),
  explanation_video_url: z.string().nullable().default(null),
  explanation_video_start_seconds: z.number().int().nullable().default(null),
  difficulty: QuestionDifficultyEnum.default("medium"),
  domain: DomainEnum.nullable().default(null),
  skill_tags: z.array(z.string()).nullable().default(null),
  answer_constraints: AnswerConstraintsInput.nullable().default(null),
  module_id: z.number().int().nullable().default(null),
  passage_id: z.number().int().nullable().default(null),
});
export type QuestionCreate = z.infer<typeof QuestionCreate>;

/**
 * `QuestionUpdate` — an all-optional mirror, applied with `model_dump(exclude_unset=True)`.
 * Every field is three-valued: absent leaves the column alone, a value writes it, an explicit
 * null writes SQL NULL. Sending `"options": null` on a multiple-choice question is therefore a
 * 400 from the quality gate, not a no-op.
 */
export const QuestionUpdate = z.object({
  question_number: z.number().int().nullable().optional(),
  question_text: z.string().nullable().optional(),
  question_type: QuestionTypeEnum.nullable().optional(),
  question_image_url: z.string().nullable().optional(),
  question_image_alt: z.string().nullable().optional(),
  options: z.array(QuestionOptionInput).nullable().optional(),
  correct_answer: z.array(z.string()).nullable().optional(),
  explanation: z.string().nullable().optional(),
  explanation_image_url: z.string().nullable().optional(),
  explanation_video_url: z.string().nullable().optional(),
  explanation_video_start_seconds: z.number().int().nullable().optional(),
  difficulty: QuestionDifficultyEnum.nullable().optional(),
  domain: DomainEnum.nullable().optional(),
  skill_tags: z.array(z.string()).nullable().optional(),
  answer_constraints: AnswerConstraintsInput.nullable().optional(),
  passage_id: z.number().int().nullable().optional(),
});
export type QuestionUpdate = z.infer<typeof QuestionUpdate>;

/** `TestModuleCreate`. `test_id` is overwritten by the path, exactly like `module_id` above. */
export const TestModuleCreate = z.object({
  section: SectionEnum,
  module: ModuleEnum,
  difficulty: ModuleDifficultyEnum.default("standard"),
  time_limit_minutes: z.number().int(),
  order_index: z.number().int().default(0),
  explanation_video_url: z.string().nullable().default(null),
  test_id: z.number().int().nullable().default(null),
});
export type TestModuleCreate = z.infer<typeof TestModuleCreate>;

/** `TestModuleUpdate` — no `test_id`, so a module cannot be moved between tests. */
export const TestModuleUpdate = z.object({
  section: SectionEnum.nullable().optional(),
  module: ModuleEnum.nullable().optional(),
  difficulty: ModuleDifficultyEnum.nullable().optional(),
  time_limit_minutes: z.number().int().nullable().optional(),
  order_index: z.number().int().nullable().optional(),
  explanation_video_url: z.string().nullable().optional(),
});
export type TestModuleUpdate = z.infer<typeof TestModuleUpdate>;

/** `TestCreate` adds nothing to `TestBase`; `is_hero_test` is not settable through any body. */
export const TestCreate = z.object({
  title: z.string(),
  description: z.string().nullable().default(null),
  test_type: TestTypeEnum,
  section: SectionEnum.nullable().default(null),
  time_limit_minutes: z.number().int().nullable().default(null),
  is_published: PyBool.default(false),
  is_premium: PyBool.default(false),
  order_index: z.number().int().default(0),
  is_mock: PyBool.default(false),
  mock_code: z.string().nullable().default(null),
  mock_status: z.string().nullable().default("draft"),
  in_mock_course: PyBool.default(false),
  /** The mock folder (a course with `is_mock_course`). NULL = the main folder, the oldest one. */
  mock_course_id: z.number().int().nullable().default(null),
});
export type TestCreate = z.infer<typeof TestCreate>;

/**
 * `TestUpdate` drops two fields `TestBase` declares: `mock_code`, which only
 * POST /tests/{id}/generate-code may write, and `is_hero_test`, which belongs to the two
 * set-hero routes.
 */
export const TestUpdate = z.object({
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  test_type: TestTypeEnum.nullable().optional(),
  section: SectionEnum.nullable().optional(),
  time_limit_minutes: z.number().int().nullable().optional(),
  is_published: PyBool.nullable().optional(),
  is_premium: PyBool.nullable().optional(),
  order_index: z.number().int().nullable().optional(),
  is_mock: PyBool.nullable().optional(),
  mock_status: z.string().nullable().optional(),
  in_mock_course: PyBool.nullable().optional(),
  mock_course_id: z.number().int().nullable().optional(),
});
export type TestUpdate = z.infer<typeof TestUpdate>;

// === Response shapes (types only — these are produced, never parsed) ===

export interface TestResponse {
  created_at: string | null;
  updated_at: string | null;
  title: string;
  description: string | null;
  test_type: (typeof TEST_TYPES)[number];
  section: (typeof SAT_SECTIONS)[number] | null;
  time_limit_minutes: number | null;
  is_published: boolean;
  is_premium: boolean;
  order_index: number;
  is_mock: boolean;
  mock_code: string | null;
  mock_status: string | null;
  in_mock_course: boolean;
  /**
   * Which mock folder the test sits in. As stored everywhere (NULL = the main folder), except
   * GET /tests/mock-course, which sends the folder it is actually shown in.
   */
  mock_course_id: number | null;
  /** The course this test is a unit test of, and the lesson it follows; null for any other test. */
  unit_course_id: number | null;
  unit_after_lesson_id: number | null;
  id: number;
  /** Filled in by the list endpoints; the detail endpoint leaves Pydantic's 0 / 0 / true. */
  module_count: number;
  total_questions: number;
  is_accessible: boolean;
}

export interface TestListResponse {
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
  items: TestResponse[];
}

/** A mock folder as GET /tests/mock-course names it, so a client can head each group. */
export interface MockFolderSummary {
  id: number;
  title: string;
  /** Tests of this folder in `items`. */
  test_count: number;
}

/** GET /tests/mock-course: the list, plus the folders it covers, oldest (the main one) first. */
export interface MockCourseListResponse extends TestListResponse {
  folders: MockFolderSummary[];
}

export interface PassageResponse {
  created_at: string | null;
  updated_at: string | null;
  title: string | null;
  content: string;
  source: string | null;
  author: string | null;
  word_count: number | null;
  figures: unknown;
  genre: string | null;
  topic_tags: string[] | null;
  id: number;
}

export interface AnswerConstraints {
  min: number | null;
  max: number | null;
  allow_fraction: boolean;
  allow_decimal: boolean;
  allow_negative: boolean;
}

export interface QuestionStudentView {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  question_image_url: string | null;
  question_image_alt: string | null;
  options: unknown;
  answer_constraints: AnswerConstraints | null;
  passage: PassageResponse | null;
}

/** `QuestionResponse` — the admin view, correct answer and explanation included. */
export interface QuestionAdminView {
  created_at: string | null;
  updated_at: string | null;
  question_number: number;
  question_text: string;
  question_type: (typeof QUESTION_TYPES)[number];
  question_image_url: string | null;
  question_image_alt: string | null;
  options: unknown;
  correct_answer: string[];
  explanation: string | null;
  explanation_image_url: string | null;
  explanation_video_url: string | null;
  explanation_video_start_seconds: number | null;
  difficulty: (typeof QUESTION_DIFFICULTIES)[number];
  domain: (typeof QUESTION_DOMAINS)[number] | null;
  skill_tags: string[] | null;
  answer_constraints: AnswerConstraints | null;
  id: number;
  module_id: number;
  passage_id: number | null;
  passage: PassageResponse | null;
  times_answered: number;
  times_correct: number;
}

/** `TestModuleCreateResponse` — what POST /tests/{id}/modules and the PATCH beside it send. */
export interface TestModuleCreateResponse {
  created_at: string | null;
  updated_at: string | null;
  section: (typeof SAT_SECTIONS)[number];
  module: (typeof SAT_MODULES)[number];
  difficulty: (typeof MODULE_DIFFICULTIES)[number];
  time_limit_minutes: number;
  order_index: number;
  explanation_video_url: string | null;
  id: number;
  test_id: number;
}

/** `TestModuleResponse`. `question_count` has no column behind it, so it is always Pydantic's 0. */
export interface TestModuleResponse extends TestModuleCreateResponse {
  question_count: number;
  questions: QuestionAdminView[];
}

export interface TestModuleWithQuestions extends TestModuleCreateResponse {
  /** TestModule has no such column, so Pydantic's default wins on every response. */
  question_count: number;
  questions: QuestionStudentView[];
}

export interface TestDetailResponse extends TestResponse {
  modules: TestModuleResponse[];
}

export interface TestDetailStudentResponse extends TestResponse {
  modules: TestModuleWithQuestions[];
}

// === Bare-dict responses (no Pydantic model behind them) ===

export interface BlankQuestionRow {
  question_id: number;
  question_number: number;
  has_text: boolean;
  has_image: boolean;
  option_count: number;
}

export interface BlankQuestionModule {
  test_id: number;
  test_title: string;
  module_id: number;
  module_section: string | null;
  questions: BlankQuestionRow[];
}

export interface BlankQuestionAudit {
  tests_scanned: number;
  modules_flagged: number;
  total_blank_questions: number;
  results: BlankQuestionModule[];
}

export interface MockStatusResponse {
  status: string;
  mock_code: string | null;
}

/** PATCH /tests/{id}/set-hero sends the title too; the DELETE beside it does not. */
export interface HeroTestResponse {
  test_id: number;
  title?: string;
  is_hero_test: boolean;
}

/** One row of GET /tests/results/list. The CSV export carries the same columns in this order. */
export interface TestResultRow {
  user_id: number;
  full_name: string;
  email: string;
  phone: string;
  user_created_at: string | null;
  test_title: string;
  rw_score: number | null;
  math_score: number | null;
  total_score: number | null;
  completed_at: string | null;
  /** Catalogue membership (`in_mock_course`), not the access-code `is_mock` proctoring flag. */
  is_mock: boolean;
}
