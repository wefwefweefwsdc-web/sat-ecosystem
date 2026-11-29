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

export interface HomeworkQuestion {
  id: number;
  question_text: string;
  question_type: string;
  options: { id: string; text: string; image_url?: string | null }[] | null;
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
  /** Shut by the paywall alone, as opposed to the website's 70% homework gate. */
  is_paywall_locked?: boolean;
  /** The pupil's best homework score on this topic, floored; null when never handed in. */
  homework_best_pct?: number | null;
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
  topic_count: number;
  show_in_app?: boolean;
}

/** A course unit test: a timed checkpoint after a lesson (api/src/modules/courses/unitTests.ts). */
export interface StudentUnitTest {
  id: number;
  title: string;
  section: 'math' | 'reading_writing' | null;
  question_count: number;
  time_limit_minutes: number | null;
  after_lesson_id: number;
  after_lesson_title: string;
  topic_id: number;
  is_accessible: boolean;
  locked_reason: string | null;
  in_progress_attempt_id: number | null;
  best: { attempt_id: number; correct: number; total: number; pct: number } | null;
  attempts: number;
}

export interface CourseDetail extends CourseSummary {
  topics: TopicSummary[];
  is_enrolled: boolean;
  /** An older API leaves it out. */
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
  question_image_url: string | null;
  options: { id: string; text: string; image_url?: string | null }[] | null;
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
