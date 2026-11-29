/**
 * backend/app/api/v1/endpoints/math_vocab.py — the math vocabulary units, their words, and the
 * 20-question quiz a student has to pass (≥70%) before the next unit unlocks.
 *
 * The schemas live in the endpoint file there rather than in `app/schemas/`, and every response
 * is a hand-built dict, so the interfaces below record that hand-written key order.
 */
import { z } from "zod";

// ---------------------------------------------------------------------------------------------
// Responses
// ---------------------------------------------------------------------------------------------

/** GET /math-vocab/units — one row per unit, with the unlock chain already resolved. */
export interface MathVocabUnitRow {
  id: number;
  title: string;
  order_index: number;
  word_count: number;
  /** `max(score_correct * 100 / score_total)` — Postgres integer division, so it truncates. */
  best_score: number | null;
  is_unlocked: boolean;
}

export interface MathVocabWordResponse {
  id: number;
  word: string;
  definition: string;
  example_sentence: string | null;
  part_of_speech: string | null;
}

export interface MathVocabUnitWithWords {
  id: number;
  title: string;
  order_index: number;
  words: MathVocabWordResponse[];
}

export interface MathVocabQuizQuestion {
  word_id: number;
  word: string;
  /** Up to three wrong definitions plus the right one, shuffled. */
  options: string[];
}

export interface MathVocabQuizStart {
  attempt_id: number;
  questions: MathVocabQuizQuestion[];
}

export interface MathVocabSubmitResult {
  attempt_id: number;
  score_correct: number;
  score_total: number;
  percentage: number;
  passed: boolean;
}

export interface MathVocabWrongAnswer {
  word_id: number;
  word: string;
  /** null when the student left the question unanswered — which still counts as wrong. */
  your_answer: string | null;
  correct_answer: string;
  example_sentence: string | null;
}

export interface MathVocabReview {
  attempt_id: number;
  score_correct: number;
  score_total: number;
  percentage: number;
  wrong_answers: MathVocabWrongAnswer[];
}

export interface AdminMathVocabUnit {
  id: number;
  title: string;
  order_index: number;
  word_count: number;
  words: MathVocabWordResponse[];
}

export interface MathVocabUnitSummary {
  id: number;
  title: string;
  order_index: number;
}

export interface WordImportResult {
  status: string;
  count: number;
}

// ---------------------------------------------------------------------------------------------
// Admin requests
// ---------------------------------------------------------------------------------------------

export const MathVocabUnitCreate = z.object({
  title: z.string(),
});
export type MathVocabUnitCreate = z.infer<typeof MathVocabUnitCreate>;

export const MathVocabUnitUpdate = z.object({
  title: z.string().nullable().optional(),
  order_index: z.number().int().nullable().optional(),
});
export type MathVocabUnitUpdate = z.infer<typeof MathVocabUnitUpdate>;

export const MathVocabWordIn = z.object({
  word: z.string(),
  definition: z.string(),
  example_sentence: z.string().nullable().optional(),
  part_of_speech: z.string().nullable().optional(),
});
export type MathVocabWordIn = z.infer<typeof MathVocabWordIn>;

/**
 * `words: list[WordIn]` is a *bare* list parameter, so the body is a JSON array rather than an
 * object wrapping one. That is why a bad item reports as `["body", 0, "definition"]`.
 */
export const MathVocabWordImport = z.array(MathVocabWordIn);
export type MathVocabWordImport = z.infer<typeof MathVocabWordImport>;

// ---------------------------------------------------------------------------------------------
// Quiz submission
// ---------------------------------------------------------------------------------------------

/** A plain integer literal, the first thing Pydantic tries when coercing a string to `int`. */
const INT_STRING = /^[+-]?\d+$/;
/** …and the decimal/exponent form it falls back to, accepted only when nothing is left over. */
const FLOAT_STRING = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * Pydantic's lax string → int, as `dict[int, str]` applies it to every JSON key. Probed against
 * the running backend: `"6"`, `" 6 "`, `"+6"`, `"06"` and `"6.0"` are all the integer 6, while
 * `"6.5"` and `"zz"` are an `int_parsing` error. Returns null when the key is not an integer.
 */
function pyIntKey(raw: string): number | null {
  const s = raw.trim();
  if (!s) return null;
  if (INT_STRING.test(s)) return Number(s);
  if (FLOAT_STRING.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n) && Number.isInteger(n)) return n;
  }
  return null;
}

/**
 * `answers: dict[int, str]` — `{word_id: chosen_definition}`.
 *
 * Pydantic validates the key and then the value of every entry, reporting both if both are
 * wrong, and it names the offending *original* key in `loc` (`["body","answers","zz","[key]"]`
 * for the key, `["body","answers","zz"]` for the value). Values are not coerced: an int where a
 * string belongs is a `string_type` error, exactly as on the Python side.
 *
 * The result is a Map so that two keys that coerce to the same integer collapse the way
 * Python's dict does — last value wins, first position kept.
 */
export const MathVocabQuizAnswer = z.object({
  answers: z
    .unknown()
    .superRefine((value, ctx) => {
      if (value === undefined) {
        ctx.addIssue({
          code: "custom",
          message: "Field required",
          params: { pydantic: "missing" },
        });
        return;
      }
      if (value === null || typeof value !== "object" || Array.isArray(value)) {
        ctx.addIssue({
          code: "custom",
          message: "Input should be a valid dictionary",
          params: { pydantic: "dict_type" },
        });
        return;
      }
      for (const [key, item] of Object.entries(
        value as Record<string, unknown>,
      )) {
        if (pyIntKey(key) === null) {
          ctx.addIssue({
            code: "custom",
            path: [key, "[key]"],
            message:
              "Input should be a valid integer, unable to parse string as an integer",
            // `loc` points past the end of the body, so the offending key is passed by hand.
            params: { pydantic: "int_parsing", input: key },
          });
        }
        if (typeof item !== "string") {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: "Input should be a valid string",
            params: { pydantic: "string_type" },
          });
        }
      }
    })
    .transform((value) => {
      const out = new Map<number, string>();
      for (const [key, item] of Object.entries(
        value as Record<string, string>,
      )) {
        out.set(pyIntKey(key)!, item);
      }
      return out;
    }),
});
export type MathVocabQuizAnswer = z.infer<typeof MathVocabQuizAnswer>;
