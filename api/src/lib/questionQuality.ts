/**
 * Port of backend/app/services/question_quality.py.
 *
 * One rule, asked twice: a question a student could not answer — no readable stem, or fewer
 * than two readable options — must never reach them. The Test Builder calls it on every create
 * and every update, and `PATCH /tests/{id}` calls it across a whole test before it may go live.
 *
 * `question_type` here is the **API value** (`"student_produced_response"`), not the name the
 * enum column stores, because Python reads it off a Pydantic model built with
 * `use_enum_values=True`. A row loaded from the database has to go through
 * `dbQuestionTypeToApi` at the call site before it arrives.
 */

const HTML_TAG = /<[^>]+>/g;

/** Grid-in questions have no options to check, so they are exempt from the option rule. */
const NO_OPTIONS_TYPES = new Set(["student_produced_response"]);

/**
 * Python's `str.strip()` also eats ``–`` and `﻿`, which `String.trim()` leaves;
 * a stem made only of those would pass here and fail there. Nothing writes such a string.
 */
function hasTextOrImage(text: unknown, imageUrl: unknown): boolean {
  const raw = typeof text === "string" ? text : "";
  if (raw.replace(HTML_TAG, "").trim()) return true;
  if (imageUrl) return true;
  // An `<img>` is stripped along with every other tag above, so the stem is read once more as
  // raw text: a question whose whole body is a picture is still a usable question.
  return raw.toLowerCase().includes("<img");
}

export function hasUsableStem(questionText: unknown, questionImageUrl: unknown): boolean {
  return hasTextOrImage(questionText, questionImageUrl);
}

export function hasUsableOptions(options: unknown, questionType: string | null | undefined): boolean {
  if (questionType != null && NO_OPTIONS_TYPES.has(questionType)) return true;
  // `if not options` — null, an empty array, and anything else falsy all fail here.
  if (!options || (Array.isArray(options) && options.length === 0)) return false;
  if (!Array.isArray(options)) return false;
  const usable = options.filter(
    (opt) =>
      typeof opt === "object" &&
      opt !== null &&
      !Array.isArray(opt) &&
      hasTextOrImage((opt as Record<string, unknown>).text, (opt as Record<string, unknown>).image_url),
  );
  return usable.length >= 2;
}

export function isQuestionUnusable(
  questionText: unknown,
  questionImageUrl: unknown,
  options: unknown,
  questionType: string | null | undefined,
): boolean {
  if (!hasUsableStem(questionText, questionImageUrl)) return true;
  if (!hasUsableOptions(options, questionType)) return true;
  return false;
}
