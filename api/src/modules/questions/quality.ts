/**
 * Port of backend/app/services/question_quality.py — the hard completeness gate.
 *
 * It answers one narrow question: would a student looking at this see literally nothing to
 * read or answer? It is deliberately *not* the SAT-format linter (exactly four options, a
 * present answer key, balanced LaTeX); a question can fail that softer lint and still be
 * perfectly servable, because an import now and a fixed answer key later is a normal
 * workflow. This predicate only stops a card that would render blank.
 */

const HTML_TAG = /<[^>]+>/g;

/** Question types that legitimately have no options (grid-in / free response). */
const NO_OPTIONS_TYPES = new Set(["student_produced_response"]);

/**
 * Python's truthiness, which is not JavaScript's: an empty list and an empty dict are falsy
 * there and truthy here. `text or ""` and `if image_url` both hinge on it.
 */
function pyTruthy(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") return value.length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  return true;
}

/** The name Python would print for a JSON value's type, for the TypeError message below. */
function pyTypeName(value: unknown): string {
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
  if (Array.isArray(value)) return "list";
  if (typeof value === "object") return "dict";
  return typeof value;
}

/** True if `text` has real (non-markup) content, or an image is set. */
function hasTextOrImage(text: unknown, imageUrl: unknown): boolean {
  // Python opens with re.sub(pattern, "", text or ""), which raises on anything that is
  // neither str nor bytes. An option's `text` is untyped JSON on both sides, so an import
  // carrying {"id": "A", "text": 5} really does hand an int to re.sub. The bulk route
  // catches that per question and reports the interpreter's own words, so raise them.
  const truthy = pyTruthy(text);
  if (truthy && typeof text !== "string") {
    throw new TypeError(`expected string or bytes-like object, got '${pyTypeName(text)}'`);
  }
  const raw = truthy ? (text as string) : "";
  if (raw.replace(HTML_TAG, "").trim()) return true;
  if (pyTruthy(imageUrl)) return true;
  // An <img> inside the text counts even though the tag-strip above erased it.
  return raw.toLowerCase().includes("<img");
}

/**
 * Image-only stems are legitimate and common in SAT math; only a stem that is blank or pure
 * markup *and* carries no image is unusable.
 */
export function hasUsableStem(questionText: unknown, questionImageUrl: unknown): boolean {
  return hasTextOrImage(questionText, questionImageUrl);
}

/**
 * Grid-ins need no options at all. Everything else needs at least two that carry real text
 * or an image — fewer leaves the student with nothing to choose between.
 */
export function hasUsableOptions(options: unknown, questionType: string): boolean {
  if (NO_OPTIONS_TYPES.has(questionType)) return true;
  if (!Array.isArray(options) || options.length === 0) return false;
  const usable = options.filter(
    (opt) =>
      opt !== null &&
      typeof opt === "object" &&
      !Array.isArray(opt) &&
      hasTextOrImage((opt as Record<string, unknown>).text, (opt as Record<string, unknown>).image_url),
  );
  return usable.length >= 2;
}

export function isQuestionUnusable(
  questionText: unknown,
  questionImageUrl: unknown,
  options: unknown,
  questionType: string,
): boolean {
  if (!hasUsableStem(questionText, questionImageUrl)) return true;
  if (!hasUsableOptions(options, questionType)) return true;
  return false;
}
