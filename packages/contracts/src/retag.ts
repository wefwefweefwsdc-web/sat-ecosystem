/**
 * Port of the one request model in backend/app/api/v1/endpoints/retag.py.
 *
 * The AI tagger walks the question bank and asks the tagger model (AI_TAGGER_MODEL) to put an
 * official College Board skill topic on every question that does not already carry one. `limit` is how many it is allowed to
 * touch in a run; absent means all of them, and the body itself may be absent too, because the
 * Python declares it as `Body(default=RetagRequest())`.
 */
import { z } from "zod";
import { bodyInt } from "./query";

/**
 * `RetagRequest` — `limit: int | None = None`, so one nullable member and no union tags.
 *
 * `bodyInt` rather than a bare `z.number().int()`: the admin page sends a parsed number, but
 * FastAPI reads `"5"` and `true` as integers here too, and the port is not allowed to be
 * stricter than the server it replaces.
 */
export const RetagRequest = z.object({
  limit: bodyInt().nullable().default(null),
});
export type RetagRequest = z.infer<typeof RetagRequest>;

/**
 * The module-level `_status` dict, which is process state rather than a database row: it
 * survives between requests, it is reset by the next run rather than by the reader, and it is
 * lost when the server restarts. Returned as a bare `dict`, so nothing trims it.
 */
export interface RetagStatus {
  running: boolean;
  done: number;
  total: number;
  errors: number;
  skipped: number;
  last_error: string | null;
}

/** What `POST /admin/retag-questions/preview` answers with — also a bare `dict`. */
export interface RetagPreview {
  total_questions: number;
  already_tagged: number;
  needs_tagging: number;
  invalid: number;
  missing_images: number;
}
