/**
 * Mock sittings: one test, many named rooms.
 *
 * `tests.mock_code` gives a test exactly one code, with no name, no seat cap and no record of
 * who used it. Running the same test in 200 schools needs one code *per school*, each carrying
 * the school's name, its seat cap and its own roster — which is what a sitting is.
 *
 * Nothing here is a port: there is no FastAPI original. So the response shapes are written the
 * way a TypeScript API would write them — fields in a sensible order, `id` first — rather than
 * in the Pydantic MRO order the rest of this package reproduces. Request bodies are Zod (they
 * are parsed); responses are plain interfaces (they are only produced). That is the same split
 * `tests.ts` makes.
 */
import { z } from "zod";
import { PyBool } from "./common";
import { queryInt } from "./query";

export const MOCK_SESSION_STATUSES = ["draft", "active", "closed"] as const;
export type MockSessionStatus = (typeof MOCK_SESSION_STATUSES)[number];

export const MOCK_PARTICIPANT_STATUSES = [
  "joined",
  "started",
  "submitted",
  "no_show",
  "removed",
] as const;
export type MockParticipantStatus = (typeof MOCK_PARTICIPANT_STATUSES)[number];

const MockSessionStatusEnum = z.enum(MOCK_SESSION_STATUSES);

/** A whole SAT sitting is at most a few hundred desks; 2000 is a typo guard, not a policy. */
const MaxParticipants = z.number().int().min(1).max(2000);

/**
 * The cap the dialog opens with. One computer lab.
 */
export const DEFAULT_MAX_PARTICIPANTS = 30;

/** Bulk create tops out here so one bad paste cannot mint tens of thousands of codes. */
export const MAX_BULK_TITLES = 500;

// === Requests ===

export const MockSessionCreate = z.object({
  test_id: z.number().int(),
  title: z.string().trim().min(1).max(255),
  max_participants: MaxParticipants.default(DEFAULT_MAX_PARTICIPANTS),
  scheduled_for: z.string().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  /** Open it immediately instead of leaving it in `draft`. */
  activate: PyBool.optional(),
});
export type MockSessionCreate = z.infer<typeof MockSessionCreate>;

/** One textarea, one school per line, one shared cap. */
export const MockSessionBulkCreate = z.object({
  test_id: z.number().int(),
  titles: z.array(z.string().trim().min(1).max(255)).min(1).max(MAX_BULK_TITLES),
  max_participants: MaxParticipants.default(DEFAULT_MAX_PARTICIPANTS),
  scheduled_for: z.string().nullable().optional(),
  activate: PyBool.optional(),
});
export type MockSessionBulkCreate = z.infer<typeof MockSessionBulkCreate>;

export const MockSessionUpdate = z.object({
  title: z.string().trim().min(1).max(255).optional(),
  max_participants: MaxParticipants.optional(),
  status: MockSessionStatusEnum.optional(),
  scheduled_for: z.string().nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});
export type MockSessionUpdate = z.infer<typeof MockSessionUpdate>;

export const MockSessionListQuery = z.object({
  test_id: queryInt({ ge: 1 }),
  status: MockSessionStatusEnum.optional(),
});
export type MockSessionListQuery = z.infer<typeof MockSessionListQuery>;

export const MockSessionReportsQuery = z.object({
  test_id: queryInt({ ge: 1 }),
});
export type MockSessionReportsQuery = z.infer<typeof MockSessionReportsQuery>;

export const MockSessionCloseBatch = z.object({
  session_ids: z.array(z.number().int()).min(1).max(MAX_BULK_TITLES),
});
export type MockSessionCloseBatch = z.infer<typeof MockSessionCloseBatch>;

/** The read side of the gate switch, so the admin panel can render it in the right position. */
export const MockSessionSettingsQuery = z.object({
  test_id: queryInt({ ge: 1 }),
});
export type MockSessionSettingsQuery = z.infer<typeof MockSessionSettingsQuery>;

export const MockSessionSettingsUpdate = z.object({
  test_id: z.number().int(),
  requires_mock_session: PyBool,
});
export type MockSessionSettingsUpdate = z.infer<typeof MockSessionSettingsUpdate>;

/**
 * Codes are typed by a nervous sixteen-year-old off a whiteboard, so they are upper-cased and
 * stripped of spaces before they are looked up. 20 is the column width.
 */
export const MockSessionCodeBody = z.object({
  code: z.string().trim().min(1).max(20),
});
export type MockSessionCodeBody = z.infer<typeof MockSessionCodeBody>;

export const MockSessionJoin = z.object({
  code: z.string().trim().min(1).max(20),
  display_name: z.string().trim().max(255).optional(),
});
export type MockSessionJoin = z.infer<typeof MockSessionJoin>;

/** Admin correcting a name before printing, or striking someone off the roster. */
export const MockParticipantUpdate = z.object({
  display_name: z.string().trim().min(1).max(255).optional(),
  status: z.enum(MOCK_PARTICIPANT_STATUSES).optional(),
});
export type MockParticipantUpdate = z.infer<typeof MockParticipantUpdate>;

// === Responses (types only — these are produced, never parsed) ===

export interface MockSessionResponse {
  id: number;
  test_id: number;
  test_title: string;
  title: string;
  code: string;
  max_participants: number;
  seats_taken: number;
  seats_left: number;
  status: MockSessionStatus;
  scheduled_for: string | null;
  opened_at: string | null;
  closed_at: string | null;
  notes: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** Rolled up from the roster, so the exam-day board does not need a second call. */
  submitted_count: number;
  average_total: number | null;
}

export interface MockSessionListResponse {
  items: MockSessionResponse[];
  total: number;
}

export interface MockSessionBulkResponse {
  created: MockSessionResponse[];
}

/** What a pupil is shown after typing a code, before anything is written. */
export interface MockSessionPreview {
  session_id: number;
  session_title: string;
  test_id: number;
  test_title: string;
  code: string;
  status: MockSessionStatus;
  max_participants: number;
  seats_taken: number;
  seats_left: number;
  scheduled_for: string | null;
  /** Set when this account is already on the roster — the join screen then says "rejoin". */
  already_joined: boolean;
  /** Set once this account has handed the paper in. The code is spent; the join screen says so. */
  already_submitted: boolean;
  display_name: string | null;
}

export interface MockSessionJoinResponse extends MockSessionPreview {
  participant_id: number;
}

export interface MockParticipantRow {
  id: number;
  user_id: number;
  display_name: string;
  attempt_id: number | null;
  status: MockParticipantStatus;
  rw_score: number | null;
  math_score: number | null;
  total_score: number | null;
  joined_at: string | null;
  submitted_at: string | null;
}

/** Everything one printed page needs. Read entirely off the roster, never a live join. */
export interface MockSessionReport {
  session: MockSessionResponse;
  participants: MockParticipantRow[];
  stats: {
    joined: number;
    submitted: number;
    no_show: number;
    average_total: number | null;
    highest_total: number | null;
    lowest_total: number | null;
  };
}

export interface MockSessionReportsResponse {
  reports: MockSessionReport[];
}

export interface MockSessionCloseBatchResponse {
  closed: number;
}

export interface MockSessionSettingsResponse {
  test_id: number;
  requires_mock_session: boolean;
}
