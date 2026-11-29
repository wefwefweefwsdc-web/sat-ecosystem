/** Shared support-report inputs and admin list output. Screenshots load separately on demand. */
import { z } from "zod";
import { queryBool } from "./query";

/** Bound decoded image dimensions as well as upload size before support renders a snapshot. */
export function safeReportPng(value: string): boolean {
  const prefix = "data:image/png;base64,";
  if (!value.startsWith(prefix) || value.length > 1500000) return false;
  const encoded = value.slice(prefix.length);
  if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return false;
  try {
    const header = atob(encoded.slice(0, 44));
    if (header.length < 33) return false;
    const signature = [137, 80, 78, 71, 13, 10, 26, 10];
    if (!signature.every((byte, i) => header.charCodeAt(i) === byte)) return false;
    const number = (offset: number) => [0, 1, 2, 3].reduce((n, i) => n * 256 + header.charCodeAt(offset + i), 0);
    if (number(8) !== 13 || header.slice(12, 16) !== "IHDR") return false;
    const width = number(16), height = number(20);
    return width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 8000000;
  } catch { return false; }
}

/**
 * `CreateReportPayload` — the body of `POST /reports`. There is no `model_config`, so
 * Pydantic V2's defaults stand: unknown keys are ignored rather than rejected, nothing is
 * stripped (a subject of one space passes `min_length=1`), and a JSON number or boolean is
 * *not* coerced to a string. `message` has a floor but no ceiling, because the column is TEXT.
 */
export const CreateReportPayload = z.object({
  subject: z.string().min(1).max(255),
  message: z.string().trim().min(1).max(10000),
  screenshot: z.string().max(1500000).refine(safeReportPng, "Use a PNG screenshot with at most 8 million pixels and 4096 pixels per side").optional(),
  page_path: z.string().max(500).regex(/^\/[^?#]*$/).optional(),
});
export type CreateReportPayload = z.infer<typeof CreateReportPayload>;

/**
 * One element of `GET /admin/reports`. The key order is the SELECT column order of the raw
 * query, which is what `dict(RowMapping)` preserves and what the parity diff compares;
 * `user_id` and `updated_at` are deliberately not selected and must not appear here.
 */
export interface ReportOut {
  id: number;
  subject: string;
  message: string;
  /**
   * A free-text VARCHAR(20) with no CHECK constraint. Only two values are ever written:
   * `open` (the column default) and `resolved` (the PATCH route's SQL literal).
   */
  status: string;
  screenshot?: string | null;
  has_screenshot?: boolean;
  page_path?: string | null;
  /** `datetime.isoformat()`, so `+00:00` rather than `Z`. */
  created_at: string;
  full_name: string | null;
  /** The reporter's address, sent to admins unfiltered. */
  email: string;
  /** Staff answers already sent to the reporter, oldest first. */
  replies?: AdminReportReply[];
}
/** The most a staff answer may say: it is read in a popup, not a letter. */
export const REPORT_REPLY_MAX = 2000;

/** `POST /admin/reports/:id/reply` — answer the pupil who filed the report. */
export const ReportReplyPayload = z.object({
  message: z.string().trim().min(1).max(REPORT_REPLY_MAX),
  /** Also mark the report solved, in the same transaction. */
  resolve: z.boolean().optional(),
});
export type ReportReplyPayload = z.infer<typeof ReportReplyPayload>;

/** One answer as the admin page lists it under its report. */
export interface AdminReportReply {
  id: number;
  message: string;
  created_at: string;
  /** The pupil has seen it: pressed "Got it" in the popup, or opened it in the app or the bell. */
  is_read: boolean;
}

/** `GET /reports/replies` — the signed-in user's own answers. */
export const MyReportRepliesQuery = z.object({
  unread_only: queryBool.transform((v) => v ?? false),
});

/** One answer as the pupil sees it, with what they wrote, so the popup reads on its own. */
export interface MyReportReply {
  /** The notification's id: `POST /analytics/notifications/:id/read` marks it seen. */
  id: number;
  report_id: number;
  subject: string;
  /** The pupil's own report, clipped to 300 characters. */
  report_message: string;
  message: string;
  is_read: boolean;
  created_at: string;
}
