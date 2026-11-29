/**
 * Port of the Pydantic models declared inline in backend/app/api/v1/endpoints/organizations.py.
 *
 * Every route in that file is declared `-> dict` with no `response_model`, so what reaches the
 * wire is the dict literal itself: the keys in the order they are spelled, and every datetime
 * put there by an explicit `.isoformat()` call — Python's own form, with a `+00:00` offset
 * rather than the `Z` Pydantic's serializer writes.
 *
 * Names carry an `Org` prefix where the Python name would collide with counselor.py's
 * unrelated `ClassCreate` / `ClassResponse`; the shapes are the Python ones untouched.
 *
 * `OrganizationUpdate` is not ported: it is declared in the Python file and no route uses it.
 */
import { z } from "zod";
import { pyDatetime } from "./datetime";
import { queryInt, queryIntDefault } from "./query";

// ---------------------------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------------------------

/**
 * `OrganizationCreate`. Only `name` and `slug` carry a length; `org_type` is a free string with
 * a default, and the column behind it is `varchar(50)` — see the note on the create route for
 * what an over-long one does.
 *
 * The whole model is splatted into the ORM constructor (`Organization(**data.model_dump())`),
 * so the seven fields here are exactly the seven columns the insert sets.
 */
export const OrganizationCreate = z.object({
  name: z.string().max(255),
  slug: z.string().max(255),
  description: z.string().nullable().default(null),
  org_type: z.string().default("learning_center"),
  email: z.string().nullable().default(null),
  phone: z.string().nullable().default(null),
  address: z.string().nullable().default(null),
});
export type OrganizationCreate = z.infer<typeof OrganizationCreate>;

/**
 * `ClassCreate`. `schedule` has no `max_length` while its column is `varchar(255)`, so a long
 * schedule is a reachable database error — and because the route flushes inside the handler,
 * that error surfaces as the plain-text 500 Starlette writes for an unhandled exception.
 */
export const OrgClassCreate = z.object({
  name: z.string().max(255),
  description: z.string().nullable().default(null),
  schedule: z.string().nullable().default(null),
  start_date: pyDatetime(),
  end_date: pyDatetime(),
});
export type OrgClassCreate = z.infer<typeof OrgClassCreate>;

/**
 * `AssignmentCreate`. `assignment_type` is the only required field besides `title`, carries no
 * `max_length`, and lands in a `varchar(50)` column — the same reachable 500 as `schedule`.
 *
 * `student_ids` is read with `if data.student_ids:`, so `[]` and `null` are the same thing.
 */
export const OrgAssignmentCreate = z.object({
  title: z.string().max(255),
  description: z.string().nullable().default(null),
  class_id: z.number().int().nullable().default(null),
  student_ids: z.array(z.number().int()).nullable().default(null),
  assignment_type: z.string(),
  test_id: z.number().int().nullable().default(null),
  content_ids: z.array(z.number().int()).nullable().default(null),
  due_date: pyDatetime(),
  max_attempts: z.number().int().nullable().default(null),
});
export type OrgAssignmentCreate = z.infer<typeof OrgAssignmentCreate>;

// ---------------------------------------------------------------------------------------------
// Query strings
// ---------------------------------------------------------------------------------------------

/** `role: str | None = None`, `page: int = Query(1, ge=1)`, `page_size: int = Query(50, ge=1, le=100)`. */
export const OrgMembersQuery = z.object({
  role: z.string().optional(),
  page: queryIntDefault(1, { ge: 1 }),
  page_size: queryIntDefault(50, { ge: 1, le: 100 }),
});
export type OrgMembersQuery = z.infer<typeof OrgMembersQuery>;

/**
 * `user_id: int = None`, `email: str = None`, `role: str = "student"` — a POST whose payload is
 * entirely in the query string. `user_id` is annotated `int`, not `int | None`, so an empty
 * `?user_id=` is a 422 rather than a fallthrough to the email branch; only an absent parameter
 * (or a literal `0`, which the handler's `if user_id:` reads as falsy) reaches `email`.
 */
export const OrgAddMemberQuery = z.object({
  user_id: queryInt(),
  email: z.string().optional(),
  role: z.string().default("student"),
});
export type OrgAddMemberQuery = z.infer<typeof OrgAddMemberQuery>;

/**
 * `class_id: int | None = None`. The handler filters with `if class_id:`, so `?class_id=0`
 * parses fine and then quietly means "no filter".
 */
export const OrgAssignmentsQuery = z.object({
  class_id: queryInt(),
});
export type OrgAssignmentsQuery = z.infer<typeof OrgAssignmentsQuery>;

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

/** One row of `GET /organizations`. */
export interface OrgSummary {
  id: number;
  name: string;
  slug: string;
  org_type: string;
  logo_url: string | null;
  /** The caller's own role in this organization, not a property of the organization. */
  my_role: string;
}

export interface OrgListOut {
  organizations: OrgSummary[];
}

/** The 201 body of `POST /organizations`. */
export interface OrgCreatedOut {
  id: number;
  slug: string;
  message: string;
}

/** `GET /organizations/{org_id}`. Both counts are of *active* rows only. */
export interface OrgDetailOut {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  org_type: string;
  logo_url: string | null;
  website: string | null;
  email: string | null;
  phone: string | null;
  address: string | null;
  my_role: string;
  member_count: number;
  class_count: number;
}

/**
 * One row of `GET /organizations/{org_id}/members`. `id` is the membership row's id and
 * `user_id` the user's; `grade_level`, `target_score` and `test_date` live on the membership,
 * so the same person can have different targets in two organizations.
 */
export interface OrgMemberOut {
  id: number;
  user_id: number;
  email: string;
  full_name: string | null;
  role: string;
  grade_level: number | null;
  target_score: number | null;
  /** `datetime.isoformat()`, so `+00:00` rather than `Z`. */
  test_date: string | null;
  /** The membership's `created_at`, renamed on the way out. */
  joined_at: string;
}

export interface OrgMembersOut {
  members: OrgMemberOut[];
  total: number;
  page: number;
  page_size: number;
}

/** `POST /organizations/{org_id}/members` — a 200, not a 201, and the two shapes differ. */
export interface OrgMemberAddedOut {
  message: string;
  user_id?: number;
}

/** One row of `GET /organizations/{org_id}/classes`. */
export interface OrgClassOut {
  id: number;
  name: string;
  description: string | null;
  schedule: string | null;
  teacher_id: number | null;
}

export interface OrgClassesOut {
  classes: OrgClassOut[];
}

/** The 201 body of `POST /organizations/{org_id}/classes`. */
export interface OrgClassCreatedOut {
  id: number;
  message: string;
}

/**
 * One row of `GET /organizations/{org_id}/classes/{class_id}/students`. The two stats are of
 * the student's whole history on the platform, not of this class or this organization.
 */
export interface OrgClassStudentOut {
  user_id: number;
  email: string;
  full_name: string | null;
  /** `datetime.isoformat()`, so `+00:00` rather than `Z`. */
  enrolled_at: string;
  latest_score: number | null;
  tests_completed: number;
}

export interface OrgClassStudentsOut {
  students: OrgClassStudentOut[];
}

/** A bare `{"message": ...}` — the shape of every class-enrolment answer. */
export interface OrgSimpleMessageOut {
  message: string;
}

/** One row of `GET /organizations/{org_id}/assignments`. */
export interface OrgAssignmentOut {
  id: number;
  title: string;
  description: string | null;
  assignment_type: string;
  /** `datetime.isoformat()`, so `+00:00` rather than `Z`. */
  due_date: string | null;
  class_id: number | null;
  /** The *caller's* submission status; `"not_started"` when they have none. */
  submission_status: string;
  grade: number | null;
}

export interface OrgAssignmentsOut {
  assignments: OrgAssignmentOut[];
}

/** The 201 body of `POST /organizations/{org_id}/assignments`. */
export interface OrgAssignmentCreatedOut {
  id: number;
  message: string;
}

/**
 * `GET /organizations/{org_id}/dashboard`. `member_counts` is keyed by role with only the roles
 * that have at least one active member present, and `average_score` is `None` — not 0 — when
 * the organization has no students, no completed attempts, or an average that is itself zero.
 */
export interface OrgDashboardOut {
  member_counts: Record<string, number>;
  class_count: number;
  student_count: number;
  tests_completed: number;
  average_score: number | null;
}
