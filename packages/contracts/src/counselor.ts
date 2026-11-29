/**
 * Port of the Pydantic models in backend/app/api/v1/endpoints/counselor.py.
 *
 * Only the two student-facing routes are here so far — `POST /counselor/join` and
 * `GET /counselor/my-class`, the pair the classes page uses. The head-counselor half of the
 * file (classes, students, leaderboard) arrives with its own routes later.
 *
 * Both of these routes are declared `-> dict` with no `response_model`, so what reaches the
 * wire is the dict literal itself: the keys in the order they are spelled, and datetimes run
 * through `jsonable_encoder`, which writes Python's own `isoformat()` — a `+00:00` offset
 * where Pydantic's serializer would have written `Z`.
 */
import { z } from "zod";
import { queryPattern } from "./query";

/** `JoinClassRequest` — a bare required string; it is trimmed and upper-cased on arrival. */
export const JoinClassRequest = z.object({
  join_code: z.string(),
});
export type JoinClassRequest = z.infer<typeof JoinClassRequest>;

/** The 201 body of `POST /counselor/join`. */
export interface JoinClassResult {
  message: string;
  class_name: string;
}

/**
 * The 200 body of `GET /counselor/my-class`. The route answers a bare `null` — not a 404 —
 * when the student is in no active class.
 */
export interface MyCounselorClassOut {
  class_id: number;
  class_name: string;
  description: string | null;
  /** The student is shown the code of the class they are already in. */
  join_code: string;
  counselor_name: string | null;
  counselor_email: string;
  /** `datetime.isoformat()`, so `+00:00` rather than `Z`. */
  joined_at: string;
}

// === The head-counselor half ===

/**
 * `ClassCreate`. `name` is required and bounded; `description` is optional with a bound the
 * `ClassUpdate` twin below does not have.
 */
export const ClassCreate = z.object({
  name: z.string().min(1).max(255),
  description: z.string().max(1000).nullable().default(null),
});
export type ClassCreate = z.infer<typeof ClassCreate>;

/**
 * `ClassUpdate`. Both fields default to `None` and the route applies them with
 * `if data.x is not None`, so an explicit `{"description": null}` is a no-op rather than a
 * way to clear the description — there is no way to clear it through this route at all.
 * `description` carries no `max_length` here, so a 1001-character description is refused on
 * create and accepted on update.
 */
export const ClassUpdate = z.object({
  name: z.string().min(1).max(255).nullable().default(null),
  description: z.string().nullable().default(null),
});
export type ClassUpdate = z.infer<typeof ClassUpdate>;

/**
 * `ClassResponse`. The keys are in Pydantic field order, and `created_at` goes through
 * Pydantic's serializer (a `Z` offset), not the `+00:00` the two dict-returning routes above
 * produce.
 *
 * `active_member_count` is honest on `GET /classes` and hardcoded to `0` on the PATCH
 * response — the update route never counts them.
 */
export interface ClassResponse {
  id: number;
  name: string;
  description: string | null;
  join_code: string;
  is_active: boolean;
  member_count: number;
  active_member_count: number;
  /**
   * Added after the port: the mean of the members' `latest_score`, over the members who have
   * one, or `null` when nobody in the class has sat a test yet. Rounded the same (banker's)
   * way as every other score the API prints.
   */
  avg_latest_score: number | null;
  /** Added after the port: the members' `total_tests_taken`, summed. */
  total_tests_taken: number;
  created_at: string;
}

/** One course a class member is enrolled on, with how far through it they are. */
export interface StudentCourseProgress {
  course_id: number;
  course_title: string;
  is_book_course: boolean;
  is_mock_course: boolean;
  lessons_completed: number;
  /** Published lessons only — a draft lesson is not something a student can finish. */
  total_lessons: number;
}

/** `StudentStat` — one row of `GET /counselor/classes/{id}/students`. */
export interface StudentStat {
  student_id: number;
  full_name: string | null;
  email: string;
  phone: string | null;
  avatar_url: string | null;
  subscription_active: boolean;
  subscription_expires_at: string | null;
  tests_taken: number;
  latest_score: number | null;
  highest_score: number | null;
  average_score: number | null;
  study_time_minutes: number;
  current_streak: number;
  last_activity: string | null;
  /** `round()` of a weighted blend of the four analytics columns — see `productivity()`. */
  productivity_score: number;
  /**
   * Added after the port: completed attempts on tests flagged `in_mock_course`, which is the
   * same definition the mock-results admin page uses. `tests_taken` above counts everything.
   */
  mock_tests_completed: number;
  /** Added after the port: every course the student is enrolled on, in shelf order. */
  courses: StudentCourseProgress[];
  joined_at: string;
}

/**
 * `LeaderboardEntry`, exported under a longer name because `analytics.ts` already owns the
 * short one. A smaller projection than `StudentStat`, and `rank` is a plain 1-based
 * index over the sorted list rather than a competition rank, so two students on the same
 * score still get consecutive numbers.
 */
export interface CounselorLeaderboardEntry {
  rank: number;
  student_id: number;
  full_name: string | null;
  avatar_url: string | null;
  tests_taken: number;
  latest_score: number | null;
  average_score: number | null;
  current_streak: number;
  study_time_minutes: number;
  productivity_score: number;
  subscription_active: boolean;
}

/** The four orderings the leaderboard understands. */
type CounselorSort = "productivity" | "score" | "tests" | "streak";

/** `sort_by` on the leaderboard: an anchored pattern, so anything else is a 422. */
export const LeaderboardSortQuery = z.object({
  sort_by: queryPattern<CounselorSort>("^(productivity|score|tests|streak)$", "productivity"),
});
export type LeaderboardSortQuery = z.infer<typeof LeaderboardSortQuery>;
/**
 * One row of the admin's "Head Counselors" section. It has no Python ancestor: the old back
 * office had no such page, and `GET /users?role=head_counselor` answers with plain user rows
 * and none of the counts, which is the whole reason this shape exists.
 *
 * The class and student counts are over the counselor's live classes only, the same set their
 * own portal shows. "Active" means a live non-free subscription, the same rule
 * `active_member_count` uses — a student in two of one counselor's classes is counted twice
 * there and once here, because here the question is how many people they look after.
 */
export interface AdminCounselorOut {
  id: number;
  full_name: string | null;
  email: string;
  phone: string | null;
  is_active: boolean;
  created_at: string;
  class_count: number;
  active_class_count: number;
  student_count: number;
  active_student_count: number;
}
