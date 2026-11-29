/** Verbatim port of frontend/src/types/courses.ts. */
import type { StudentUnitTest } from './unit-tests.service';

export interface HomeworkAttemptResult {
  attempt_id: number;
  score_correct: number;
  score_total: number;
  score_wrong: number;
  score_unanswered: number;
  percentage: number;
  time_spent_seconds: number | null;
  completed_at: string;
  passed: boolean;
}

export interface QuestionOption {
  id: string;
  text: string;
  image_url?: string | null;
  image_alt?: string | null;
  /** The size picked in the question editor, e.g. `25%`. Unset is the old 320px cap. */
  image_width?: string | null;
}

export interface HomeworkQuestion {
  id: number;
  question_text: string;
  question_type: string;
  options: QuestionOption[] | null;
  question_image_url: string | null;
  passage: { text: string } | null;
}

export interface LessonResponse {
  id: number;
  topic_id: number;
  title: string;
  video_url: string | null;
  description: string | null;
  duration_minutes: number | null;
  order_index: number;
  is_published: boolean;
  is_locked: boolean;
  is_completed: boolean;
  is_accessible: boolean;
}

export interface TopicSummary {
  id: number;
  course_id: number;
  title: string;
  description: string | null;
  order_index: number;
  lesson_count: number;
  pool_count: number;
  is_accessible: boolean;
  is_paywall_locked: boolean;
  /** Best completed homework on this topic (floored %), null if none; student course view only. */
  homework_best_pct?: number | null;
  /**
   * Open only because a teacher opened lessons up to here ("Open up to"), while the pupil is
   * still under 70% on the homework before; student course view only.
   */
  opened_below_pass?: boolean;
}

export interface TopicDetail extends TopicSummary {
  lessons: LessonResponse[];
}

export interface CourseSummary {
  id: number;
  title: string;
  description: string | null;
  cover_color: string;
  cover_image_url: string | null;
  order_index: number;
  is_published: boolean;
  is_mock_course: boolean;
  is_book_course: boolean;
  /** Advertised on the shelf but not openable yet: the card blurs and says "Tez kunda". */
  coming_soon: boolean;
  /** Whether a group's "Open up to" also skips the 70% homework gate (off: it only caps lessons). */
  window_skips_gate: boolean;
  /** The admin panel suggests a unit test after every N published lessons. */
  unit_test_every: number;
  /** Whether the phone app lists the course (Admin → Mobile app). An older API leaves it out. */
  show_in_app?: boolean;
  topic_count: number;
}

export interface PoolQuestion {
  question_id: number;
  question_text: string;
}

export interface CourseDetail extends CourseSummary {
  topics: TopicSummary[];
  is_enrolled: boolean;
  /** The course's published unit tests, in lesson order (an older API leaves it out). */
  unit_tests?: StudentUnitTest[];
}

export interface HomeworkStartResponse {
  attempt_id: number;
  topic_id: number;
  question_ids: number[];
  total: number;
}

export interface HomeworkSubmitResponse {
  attempt_id: number;
  score_correct: number;
  score_total: number;
  percentage: number;
}

export interface HomeworkAnswerReview {
  question_id: number;
  user_answer: string | null;
  is_correct: boolean;
  correct_answer: string[];
  question_text: string;
  options: QuestionOption[] | null;
  question_type: string;
  explanation: string | null;
}

export interface HomeworkReviewResponse {
  attempt_id: number;
  topic_id: number;
  score_correct: number;
  score_total: number;
  percentage: number;
  completed_at: string | null;
  answers: HomeworkAnswerReview[];
}

export interface PoolBulkImportResponse {
  added: number;
  skipped: number;
  not_found: number;
}

export interface CourseQuestionsImportResponse {
  created: number;
  added_to_pool: number;
  errors: string[];
  with_images?: number;
}

export interface TopicProgressItem {
  topic_id: number;
  title: string;
  lessons_completed: number;
  lessons_total: number;
  last_completed_at: string | null;
  homework_score: number | null;
}

export interface StudentProgressResponse {
  user_id: number;
  full_name: string;
  email: string;
  enrolled_at: string;
  topics: TopicProgressItem[];
  current_topic_title: string | null;
  last_activity: string | null;
  total_lessons_completed: number;
  total_lessons: number;
  status: 'active' | 'slow' | 'inactive';
}

export interface CourseEnrollment {
  user_id: number;
  full_name: string | null;
  email: string;
  enrolled_at: string;
}

export interface TopicOrderStudent {
  user_id: number;
  full_name: string | null;
  email: string;
}

/**
 * A custom topic order: the pupils in `students` walk the course's topics in `topic_ids` order.
 * A topic the order leaves out comes after the listed ones. A pupil is in at most one order
 * per course, so saving them into another order takes them out of this one.
 */
export interface TopicOrder {
  id: number;
  course_id: number;
  name: string;
  topic_ids: number[];
  students: TopicOrderStudent[];
  created_at: string;
  updated_at: string;
}

export interface TopicOrderInput {
  name: string;
  topic_ids: number[];
  user_ids: number[];
}

export interface HomeworkAnswerInput {
  question_id: number;
  answer: string | null;
}
