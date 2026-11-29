/**
 * Port of backend/app/schemas/courses.py.
 *
 * A course is a row in `courses`; its `CourseTopic`s are the numbered topics a student walks
 * through, each holding `TopicLesson`s (videos) and a homework pool of question ids. The two
 * chapter schemas here double as the book module's chapter bodies — `books.py` imports
 * TopicCreate and TopicUpdate for exactly that.
 *
 * Field order below is Pydantic's declaration order, which is the order the JSON keys come
 * out in; a subclass appends its own fields after the parent's, so TopicDetail ends with
 * `lessons` and CourseDetail with `topics`, `is_enrolled`.
 */
import { z } from "zod";
import { PyBool } from "./common";
import { queryInt } from "./query";
import type { StudentUnitTest } from "./unitTests";

// ---------------------------------------------------------------------------------------------
// Lesson
// ---------------------------------------------------------------------------------------------

/** `TopicLesson(topic_id=topic_id, **data.model_dump())` — every key is always present. */
export const LessonCreate = z.object({
  title: z.string(),
  video_url: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  duration_minutes: z.number().int().nullable().optional(),
  order_index: z.number().int().default(0),
  is_published: PyBool.default(true),
});
export type LessonCreate = z.infer<typeof LessonCreate>;

/** Patched with `model_dump(exclude_none=True)`, so an explicit null means "leave it alone". */
export const LessonUpdate = z.object({
  title: z.string().nullable().optional(),
  video_url: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  duration_minutes: z.number().int().nullable().optional(),
  order_index: z.number().int().nullable().optional(),
  is_published: PyBool.nullable().optional(),
});
export type LessonUpdate = z.infer<typeof LessonUpdate>;

/**
 * The last three flags have no column behind them: they are schema defaults that only the
 * two student-facing reads overwrite, so every admin write answers with locked=false,
 * completed=false, accessible=true whatever the reader's real state is.
 */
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

// ---------------------------------------------------------------------------------------------
// Topic
// ---------------------------------------------------------------------------------------------

/** `CourseTopic(course_id=course_id, **data.model_dump())` — every key is always present. */
export const TopicCreate = z.object({
  title: z.string(),
  description: z.string().nullable().optional(),
  order_index: z.number().int().default(0),
});
export type TopicCreate = z.infer<typeof TopicCreate>;

/** Patched with `model_dump(exclude_none=True)`, so an explicit null means "leave it alone". */
export const TopicUpdate = z.object({
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  order_index: z.number().int().nullable().optional(),
});
export type TopicUpdate = z.infer<typeof TopicUpdate>;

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
  /**
   * The pupil's best completed homework on this topic, floored percent; null when none is
   * finished. Only the student course view sends it, so a locked topic can say what the one
   * before it still needs.
   */
  homework_best_pct?: number | null;
  /**
   * Open only because a teacher opened it ("Open up to", for the group or for this pupil): the
   * topic before it has homework the pupil has not got 70% on. The course view highlights it, so
   * the pupil knows to go back. Student course view only.
   */
  opened_below_pass?: boolean;
}

export interface TopicDetail extends TopicSummary {
  lessons: LessonResponse[];
}

// ---------------------------------------------------------------------------------------------
// Course
// ---------------------------------------------------------------------------------------------

/** `Course(**data.model_dump())` — cover_color defaults to the brand navy, not the column's. */
export const CourseCreate = z.object({
  title: z.string(),
  description: z.string().nullable().optional(),
  cover_color: z.string().default("#00356B"),
  cover_image_url: z.string().nullable().optional(),
  order_index: z.number().int().default(0),
  is_published: PyBool.default(true),
  is_mock_course: PyBool.default(false),
  is_book_course: PyBool.default(false),
  coming_soon: PyBool.default(false),
});
export type CourseCreate = z.infer<typeof CourseCreate>;

export const CourseUpdate = z.object({
  title: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  cover_color: z.string().nullable().optional(),
  cover_image_url: z.string().nullable().optional(),
  order_index: z.number().int().nullable().optional(),
  is_published: PyBool.nullable().optional(),
  is_mock_course: PyBool.nullable().optional(),
  is_book_course: PyBool.nullable().optional(),
  coming_soon: PyBool.nullable().optional(),
  window_skips_gate: PyBool.nullable().optional(),
  /** How many lessons apart the editor suggests a unit test. */
  unit_test_every: z.number().int().min(1).max(100).nullable().optional(),
  /** Whether the phone app lists the course (Admin → Mobile app). */
  show_in_app: PyBool.nullable().optional(),
});
export type CourseUpdate = z.infer<typeof CourseUpdate>;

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
  /** Advertised on the shelf but not openable yet — the card renders blurred with a pill. */
  coming_soon: boolean;
  /**
   * Whether a group's "Open up to N lessons" also skips the 70% homework gate here. Off: the
   * window only caps lessons, and a pupil still needs 70% on the homework before each topic.
   */
  window_skips_gate: boolean;
  topic_count: number;
  /** How many lessons apart the editor suggests a unit test (./unitTests.ts). */
  unit_test_every: number;
  /** Whether the phone app lists the course. The website ignores it. */
  show_in_app: boolean;
}

export interface CourseDetail extends CourseSummary {
  topics: TopicSummary[];
  is_enrolled: boolean;
  /** The course's published unit tests, each after the lesson it follows. */
  unit_tests: StudentUnitTest[];
}

// ---------------------------------------------------------------------------------------------
// Homework
// ---------------------------------------------------------------------------------------------

export interface HomeworkStartResponse {
  attempt_id: number;
  topic_id: number;
  question_ids: number[];
  total: number;
}

/** An unanswered question is still posted, with `answer` null or absent. */
export const HomeworkAnswerSubmit = z.object({
  question_id: z.number().int(),
  answer: z.string().nullable().optional(),
});
export type HomeworkAnswerSubmit = z.infer<typeof HomeworkAnswerSubmit>;

export const HomeworkSubmitRequest = z.object({
  answers: z.array(HomeworkAnswerSubmit),
});
export type HomeworkSubmitRequest = z.infer<typeof HomeworkSubmitRequest>;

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
  options: unknown[] | null;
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

/** The bare dicts `GET .../homework/{attempt_id}/questions` builds by hand. */
export interface HomeworkQuestionOut {
  id: number;
  question_text: string;
  question_type: string;
  options: unknown;
  question_image_url: string | null;
  passage: { text: string } | null;
}

// ---------------------------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------------------------

export const PoolAddRequest = z.object({
  question_id: z.number().int(),
});
export type PoolAddRequest = z.infer<typeof PoolAddRequest>;

export const EnrollRequest = z.object({
  user_id: z.number().int(),
});
export type EnrollRequest = z.infer<typeof EnrollRequest>;

/** `POST .../pool` answers with a dict, not the 204 the matching delete uses. */
export interface PoolAddResult {
  message: string;
  question_id: number;
}

/** `GET .../pool` — the stem is cut to its first 100 characters. */
export interface PoolItemOut {
  question_id: number;
  question_text: string;
}

export interface EnrollResult {
  message: string;
  user_id: number;
  course_id: number;
}

export interface EnrollmentOut {
  user_id: number;
  full_name: string | null;
  email: string;
  enrolled_at: string;
}

/** `POST .../lessons/{lesson_id}/complete` — 10 coins the first time, 0 on every repeat. */
export interface LessonCompleteResult {
  completed_at: string;
  points_earned: number;
}

export interface ShufflePoolResult {
  shuffled: number;
  skipped: number;
}

// ---------------------------------------------------------------------------------------------
// AI question import
// ---------------------------------------------------------------------------------------------

/**
 * `question_type`, `difficulty` and `domain` are bare `str` here rather than enums, so a
 * value outside the map is not a 422: an unknown type becomes a per-item error string, and
 * an unknown difficulty or domain silently falls back to medium / null.
 */
export const CourseQuestionImportItem = z.object({
  question_text: z.string(),
  question_type: z.string(),
  options: z.array(z.record(z.string(), z.unknown())).nullable().optional(),
  correct_answer: z.array(z.string()),
  difficulty: z.string().default("medium"),
  domain: z.string().nullable().optional(),
  explanation: z.string().nullable().optional(),
  passage_text: z.string().nullable().optional(),
  question_image_url: z.string().nullable().optional(),
});
export type CourseQuestionImportItem = z.infer<typeof CourseQuestionImportItem>;

export const CourseQuestionsImportRequest = z.object({
  questions: z.array(CourseQuestionImportItem),
});
export type CourseQuestionsImportRequest = z.infer<
  typeof CourseQuestionsImportRequest
>;

export interface CourseQuestionsImportResponse {
  created: number;
  added_to_pool: number;
  errors: string[];
  with_images: number;
}

// ---------------------------------------------------------------------------------------------
// Bulk pool import
// ---------------------------------------------------------------------------------------------

export const PoolBulkImportRequest = z.object({
  question_ids: z.array(z.number().int()),
});
export type PoolBulkImportRequest = z.infer<typeof PoolBulkImportRequest>;

export interface PoolBulkImportResponse {
  added: number;
  skipped: number;
  not_found: number;
}

// ---------------------------------------------------------------------------------------------
// Student progress monitor
// ---------------------------------------------------------------------------------------------

export interface TopicProgressItem {
  topic_id: number;
  title: string;
  lessons_completed: number;
  lessons_total: number;
  last_completed_at: string | null;
  homework_score: number | null;
}

/** `status` is one of "active", "slow", "inactive" — a plain string, not an enum. */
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
  status: string;
}

// ---------------------------------------------------------------------------------------------
// Homework question statistics
// ---------------------------------------------------------------------------------------------

/**
 * One distinct answer to one homework question and how many answer rows gave it. `is_correct`
 * is what the submit graded it as. A multiple-choice question lists every option in option
 * order, zero counts included, then any answer that matches no option id (older imports kept
 * option text). A grid-in lists its most frequent answers, at most `SPR_DISTRIBUTION_LIMIT`,
 * and `other_count` on the question says how many rows the cut left out.
 */
export interface HomeworkAnswerCount {
  answer: string;
  count: number;
  is_correct: boolean;
}

export const SPR_DISTRIBUTION_LIMIT = 8;

/**
 * A question's record across the completed attempts in scope. Every answer row counts, retakes
 * included: an attempt samples at most twenty questions from the pool, so retakes mostly meet
 * different questions. `blank` is a row with no answer; it is a miss, so
 * `correct + wrong + blank = answered` and `correct_pct` is `correct / answered`.
 */
export interface HomeworkQuestionStat {
  question_id: number;
  /** 1-based position in the topic's pool; null for a question since removed from it. */
  pool_position: number | null;
  question_text: string;
  question_image_url: string | null;
  question_type: string;
  options: unknown[] | null;
  correct_answer: string[];
  explanation: string | null;
  passage_id: number | null;
  domain: string | null;
  /** easy | medium | hard */
  difficulty: string;
  /** The question's skill tags, for filtering an export by topic; [] when untagged. */
  skill_tags: string[];
  answered: number;
  correct: number;
  wrong: number;
  blank: number;
  /** One decimal; null when nobody has answered it yet. */
  correct_pct: number | null;
  distribution: HomeworkAnswerCount[];
  other_count: number;
  /**
   * Only in a group's view: who is behind `wrong` and `blank`, one entry per student and answer,
   * blanks last. Absent from the school-wide view, which would name half the school.
   */
  wrong_by?: HomeworkWrongStudent[];
}

/** A student who missed a question: what they put (null = left blank) and how many times. */
export interface HomeworkWrongStudent {
  user_id: number;
  /** Their full name, else their email. */
  name: string;
  answer: string | null;
  count: number;
}

export interface HomeworkStatsPassage {
  id: number;
  title: string | null;
  content: string;
}

/**
 * The per-question table for one topic's homework. `questions` comes most-missed first
 * (lowest `correct_pct`, then most answered, then pool order); unanswered pool questions
 * close the list. Passages are listed once each and referenced by `passage_id`.
 */
export interface HomeworkStatsResponse {
  topic_id: number;
  topic_title: string;
  course_id: number;
  course_title: string;
  /** The group the figures are limited to, or null for every student. */
  group_id: number | null;
  pool_size: number;
  attempts: number;
  students: number;
  /** Mean attempt percentage, one decimal; null with no attempts. */
  avg_pct: number | null;
  /** Students whose best attempt reached 70%, over `students`; one decimal, null with none. */
  pass_rate: number | null;
  questions: HomeworkQuestionStat[];
  passages: HomeworkStatsPassage[];
}

/** One topic in the teacher's homework picker, with the group's figures for it. */
export interface GroupHomeworkTopic {
  course_id: number;
  course_title: string;
  topic_id: number;
  topic_title: string;
  order_index: number;
  pool_size: number;
  /** Group members with at least one completed attempt. */
  students_done: number;
  /** Group members whose best attempt reached 70%. */
  students_passed: number;
  avg_pct: number | null;
  last_completed_at: string | null;
}

export interface GroupHomeworkTopicsResponse {
  group_id: number;
  members: number;
  topics: GroupHomeworkTopic[];
}

export const HomeworkStatsQuery = z.object({
  group_id: queryInt({ ge: 1 }),
});

// ---------------------------------------------------------------------------------------------
// Per-pupil topic order
// ---------------------------------------------------------------------------------------------

/**
 * A course's topics in another order, for the pupils listed. `topic_ids` must name topics of
 * this course, each once; topics left out follow in the course's own order. `user_ids` is the
 * whole membership — a pupil already in another order of the same course is moved here.
 */
export const TopicOrderCreate = z.object({
  name: z.string().trim().min(1).max(100),
  topic_ids: z.array(z.number().int().positive()).max(500),
  user_ids: z.array(z.number().int().positive()).max(2000).default([]),
});
export type TopicOrderCreate = z.infer<typeof TopicOrderCreate>;

/** Every key optional; `user_ids`, when sent, replaces the membership. */
export const TopicOrderUpdate = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  topic_ids: z.array(z.number().int().positive()).max(500).optional(),
  user_ids: z.array(z.number().int().positive()).max(2000).optional(),
});
export type TopicOrderUpdate = z.infer<typeof TopicOrderUpdate>;

export interface TopicOrderStudent {
  user_id: number;
  full_name: string | null;
  email: string;
}

export interface TopicOrderOut {
  id: number;
  course_id: number;
  name: string;
  topic_ids: number[];
  students: TopicOrderStudent[];
  created_at: string;
  updated_at: string;
}
