/**
 * Port of frontend/src/types/test.ts plus the interfaces declared inside
 * frontend/src/services/exam.ts. The React file spelled its enums as `const` objects so
 * the values could be used at runtime; almost nothing did, so here they are union types —
 * with a value list only where a template actually iterates one.
 *
 * These shapes are the API's, not ours: they are kept in step with
 * packages/contracts/src/{tests,attempts}.ts, which is what the Hono API produces.
 */

export type TestType = 'full_test' | 'section_test' | 'mini_test';
export type SATSection = 'reading_writing' | 'math';
export type SATModule = 'module_1' | 'module_2';
export type ModuleDifficulty = 'standard' | 'easier' | 'harder';
export type QuestionType = 'multiple_choice' | 'multiple_choice_math' | 'student_produced_response';
export type Difficulty = 'easy' | 'medium' | 'hard';

/** The attempt lifecycle. `timed_out` exists in the API but the React types omitted it. */
export type AttemptStatus = 'in_progress' | 'completed' | 'abandoned' | 'timed_out';

/** How much of a test an attempt covers — chosen in the test-config dialog. */
export type TestScope = 'full' | 'rw_only' | 'math_only' | 'single_module';

/** The eight College Board content domains, four per section. */
export type QuestionDomain =
  | 'craft_and_structure'
  | 'information_and_ideas'
  | 'standard_english_conventions'
  | 'expression_of_ideas'
  | 'algebra'
  | 'advanced_math'
  | 'problem_solving_data_analysis'
  | 'geometry_trigonometry';

export interface QuestionOption {
  id: string;
  text: string;
  image_url?: string;
  image_alt?: string;
  /** The size picked in the question editor, e.g. `25%`. Unset is the old 320px cap. */
  image_width?: string | null;
}

export interface Passage {
  id: number;
  title?: string;
  content: string;
  source?: string;
  author?: string;
  word_count?: number;
  genre?: string;
  topic_tags?: string[];
  created_at?: string;
  updated_at?: string;
}

export interface Question {
  edit_version?: string;
  id?: number;
  question_number: number;
  question_text: string;
  question_type: QuestionType;
  options?: QuestionOption[];
  correct_answer: string[];
  explanation?: string;
  explanation_video_url?: string;
  explanation_video_start_seconds?: number | null;
  difficulty: Difficulty;
  domain?: QuestionDomain;
  skill_tags?: string[];
  tags?: string[];
  passage_id?: number;
  passage?: Passage;
}

export interface TestModule {
  id?: number;
  section: SATSection;
  module: SATModule;
  difficulty: ModuleDifficulty;
  time_limit_minutes: number;
  order_index?: number;
  explanation_video_url?: string | null;
  questions: Question[];
}

export interface Test {
  id: number;
  title: string;
  description?: string;
  test_type: TestType;
  section?: SATSection;
  time_limit_minutes?: number;
  is_published: boolean;
  is_premium: boolean;
  is_mock: boolean;
  mock_code?: string | null;
  mock_status?: string | null;
  in_mock_course: boolean;
  /**
   * The mock folder (a course with `is_mock_course`) the test is filed in; null = the main
   * folder, the oldest one. GET /tests/mock-course always fills in the folder it shows it in.
   */
  mock_course_id?: number | null;
  is_hero_test?: boolean;
  module_count: number;
  total_questions: number;
  is_accessible: boolean;
  modules?: TestModule[];
  created_at?: string;
  updated_at?: string;
}

/** A question as the student sees it: no correct answer, no explanation, and `id` is certain. */
export interface QuestionStudentView extends Omit<
  Question,
  'id' | 'correct_answer' | 'explanation'
> {
  id: number;
  question_number: number;
  question_image_url?: string;
  question_image_alt?: string;
  passage?: Passage;
}

/** What GET /attempts/{id}/current-module returns: the module plus its questions. */
export interface TestModuleWithQuestions extends Omit<TestModule, 'questions'> {
  questions: QuestionStudentView[];
  question_count: number;
  /** The server's own count of the time left, which survives a refresh. */
  remaining_seconds?: number;
}

export interface TestAttempt {
  id: number;
  test_id: number;
  test_title: string;
  status: AttemptStatus;
  started_at: string;
  completed_at?: string | null;
  current_module_id?: number | null;
  current_question_number?: number | null;
  total_score?: number | null;
  time_spent_seconds?: number | null;
  scope?: string;
}

export interface DomainBreakdown {
  domain: string;
  correct: number;
  total: number;
  percentage: number;
}

export interface ModuleResult {
  module_id: number;
  section: string;
  module_type: string;
  correct_count: number;
  total_count: number;
  time_spent_seconds: number | null;
  next_module_difficulty?: string | null;
}

/**
 * The one-time trial code a mock sitting earns. `expires_at` is the deadline to *activate* it,
 * not the end of the access it grants; `activated_at` non-null means it has already been spent,
 * which turns the banner from an offer into a receipt.
 */
export interface TrialPromo {
  code: string;
  expires_at: string;
  duration_days: number;
  activated_at: string | null;
}

export interface TestAttemptDetail extends TestAttempt {
  reading_writing_raw_score?: number | null;
  math_raw_score?: number | null;
  reading_writing_scaled_score?: number | null;
  math_scaled_score?: number | null;
  percentile?: number | null;
  domain_breakdown?: DomainBreakdown[] | null;
  module_results?: ModuleResult[];
  /** Null unless this attempt was a mock sitting that earned a trial code. */
  trial_promo?: TrialPromo | null;
  /**
   * The link to send a parent, or null when there is nothing to share: a practice test, an
   * unfinished paper, or a link the pupil switched off.
   *
   * The server decides. This page used to work out for itself whether a sitting was a mock, and
   * its error arm set that to false - so one rate-limited request made a genuine sitting look
   * like practice and the Share button silently vanished.
   */
  share_url?: string | null;
  /** True when the pupil switched the link off, telling "off" apart from "never had one". */
  share_revoked?: boolean;
}

/** What the two share routes answer with. */
export interface ShareLink {
  share_url: string | null;
  share_revoked: boolean;
}

export interface AttemptListResponse {
  items: TestAttempt[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface SubmitAnswer {
  question_id: number;
  /** An option id (A, B, C, D) or the typed value of a grid-in. */
  answer: string | null;
  time_spent_seconds?: number;
  is_flagged?: boolean;
}

export interface SubmitModuleRequest {
  module_id: number;
  answers: SubmitAnswer[];
  time_spent_seconds: number;
}

export interface ModuleDomainBreakdown {
  domain: string;
  correct: number;
  total: number;
  accuracy: number;
}

export interface QuestionResult {
  id: number;
  question_number: number;
  is_correct: boolean;
  user_answer: string | null;
  domain: string | null;
}

export interface SubmitModuleResponse {
  status: AttemptStatus;
  module_score: { correct: number; total: number };
  section: string;
  module_type: string;
  domain_breakdown: ModuleDomainBreakdown[];
  question_results: QuestionResult[];
  next_module_id: number | null;
  test_completed: boolean;
  total_score: number | null;
}

/** The choices in the test-config dialog: extended time and how much of the test to take. */
export interface TestConfig {
  /** 1, 1.5 or 2. */
  time_multiplier?: number;
  scope?: TestScope;
  selected_module_id?: number | null;
}

export interface PracticeWrongResponse {
  original_attempt_id: number;
  wrong_question_ids: number[];
  question_count: number;
  message: string;
}

/** GET /attempts/{id}/review — every question of a finished attempt, with its answer. */
export interface QuestionReview {
  id: number;
  question_number: number;
  question_text: string;
  question_type: string;
  question_image_url: string | null;
  options: Array<{
    id: string;
    text: string;
    image_url: string | null;
    image_alt?: string | null;
    image_width?: string | null;
  }> | null;
  correct_answer: string[];
  explanation: string | null;
  explanation_video_url: string | null;
  explanation_video_start_seconds?: number | null;
  user_answer: string | null;
  is_correct: boolean | null;
  domain?: string | null;
  difficulty?: string | null;
  time_spent_seconds?: number | null;
  passage?: { id: number; content: string; title?: string; source?: string } | null;
}

export interface ModuleReview {
  module_id: number;
  section: string;
  module_type: string;
  difficulty: string;
  explanation_video_url?: string | null;
  questions: QuestionReview[];
}

export interface AttemptReview {
  attempt_id: number;
  test_id: number;
  test_title: string;
  total_score: number | null;
  reading_writing_scaled_score: number | null;
  math_scaled_score: number | null;
  modules: ModuleReview[];
  summary: {
    total_correct: number;
    total_questions: number;
    accuracy: number;
    by_domain: Record<string, { correct: number; total: number; accuracy: number }>;
  };
}
