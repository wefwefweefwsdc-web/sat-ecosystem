/**
 * Port of the inline request models in backend/app/api/v1/endpoints/official_questions.py.
 *
 * An admin pastes a batch of official College Board questions an AI transcribed from a released
 * exam. As in the Test-Builder importer the enum-ish fields are plain `str` on purpose, but the
 * handling differs: an unknown `section` or `domain` is not a 422 *and* not a 400 — it is a line
 * in the `errors` list and one more entry in `skipped`, because a batch of two hundred questions
 * must not be lost over a typo in one of them. Declaring them as enums here would turn that into
 * a 422 and throw the other one hundred and ninety-nine away.
 */
import { z } from "zod";

/**
 * `options: list[dict] | None = None` — bare `dict`, so any object is accepted and the values
 * are never looked at. The importer writes the list to the JSON column unchanged; nothing on
 * this path normalises `{id, text}` into the four-key shape the Test Builder writes.
 */
const OfficialOptions = z
  .array(z.record(z.string(), z.unknown()))
  .nullable()
  .default(null);

/** `OfficialQuestion`. Field order is the declaration order, which is the order a 422 lists. */
export const OfficialQuestionSchema = z.object({
  section: z.string(),
  domain: z.string(),
  skill_tags: z.array(z.string()).default([]),
  difficulty: z.string().default("medium"),
  question_type: z.string().default("multiple_choice"),
  question_text: z.string(),
  options: OfficialOptions,
  correct_answer: z.array(z.string()),
  explanation: z.string().nullable().default(null),
  question_image_url: z.string().nullable().default(null),
});
export type OfficialQuestionSchema = z.infer<typeof OfficialQuestionSchema>;

/** `OfficialImportRequest` — the whole batch. An empty list is a 422 from the handler, not here. */
export const OfficialImportRequest = z.object({
  questions: z.array(OfficialQuestionSchema),
});
export type OfficialImportRequest = z.infer<typeof OfficialImportRequest>;

/** `OfficialImportResponse` — a real `response_model`, so these three fields are all that ship. */
export interface OfficialImportResponse {
  imported: number;
  skipped: number;
  errors: string[];
}

/** What `GET /admin/official-questions/stats` answers with — a `dict`, so nothing trims it. */
export interface OfficialStats {
  total: number;
  platform: number;
  official: number;
}
