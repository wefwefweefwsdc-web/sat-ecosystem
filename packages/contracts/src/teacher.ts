/**
 * Port of the Pydantic models in backend/app/api/v1/endpoints/teacher.py.
 *
 * One file, three audiences: a teacher managing their own groups under `/teacher/*`, an admin
 * managing everybody's under `/admin/*`, and a single student-facing route, `GET /groups/my`.
 * Four of the `/teacher/*` routes are guarded by `AdminUser` despite the prefix — that is the
 * Python file's own shape, and the routes reproduce it rather than tidying it.
 *
 * The interfaces record Pydantic's field order, which is the order that reaches the wire.
 *
 * Two request models in the Python file are not here. `AddStudentByCodeRequest` is declared and
 * never referenced by any route; porting it would invent an endpoint that does not exist.
 */
import { z } from "zod";
import { PyBool } from "./common";
import { queryBool } from "./query";
import { pyDate, pyDateUnset } from "./datetime";

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

/**
 * `GroupCreate`. `name` is the only required field; `lessons_per_week` is stored and never read
 * by any route in this file, and `schedule_days` is a bare `list[str]` with no membership check,
 * so `["blursday"]` is accepted and simply matches no weekday when the lessons are generated.
 */
export const GroupCreate = z.object({
  name: z.string(),
  description: z.string().nullable().default(null),
  course_id: z.number().int().nullable().default(null),
  sat_exam_date: pyDate(),
  schedule_days: z.array(z.string()).nullable().default(null),
  lessons_per_week: z.number().int().default(2),
});
export type GroupCreate = z.infer<typeof GroupCreate>;

/**
 * `GroupUpdate`, applied with `model_dump(exclude_unset=True)` and a bare `setattr`, so every
 * field is three-valued: absent leaves the column alone, a value writes it, and an explicit
 * `null` writes SQL NULL — which is a 500 on the five columns that are NOT NULL. That is the
 * Python behaviour exactly; the route does not defend against it either.
 */
export const GroupUpdate = z.object({
  name: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
  course_id: z.number().int().nullable().optional(),
  sat_exam_date: pyDateUnset(),
  schedule_days: z.array(z.string()).nullable().optional(),
  lessons_per_week: z.number().int().nullable().optional(),
  unlocked_lesson_count: z.number().int().nullable().optional(),
  is_active: PyBool.nullable().optional(),
});
export type GroupUpdate = z.infer<typeof GroupUpdate>;

/**
 * `LessonCreate`. `lesson_order` is unique per group, so a repeat is a 500, not a 400.
 *
 * Prefixed `Group` here because ./courses already exports a `LessonCreate` for the lessons
 * inside a course topic — two unrelated Python models that happen to share a name.
 */
export const GroupLessonCreate = z.object({
  name: z.string(),
  lesson_order: z.number().int(),
  scheduled_date: pyDate(),
  notes: z.string().nullable().default(null),
});
export type GroupLessonCreate = z.infer<typeof GroupLessonCreate>;

/** `LessonUpdate` — `exclude_unset` again, and `lesson_order` is deliberately not patchable. */
export const GroupLessonUpdate = z.object({
  name: z.string().nullable().optional(),
  scheduled_date: pyDateUnset(),
  is_conducted: PyBool.nullable().optional(),
  is_unlocked: PyBool.nullable().optional(),
  notes: z.string().nullable().optional(),
});
export type GroupLessonUpdate = z.infer<typeof GroupLessonUpdate>;

/** `AddStudentRequest` — an admin adds a student to a group by user id. */
export const AddStudentRequest = z.object({
  user_id: z.number().int(),
});
export type AddStudentRequest = z.infer<typeof AddStudentRequest>;

/** `AssignTestRequest` — shared by the group and the per-user test-access routes. */
export const AssignTestRequest = z.object({
  test_id: z.number().int(),
});
export type AssignTestRequest = z.infer<typeof AssignTestRequest>;

/** `GroupCourseLinkCreate`. A negative `unlocked_lesson_count` is stored as sent here. */
export const GroupCourseLinkCreate = z.object({
  course_id: z.number().int(),
  unlocked_lesson_count: z.number().int().default(0),
});
export type GroupCourseLinkCreate = z.infer<typeof GroupCourseLinkCreate>;

/** `GroupCourseLinkUpdate`. The PATCH route clamps this one with `max(0, …)`; create does not. */
export const GroupCourseLinkUpdate = z.object({
  unlocked_lesson_count: z.number().int(),
});
export type GroupCourseLinkUpdate = z.infer<typeof GroupCourseLinkUpdate>;

/**
 * `GroupListQuery` — the opt-in that brings archived groups back into a list. Only the two
 * staff-facing lists accept it; `GET /groups/my` always hides archived groups from students
 * and has no escape hatch, which is the whole point of the feature.
 */
export const GroupListQuery = z.object({
  include_archived: queryBool.transform((value) => value ?? false),
});
export type GroupListQuery = z.infer<typeof GroupListQuery>;

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

/** `LessonOut` — a group lesson. `GET /groups/my` sends only the unlocked ones. */
export interface GroupLessonOut {
  id: number;
  name: string;
  /** Unique per group, so it orders the list with no tie left to break. */
  lesson_order: number;
  /** A bare date, rendered `YYYY-MM-DD`. */
  scheduled_date: string | null;
  is_conducted: boolean;
  is_unlocked: boolean;
  notes: string | null;
  created_at: string;
}

/** `MyGroupOut` — one enrolment of the current student, with the group it belongs to. */
export interface MyGroupOut {
  id: number;
  name: string;
  description: string | null;
  sat_exam_date: string | null;
  schedule_days: string[] | null;
  lessons_per_week: number;
  unlocked_lesson_count: number;
  course_id: number | null;
  course_title: string | null;
  teacher_name: string | null;
  /** The group's unlocked lessons, ordered by `lesson_order`; locked ones are filtered out. */
  lessons: GroupLessonOut[];
}

/**
 * `GroupOut`. `teacher_name` is filled from the *caller* on the three read/write routes that
 * send it — an admin reading someone else's group would see their own name — except on create,
 * where the caller is the teacher anyway. `student_count` counts only active enrolments on
 * those three and **every** enrolment on create, where there are none yet either way.
 */
export interface GroupOut {
  id: number;
  name: string;
  description: string | null;
  sat_exam_date: string | null;
  schedule_days: string[] | null;
  lessons_per_week: number;
  unlocked_lesson_count: number;
  is_active: boolean;
  /** Non-null once archived. Archiving hides a group from lists; it deletes nothing. */
  archived_at: string | null;
  course_id: number | null;
  course_title: string | null;
  teacher_name: string | null;
  student_count: number;
  lessons: GroupLessonOut[];
  created_at: string;
}

/** `GroupSummaryOut` — the list form: no `lessons`, no `teacher_name`, plus the next date. */
export interface GroupSummaryOut {
  id: number;
  name: string;
  description: string | null;
  sat_exam_date: string | null;
  schedule_days: string[] | null;
  lessons_per_week: number;
  unlocked_lesson_count: number;
  is_active: boolean;
  archived_at: string | null;
  course_id: number | null;
  course_title: string | null;
  student_count: number;
  /** The earliest scheduled lesson date not before today, or null. */
  next_lesson_date: string | null;
  created_at: string;
}

/** `AdminGroupOut` — every group in the system, with its owner spelled out. */
export interface AdminGroupOut {
  id: number;
  name: string;
  description: string | null;
  teacher_id: number;
  teacher_name: string | null;
  teacher_email: string | null;
  course_id: number | null;
  course_title: string | null;
  student_count: number;
  sat_exam_date: string | null;
  schedule_days: string[] | null;
  is_active: boolean;
  archived_at: string | null;
}

/**
 * `StudentOut`. `enrolled_at` is the *enrolment* row's `created_at` on the group route, the
 * *user* row's on `GET /admin/students`, and the wall clock on the add-student response —
 * three different clocks behind one field name.
 */
export interface StudentOut {
  id: number;
  full_name: string | null;
  email: string;
  is_active: boolean;
  enrolled_at: string;
}

/** `CourseLessonOut` — the flat lesson picker for a group's legacy single course. */
export interface CourseLessonOut {
  /** 1-based across the whole course, counting published lessons only. */
  position: number;
  topic_id: number;
  topic_title: string;
  lesson_id: number;
  lesson_title: string;
}

/** `GroupCourseLinkOut` — one course attached to a group, with its unlock counter. */
export interface GroupCourseLinkOut {
  id: number;
  course_id: number;
  course_title: string;
  is_mock_course: boolean;
  /**
   * Whether the count also skips the 70% homework gate in this course (the admin's switch in the
   * course editor). False: it only caps lessons, and a pupil still needs 70% inside it.
   */
  window_skips_gate: boolean;
  unlocked_lesson_count: number;
  /** Published lessons in the course. Regular courses, on the list and after a +/−. */
  total_lessons?: number;
  /**
   * The last lesson the count opens, counted along the order the group's pupils walk (the order
   * connected to the group, else the course's own); null when it opens none. Lets a teacher see
   * where the window ends after an admin moves lessons around.
   */
  unlocked_through?: { topic_title: string; lesson_title: string } | null;
}

/** `GroupStudentUnlockUpdate` — "Open up to" for one pupil; 0, or anything up to the group's, clears it. */
export const GroupStudentUnlockUpdate = z.object({
  // Capped well inside a Postgres integer, so a silly number is a 422 and never a 500.
  unlocked_lesson_count: z.number().int().max(100_000),
});
export type GroupStudentUnlockUpdate = z.infer<typeof GroupStudentUnlockUpdate>;

/** A homework a pupil is under 70% on, inside the window a teacher opened past it. */
export interface BelowPassOut {
  topic_id: number;
  topic_title: string;
  /** Best completed attempt, floored %; null when none is finished. */
  best_pct: number | null;
}

/** One pupil's window in one group course: the group's, or wider when opened for them alone. */
export interface GroupStudentUnlockOut {
  student_id: number;
  full_name: string | null;
  /** Opened for this pupil alone; null when they follow the group. */
  own_unlocked: number | null;
  /** What they actually get from this group: the larger of the group's and their own. */
  effective_unlocked: number;
  /** The last lesson that opens, along this pupil's walk; null when none. */
  unlocked_through: { topic_title: string; lesson_title: string } | null;
  /** Homeworks under 70% that the window opened past, in walk order. */
  below_pass: BelowPassOut[];
  /** Topics opened for this pupil alone, outside the window, in walk order. */
  opened_topics: { topic_id: number; topic_title: string }[];
  /** Topics the window already opens in full, so there is nothing to open one by one. */
  window_topic_ids: number[];
}

/** `GET /teacher/groups/{id}/courses/{course_id}/students` */
export interface GroupCourseStudentsOut {
  course_id: number;
  group_unlocked: number;
  total_lessons: number;
  /** Every topic of the course in its own order, for the "open one lesson" picker. */
  topics: { topic_id: number; topic_title: string; lesson_count: number }[];
  /** Topics opened for every pupil of the group, outside the window, in the group's walk order. */
  group_opened_topics: { topic_id: number; topic_title: string }[];
  /** Topics the group's own window opens in full, along the group's walk. */
  group_window_topic_ids: number[];
  students: GroupStudentUnlockOut[];
}

/** `MockTestOut` — the assignment picker's view of a test. */
export interface MockTestOut {
  id: number;
  title: string;
  is_mock: boolean;
  mock_code: string | null;
}

/**
 * `CourseLinkProgressOut` — one course's worth of progress for one student.
 *
 * `total_lessons` is not the course's length: it is how many lessons the group has *unlocked*,
 * capped by how many exist. A mock course ignores its own counter below three.
 */
export interface CourseLinkProgressOut {
  course_id: number;
  course_title: string;
  is_mock_course: boolean;
  unlocked_lesson_count: number;
  total_lessons: number;
  lessons_completed: number;
  current_topic: string | null;
  last_activity: string | null;
  /** Every attempt's % averaged. Kept for old clients; the web shows `homeworks` instead. */
  homework_avg: number | null;
  /** "active" (<3 days), "slow" (3-7 days), "inactive" (older, or never). */
  status: string;
  /** Regular course: one entry per homework the student submitted, in their walk order. */
  homeworks?: HomeworkScoreOut[];
  /**
   * Regular course: the homeworks under 70% (or not done) that the teacher's "Open up to" let
   * this student past — what the teacher views highlight. `unlocked_lesson_count` above is the
   * student's own window: the group's, or wider where it was opened for them alone.
   */
  below_pass?: BelowPassOut[];
  /** Mock course: one entry per test of the folder the student finished, oldest first. */
  mock_scores?: MockScoreOut[];
}

/** One topic's homework for one student. Percentages are 0-100, one decimal. */
export interface HomeworkScoreOut {
  topic_id: number;
  topic_title: string;
  /** The first submitted attempt — before any retake. */
  first_pct: number | null;
  best_pct: number | null;
  attempts: number;
  last_at: string | null;
}

/**
 * One mock test for one student. The scores are the first sitting's: a retake meets questions
 * the student has already seen. `best_total` and `attempts` say whether it was retaken.
 */
export interface MockScoreOut {
  test_id: number;
  test_title: string;
  /** "full", "rw_only", "math_only" or "single_module". */
  scope: string;
  total_score: number | null;
  rw_score: number | null;
  math_score: number | null;
  best_total: number | null;
  attempts: number;
  completed_at: string | null;
}

/**
 * Minutes a student spent, counted from what the platform records: homework from start to
 * submit, tests from the module timers (else start to finish). Each attempt is capped, so one
 * left open overnight does not read as a day of work. Lessons and vocabulary keep no time.
 */
export interface TimeSpentOut {
  homework_minutes: number;
  mock_minutes: number;
  /** Every other finished test: practice tests, section drills sat as tests. */
  test_minutes: number;
  total_minutes: number;
}

/** `StudentAnalyticsOut` — a student and their progress across every course of one group. */
export interface StudentAnalyticsOut {
  user_id: number;
  full_name: string | null;
  email: string;
  phone: string | null;
  enrolled_at: string;
  courses: CourseLinkProgressOut[];
  time_spent?: TimeSpentOut;
  /**
   * The average of the student's latest three full mock tests (first sittings), rounded to 10.
   * Null until two exist.
   */
  predicted_score?: number | null;
  /** How many mocks the prediction averaged (2 or 3), 0 when there is none. */
  predicted_from?: number;
}
