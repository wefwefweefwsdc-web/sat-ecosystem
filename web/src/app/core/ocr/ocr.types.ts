/**
 * The shapes the OCR endpoints speak, ported from frontend/src/services/ocr.ts.
 *
 * These mirror the Python schemas in backend/app/schemas/ocr.py, which is where the names come
 * from: `review_status`, `needs_answer`, `extraction_confidence` and the rest are the columns of
 * `extracted_questions`, handed over unchanged. Nothing here is renamed on the way in — a field
 * called `pdf_question_number` in Postgres is called that here too, so a reader can follow one
 * value from the table to the screen without a translation step.
 */

/** The job's place in the pipeline. `_run` moves it forward; four of these are the end. */
export type OCRJobStatus =
  | 'pending'
  | 'uploading'
  | 'processing'
  | 'analyzing'
  | 'extracting'
  | 'validating'
  | 'structuring'
  | 'review'
  | 'importing'
  | 'completed'
  | 'failed'
  | 'cancelled';

export type OCRProvider = 'deepinfra' | 'openai' | 'hybrid' | 'replicate' | 'openrouter';

/** Only OpenRouter's vision model reads this; the others have one model each. */
export type OCRQuality = 'fast' | 'quality';

export type QuestionReviewStatus = 'pending' | 'approved' | 'rejected' | 'needs_edit' | 'imported';

export type QuestionType = 'multiple_choice' | 'multiple_choice_math' | 'student_produced_response';

export type QuestionDomain =
  | 'algebra'
  | 'advanced_math'
  | 'geometry_trigonometry'
  | 'problem_solving_data_analysis'
  | 'craft_and_structure'
  | 'information_and_ideas'
  | 'expression_of_ideas'
  | 'standard_english_conventions';

export type QuestionDifficulty = 'easy' | 'medium' | 'hard';

export interface OCRJob {
  id: number;
  status: OCRJobStatus;
  pdf_filename: string;
  total_pages: number;
  processed_pages: number;
  question_pages: number;
  skipped_pages: number;
  extracted_questions: number;
  approved_questions: number;
  imported_questions: number;
  /** Computed server-side: 0 when there are no pages yet, else processed/total to one decimal. */
  progress_percent: number;
  ocr_provider: OCRProvider;
  estimated_cost_cents: number;
  actual_cost_cents: number;
  started_at: string | null;
  completed_at: string | null;
  error_message: string | null;
  created_at: string;
  target_module_id: number | null;
}

/** The paging envelope every OCR list uses. */
export interface OCRPage<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export type OCRJobListResponse = OCRPage<OCRJob>;

export interface QuestionOption {
  id: string;
  text: string;
  image_url?: string | null;
}

export interface TableData {
  headers: string[];
  rows: string[][];
  title?: string | null;
}

export interface ExtractedQuestion {
  id: number;
  job_id: number;
  source_page_number: number;
  review_status: QuestionReviewStatus;
  extraction_confidence: number;
  answer_confidence: number;
  question_text: string;
  question_type: QuestionType;
  passage_text: string | null;
  chart_title: string | null;
  chart_data: string | null;
  table_data: TableData | null;
  options: QuestionOption[] | null;
  correct_answer: string[] | null;
  needs_answer: boolean;
  explanation: string | null;
  difficulty: QuestionDifficulty | null;
  domain: QuestionDomain | null;
  needs_image: boolean;
  question_image_url: string | null;
  question_image_s3_key: string | null;
  image_extraction_status: string | null;
  validation_errors: string[] | null;
  pdf_question_number: number | null;
  skill_tags: string[] | null;
  created_at: string;
}

export type ExtractedQuestionListResponse = OCRPage<ExtractedQuestion>;

export interface QuestionUpdateData {
  question_text?: string;
  question_type?: QuestionType;
  passage_text?: string;
  options?: QuestionOption[];
  correct_answer?: string[];
  explanation?: string;
  difficulty?: QuestionDifficulty;
  domain?: QuestionDomain;
  review_status?: QuestionReviewStatus;
  skill_tags?: string[];
}

export interface ImportResult {
  imported: number;
  errors: string[];
  test_id?: number;
}

export interface ModuleConfig {
  section: 'reading_writing' | 'math';
  module: 'module_1' | 'module_2';
  difficulty: 'standard' | 'easier' | 'harder';
  question_start: number;
  question_end: number;
  time_limit_minutes: number;
}

export interface TestConfig {
  test_title: string;
  test_type: 'full_test' | 'full_test_adaptive' | 'section_test' | 'module_test';
  section: 'reading_writing' | 'math' | null;
  modules: ModuleConfig[];
  is_published: boolean;
  is_premium: boolean;
}

export interface TestConfigResponse {
  job_id: number;
  test_config: TestConfig;
  estimated_questions: number;
}

export interface ImportWithTestRequest {
  test_config: TestConfig;
  question_ids?: number[];
}

export interface ImportWithTestResponse {
  test_id: number;
  test_title: string;
  modules_created: number;
  questions_imported: number;
  errors: string[];
}

/** One frame from `/ocr/jobs/{id}/ws`. Every field is optional — the frame type decides which. */
export interface JobProgressEvent {
  type: 'progress' | 'complete' | 'error';
  data: {
    processed_pages?: number;
    total_pages?: number;
    percent?: number;
    question_pages?: number;
    skipped_pages?: number;
    extracted_questions?: number;
    status?: OCRJobStatus;
    error_message?: string;
    message?: string;
  };
}

export interface PassageFigure {
  s3_key?: string;
  url?: string;
  alt?: string;
  caption?: string;
}

export interface ExtractedPassage {
  id: number;
  job_id: number;
  source_page_number: number | null;
  title: string | null;
  content: string;
  source: string | null;
  author: string | null;
  word_count: number | null;
  figures: PassageFigure[] | null;
  genre: string | null;
  topic_tags: string[] | null;
  review_status: QuestionReviewStatus;
  extraction_confidence: number;
  linked_questions_count: number;
  created_at: string;
}

export type ExtractedPassageListResponse = OCRPage<ExtractedPassage>;

export interface PassageUpdateData {
  title?: string;
  content?: string;
  source?: string;
  author?: string;
  genre?: string;
  topic_tags?: string[];
  review_status?: QuestionReviewStatus;
}

export interface FailedPageInfo {
  page_number: number;
  error_message: string | null;
  retry_count: number;
  last_error_at: string | null;
  provider_used: string | null;
}

export interface FailedPagesResponse {
  job_id: number;
  failed_count: number;
  pages: FailedPageInfo[];
}

export interface RetryFailedRequest {
  page_numbers?: number[];
  use_quality_provider?: boolean;
}

export interface RetryFailedResponse {
  job_id: number;
  retrying_pages: number;
  celery_task_id: string | null;
}

export interface ReextractPageResponse {
  job_id: number;
  page_number: number;
  celery_task_id: string;
  provider: string;
}

export interface SkippedPageInfo {
  page_number: number;
  text_preview: string | null;
  text_length: number;
}

export interface SkippedPagesResponse {
  job_id: number;
  skipped_count: number;
  pages: SkippedPageInfo[];
}

export interface ProcessSkippedResponse {
  message: string;
  job_id: number;
  page_numbers: number[];
  celery_task_id: string;
}

export interface ResumeJobResponse {
  message: string;
  job_id: number;
  processed_pages: number;
  total_pages: number;
  celery_task_id: string;
}

export interface QuestionImageUploadResponse {
  question_id: number;
  question_image_url: string;
  needs_image: boolean;
  image_extraction_status: string;
}
