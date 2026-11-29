/**
 * What a question edit must satisfy before it is written — shared by PATCH /tests/questions/:id
 * and by the edit that fans out to a question's copies, so the two can never disagree about
 * what a valid question is.
 */
import {
  apiDomainToDb,
  apiQuestionDifficultyToDb,
  apiQuestionTypeToDb,
  dbQuestionTypeToApi,
} from "../../lib/enums";
import { badRequest } from "../../lib/errors";
import { isQuestionUnusable } from "../../lib/questionQuality";
import { sameValue } from "../../lib/serialize";
import type { QuestionRow } from "../tests/service";

/** The one 400 both question writes raise, spelled exactly as the Python string literal. */
export const BLANK_QUESTION =
  "Question has no text, no image, and/or too few options — students would see a blank " +
  "question. Add a question stem (text or image) and at least 2 usable options before saving.";

/**
 * The NOT NULL columns QuestionUpdate still lets a client null out. Written as sent, each was a
 * 23502 and so a plain-text 500; refused here, it is a 400 that names the field.
 */
const NOT_NULL = ["question_number", "question_text", "question_type", "correct_answer", "difficulty"];

/** The fields whose change can break the link between the answer key and the options. */
const KEY_FIELDS = ["options", "correct_answer", "question_type"];

type ApiQuestionTypeIn = keyof typeof apiQuestionTypeToDb;
type ApiQuestionDifficultyIn = keyof typeof apiQuestionDifficultyToDb;
type ApiDomainIn = keyof typeof apiDomainToDb;

/**
 * Checks `patch` (already stripped of absent keys by `definedOnly`) against the question it
 * would leave behind, and returns it with the enum fields mapped to their database spellings.
 *
 * The answer-key check runs only when the patch changes the options, the key or the type -
 * changes, not merely sends: the editors send the whole form back. A stored question whose key is
 * already broken - "import now, fix the key later" is a real workflow - can still have its text,
 * explanation or difficulty edited without first being repaired; the moment the edit reaches the
 * key, it has to be right.
 */
export function prepareQuestionPatch(
  row: QuestionRow,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const sent = (key: string) => Object.prototype.hasOwnProperty.call(patch, key);

  for (const key of NOT_NULL) {
    if (sent(key) && patch[key] === null) throw badRequest(`${key} cannot be null`);
  }

  // Options are compared by their ids alone: the key names ids, so a reworded option cannot
  // break it - and a whole-options resend is rarely byte-equal to the stored jsonb (an older row
  // stores three keys per option where the API serves four), which would otherwise count as a
  // change and hold a text edit hostage to a key nobody touched.
  const storedType = dbQuestionTypeToApi[row.question_type as keyof typeof dbQuestionTypeToApi];
  const changed = (key: string) =>
    sent(key) &&
    (key === "question_type"
      ? patch.question_type !== storedType
      : key === "options"
        ? !sameValue(optionIds(patch.options), optionIds(row.options))
        : !sameValue(patch[key], (row as Record<string, unknown>)[key]));

  const apiType = sent("question_type")
    ? (patch.question_type as string)
    : storedType;
  const options = sent("options") ? patch.options : row.options;

  if (
    isQuestionUnusable(
      sent("question_text") ? patch.question_text : row.question_text,
      sent("question_image_url") ? patch.question_image_url : row.question_image_url,
      options,
      apiType,
    )
  ) {
    throw badRequest(BLANK_QUESTION);
  }

  if (KEY_FIELDS.some(changed) && (apiType === "multiple_choice" || apiType === "multiple_choice_math")) {
    checkChoiceKey(options, sent("correct_answer") ? patch.correct_answer : row.correct_answer);
  }

  return {
    ...patch,
    ...(sent("question_type")
      ? { question_type: apiQuestionTypeToDb[patch.question_type as ApiQuestionTypeIn] }
      : {}),
    ...(sent("difficulty")
      ? { difficulty: apiQuestionDifficultyToDb[patch.difficulty as ApiQuestionDifficultyIn] }
      : {}),
    ...(sent("domain")
      ? { domain: patch.domain ? apiDomainToDb[patch.domain as ApiDomainIn] : null }
      : {}),
  };
}

function optionIds(options: unknown): unknown[] | null {
  return Array.isArray(options)
    ? options.map((o) => (o && typeof o === "object" ? (o as { id?: unknown }).id : undefined))
    : null;
}

/**
 * Grading is exact membership (`isAnswerCorrect`: `accepted.includes(answer)`), so a
 * multiple-choice key must name option ids exactly as stored - an answer id that is not an
 * option marks every pupil wrong, silently, forever.
 */
export function checkChoiceKey(options: unknown, answer: unknown): void {
  const ids = Array.isArray(options)
    ? options.map((o) => (o && typeof o === "object" ? (o as { id?: unknown }).id : undefined))
    : [];
  if (ids.some((id) => typeof id !== "string" || id === "")) {
    throw badRequest("Every option needs an id");
  }
  if (new Set(ids).size !== ids.length) throw badRequest("Option ids must be unique");

  const keys = Array.isArray(answer) ? answer : [];
  if (keys.length === 0) throw badRequest("A multiple-choice question needs a correct answer");
  const unknown = keys.filter((k) => typeof k !== "string" || !ids.includes(k));
  if (unknown.length > 0) {
    throw badRequest(
      `The correct answer names ${unknown.map(String).join(", ")}, which is not one of the ` +
        `options (${ids.join(", ")})`,
    );
  }
}
